import {canonicalJson} from "./canonical.js";
import {terminalRecoveryFlags, type SignetTerminalRecoveryApproval} from "./signet-terminal-signature-recovery.js";
import {terminalPrivateFlags, type SignetTerminalPrivateApproval} from "./signet-terminal-private.js";
import {terminalControlTransport, type SignetTerminalPrivate} from "./signet-terminal-private.js";
import type {AnySignetLocalSwapControl} from "./signet-terminal-signature-recovery.js";
import type {BrowserSignetWallet, SignetSwapWatch, SignetSwapTermination,
  SignetSwapControlDelivery, SignetSwapControlApproval, SignetSwapControlSendApproval} from "./signet-wallet-vault.js";
import {checkedPrivateRelayEndpoint} from "./private-relay.js";
import {fundingConsent} from "./wallet-funding-transport-dialog.js";
import {nameSignetHistory, nameSignetStatus} from "./signet-panel-accessibility.js";

type Host = {
  wallet(): BrowserSignetWallet | undefined; busy(): boolean; cancel(): void;
  run(output: HTMLElement, pending: string, failure: string, task: (signal: AbortSignal) => Promise<void>): Promise<void>;
};
type Kind = "ABORT" | "ABORT_ACK";
const flags = ["funds_authorized", "broadcast_authorized", "secret_exposure_authorized", "recovery_reactivated", "inventory_release_authorized", "receipt_authorized"] as const;

export function mountSignetTerminalUI(host: Host): {update(): void} {
  const panel = document.getElementById("signet-terminal-panel")!;
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, name?: string) => {
    const value = document.createElement(tag); value.textContent = text;
    if (name) value.id = "signet-terminal-" + name;
    panel.append(value); return value;
  };
  const button = (name: string, text: string) => {const value = node("button", text, name); value.type = "button"; return value;};
  const label = (name: string, text: string) => {const value = node("label", text); value.htmlFor = "signet-terminal-" + name;};
  node("h2", "Signet Termination and Incoming Notifications", "heading");
  node("p", "ABORT will permanently suspend new cooperative actions in this wallet.; It does not withdraw signed or disclosed funds and does not release inventory. ACK only confirmed receipt of the original ABORT, and did not prove that the other party had been shut down or that the funds were safe. Whether or not the message is due, sent successfully or answered by the other party, the original script must be kept under constant observation and the ability to convert or refund funds retained. ");
  const list = button("list", "Read Signet Terminator List");
  label("trades", "Registered Original Signet Exchange");
  const trades = node("select", "", "trades"); trades.add(new Option("Select original swap", ""));
  const read = button("read", "Read Signet Terminating History");
  const overview = node("p", "", "overview");
  label("reason", "Reason for termination");
  const reason = node("select", "", "reason");
  reason.add(new Option("Select Reason", "")); reason.add(new Option("I stopped working together.", "USER_ABORT")); reason.add(new Option("Risk strategy stopped working together.", "RISK_STOP"));
  label("lifetime", "Termination/ACK message validity (sec, 1 to 3600)");
  const lifetime = node("input", "", "lifetime"); lifetime.inputMode = "numeric"; lifetime.maxLength = 4;
  const signAbort = button("sign-abort", "Signature Signet ABORT");
  label("peer-abort", "Authenticated counterparty ABORT referenced by ACK");
  const peerAbort = node("select", "", "peer-abort"); peerAbort.add(new Option("Select the original ABORT", ""));
  const signAck = button("sign-ack", "Signature Signet ABORT_ACK");
  label("recovery-kind", "Message type of original signature restored/independent envelope");
  const recoveryKind = node("select", "", "recovery-kind");
  recoveryKind.add(new Option("Select the original message type", "")); recoveryKind.add(new Option("ABORT", "ABORT")); recoveryKind.add(new Option("ABORT_ACK", "ABORT_ACK"));
  label("signature-file", "Original internal signature file (original UTF-8 JSON, maximum 131072 bytes)");
  const signatureFile = node("input", "", "signature-file"); signatureFile.type = "file"; signatureFile.accept = ".json,application/json";
  const recover = button("recover-signature", "Verify and save the original termination signature"), seal = button("seal-private", "Independent Encapsulation Terminating PRIVATE");
  const recoverStop = button("recover-stop", "Cancel original termination restoration/encapsulation waiting");
  node("p", "Retrieving the original signature only saves local evidence; The original signature date was not proven and could have been disseminated earlier. The original message still valid may be approved for a separate PRIVATE envelope and sent with another independent approval. Obsolete Save only evidence, unknown envelope cannot be redone, read only copies not sealed or sent. ");
  label("relay", "End messages private playback (WSS, this machine test is available WS)");
  const relay = node("input", "", "relay"); relay.type = "url"; relay.inputMode = "url"; relay.maxLength = 2048;
  const sendAbort = button("send-abort", "Send Signet ABORT"), sendAck = button("send-ack", "Send Signet ABORT_ACK");
  const receive = button("receive", "Accept the other side Signet terminate/ ACK"), stop = button("stop", "Cancel this termination waiting");
  const status = node("p", "", "status"); nameSignetStatus(status, "Signet terminated operation status");
  const deliverySummary = node("p", "", "delivery-summary");
  deliverySummary.style.overflowWrap = "anywhere";
  const originals = node("details", "", "originals"), summary = document.createElement("summary");
  summary.textContent = "Verify termination originals and step-by-step delivery records"; originals.append(summary);
  const record = node("pre", "", "record"), delivery = node("pre", "", "delivery"); originals.append(record, delivery);
  nameSignetHistory(record, "Signet terminates authentication original");
  nameSignetHistory(delivery, "Signet terminates the step-by-step delivery of records");
  let owner: BrowserSignetWallet | undefined, epoch = 0, running = false;
  let watches: readonly SignetSwapWatch[] = [], selected: SignetSwapWatch | undefined, state: SignetSwapTermination | null = null;
  let history: Readonly<Record<Kind, readonly SignetSwapControlDelivery[]>> = {ABORT: [], ABORT_ACK: []};
  let envelopes: Readonly<Record<Kind, SignetTerminalPrivate | null>> = {ABORT: null, ABORT_ACK: null};
  let recoveryRunning = false, recoveryNeedsRead = true, lastSignatureFile: File | undefined;
  const clearSignatureFile = () => {signatureFile.value = ""; lastSignatureFile = undefined;};
  const interrupt = () => {epoch++; host.cancel();};
  function clear(): void {
    clearSignatureFile(); recoveryNeedsRead = true;
    selected = undefined; state = null; history = {ABORT: [], ABORT_ACK: []}; envelopes = {ABORT: null, ABORT_ACK: null};
    overview.textContent = record.textContent = delivery.textContent = deliverySummary.textContent = "";
    originals.open = false; peerAbort.replaceChildren(new Option("Select the original ABORT", ""));
  }
  function update(): void {
    if (owner !== host.wallet()) {
      interrupt(); owner = host.wallet(); watches = []; clear();
      trades.replaceChildren(new Option("Select original swap", "")); recoveryKind.value = ""; reason.value = lifetime.value = relay.value = status.textContent = "";
    }
    const busy = host.busy(), writable = !!owner && !owner.recoveryOnly, loaded = !!selected && selected.ownership.trade_id === trades.value;
    const seconds = /^[1-9][0-9]{0,3}$/.test(lifetime.value) && Number(lifetime.value) <= 3600;
    let endpoint = ""; try {endpoint = checkedPrivateRelayEndpoint(relay.value);} catch {}
    list.disabled = busy || !owner; trades.disabled = busy || !owner || !watches.length;
    read.disabled = busy || !owner || !trades.value;
    signAbort.disabled = busy || !writable || !loaded || !!state?.local_abort || !seconds || !["USER_ABORT", "RISK_STOP"].includes(reason.value);
    signAck.disabled = busy || !writable || !loaded || !!state?.local_ack || !seconds || !state?.peer_controls.some(p => p.message_type === "ABORT" && p.event_id === peerAbort.value);
    for (const [kind, send] of [["ABORT", sendAbort], ["ABORT_ACK", sendAck]] as const) {
      const local = state?.[kind === "ABORT" ? "local_abort" : "local_ack"], event = local?.event_json && JSON.parse(local.event_json);
      const rows = history[kind].filter(r => r.relay_url === endpoint);
      send.disabled = busy || !writable || !loaded || !endpoint || local?.status !== "signed" || !terminalControlTransport(local, envelopes[kind]) || !event ||
        BigInt(Math.floor(Date.now() / 1000)) < BigInt(event.created_at) || BigInt(Math.floor(Date.now() / 1000)) >= BigInt(event.expires_at) || rows.some(r => r.status === "accepted");
      const caption = (rows.some(r => r.status !== "accepted") ? "Retry Signet " : "Send Signet ") + kind;
      if (send.textContent !== caption) send.textContent = caption;
    }
    const kind = recoveryKind.value as Kind, local = state?.[kind === "ABORT" ? "local_abort" : "local_ack"];
    recoveryKind.disabled = busy || !owner || !loaded;
    signatureFile.disabled = busy || !owner || !loaded || recoveryNeedsRead || !["ABORT", "ABORT_ACK"].includes(kind) || local?.status !== "prepared";
    recover.disabled = signatureFile.disabled || signatureFile.files?.length !== 1;
    const event = local?.event_json && JSON.parse(local.event_json), now = BigInt(Math.floor(Date.now() / 1000));
    seal.disabled = busy || !writable || !loaded || recoveryNeedsRead || !["ABORT", "ABORT_ACK"].includes(kind) || !local || !("signature_recovery" in local) ||
      !!envelopes[kind] || !event || now < BigInt(event.created_at) || now >= BigInt(event.expires_at);
    recoverStop.disabled = !recoveryRunning;
    receive.disabled = busy || !writable || !loaded || !endpoint;
    stop.disabled = !running || !busy;
    for (const input of [reason, lifetime, peerAbort, relay]) input.disabled = !writable;
  }
  async function load(wallet: BrowserSignetWallet, check: () => void): Promise<void> {
    const watch = watches.find(row => row.ownership.trade_id === trades.value);
    if (!watch) throw Error("missing original Signet watch");
    const id = watch.ownership.trade_id, [terminal, abort, ack, privateAbort, privateAck] = await Promise.all([
      wallet.getSwapTermination(id), wallet.getSwapControlDeliveries(id, "ABORT"), wallet.getSwapControlDeliveries(id, "ABORT_ACK"),
      wallet.getSwapControlPrivate(id, "ABORT"), wallet.getSwapControlPrivate(id, "ABORT_ACK"),
    ]);
    check();
    if (terminal && terminal.agreement_id !== watch.ownership.agreement_id ||
        abort.some(row => row.event_id !== terminalControlTransport(terminal?.local_abort, privateAbort)?.outer_event_id) || ack.some(row => row.event_id !== terminalControlTransport(terminal?.local_ack, privateAck)?.outer_event_id)) throw Error("Signet terminal history changed during read");
    clearSignatureFile(); recoveryNeedsRead = false;
    selected = watch; state = terminal; history = {ABORT: abort, ABORT_ACK: ack}; envelopes = {ABORT: privateAbort, ABORT_ACK: privateAck};
    const localStatus = (row: AnySignetLocalSwapControl | null | undefined, kind: Kind) => !row ? "No local original" : row.status === "prepared" ? "Signing results may be unknown and manual recovery is required" : "format" in row ? "Original inner signature recovered; The original signature date was not proven and could have been disseminated earlier; " + (envelopes[kind]?.status === "sealed" ? "Independent PRIVATE saved, encapsulated UTC:" + envelopes[kind]!.sealed_at_utc + "Sending is still subject to a separate approval; " : envelopes[kind]?.status === "prepared" ? "The results of the PRIVATE are unknown, re-encapsulating or sending is prohibited; " : "Missing PRIVATE Envelope Sending Closed; ") + "This ratification/complete of UTC:" + row.signature_recovery.approved_at_utc + " / " + row.signature_recovery.completed_at_utc : "Signed";
    overview.textContent = (wallet.recoveryOnly ? "Read-only restored copy... " : "") + watch.ownership.role + " · " +
      (terminal ? "Co-operation has been suspended; The original obligation to observe and refund is maintained" : "No local termination records read this time, does not mean no funding or permission to release stocks") +
      " • Own ABORT: " + localStatus(terminal?.local_abort, "ABORT") + " • Own ACK: " + localStatus(terminal?.local_ack, "ABORT_ACK") +
      " • Counterparty ABORT: " + (terminal?.peer_controls.filter(p => p.message_type === "ABORT").length ?? 0) +
      " • Counterparty ACK: " + (terminal?.peer_controls.filter(p => p.message_type === "ABORT_ACK").length ?? 0);
    const original = peerAbort.value;
    peerAbort.replaceChildren(new Option("Select the original ABORT", ""), ...(terminal?.peer_controls.filter(p => p.message_type === "ABORT") ?? []).map(p => new Option(p.event_id, p.event_id)));
    if (Array.from(peerAbort.options).some(o => o.value === original)) peerAbort.value = original;
    const controls = (row: AnySignetLocalSwapControl | null | undefined) => {if (!row) return null; const {completion_reserve: _, ...rest} = row; return rest;};
    record.textContent = JSON.stringify({mode: wallet.recoveryOnly ? "Read-only restored copy" : "Active Wallet", watch,
      ...(privateAbort || privateAck ? {private_envelopes: Object.fromEntries(Object.entries(envelopes).map(([kind, row]) => {if (!row) return [kind, null]; const {completion_reserve: _, ...view} = row; return [kind, view];}))} : {}),
      termination: terminal && {...terminal, local_abort: controls(terminal.local_abort), local_ack: controls(terminal.local_ack)}}, null, 2);
    delivery.textContent = JSON.stringify(history, null, 2);
    deliverySummary.textContent = (["ABORT", "ABORT_ACK"] as const).flatMap(kind => history[kind].map(row => kind + " · " + row.status + " · " + row.relay_url)).join("; ") || "No sending attempt; Signing does not mean sending. ";
    update();
  }
  function action(trigger: HTMLButtonElement, pending: string,
    task: (wallet: BrowserSignetWallet, signal: AbortSignal, check: () => void) => Promise<void>): void {
    if (host.busy()) return;
    if (trigger !== recover) clearSignatureFile();
    trigger.focus({preventScroll: true});
    const original = host.wallet(), generation = epoch; running = true;
    void host.run(status, pending, "Signet termination not completed; Read the persistent record reconciliation, no automatic retry of unknowns and original observation and refund obligations maintained. ", async signal => {
      const check = () => {signal.throwIfAborted(); if (!original || host.wallet() !== original || generation !== epoch) throw Error("Signet terminal context changed");};
      check();
      try {await task(original!, signal, check); check();}
      catch (error) {
        if (!signal.aborted && generation === epoch && host.wallet() === original && selected) {
          try {await load(original!, check);} catch {clear(); update();}
        }
        throw error;
      }
    }).finally(() => {
      running = false; update();
      const focus = !trigger.disabled ? trigger : !read.disabled ? read : null;
      if (generation === epoch && host.wallet() === original && focus?.isConnected &&
          (document.activeElement === document.body || document.activeElement === trigger)) focus.focus();
    });
  }
  list.onclick = () => action(list, "Reading original Signet exchange...", async (wallet, _signal, check) => {
    const rows = await wallet.listSwapWatches(); check(); clear(); watches = rows;
    trades.replaceChildren(new Option("Select original swap", ""), ...rows.map(row => new Option(row.ownership.role + " · " + row.ownership.trade_id, row.ownership.trade_id)));
    status.textContent = rows.length ? "Please select the original exchange and read the termination history. " : "There is no registered exchange for the current wallet. ";
  });
  read.onclick = () => action(read, "Authenticating termination of original and delivery history...", async (wallet, _signal, check) => {
    clear(); await load(wallet, check); status.textContent = "Local authentication history read, not proof that the other side is down, funds cancelled or chain terminal. ";
  });
  recover.onclick = () => {
    if (recover.disabled || host.busy()) return;
    recoveryRunning = true;
    action(recover, "Verifying original termination signature file...", async (wallet, signal, check) => {
      const trade = selected!.ownership.trade_id, kind = recoveryKind.value as Kind, original = state![kind === "ABORT" ? "local_abort" : "local_ack"]!, file = signatureFile.files?.[0];
      try {
        if (!file || signatureFile.files?.length !== 1 || file.size === 0 || file.size > 131072 || original.status !== "prepared") throw Error("missing original terminal signature file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve, reject) => {
          const cancel = () => {signal.removeEventListener("abort", cancel); reject(signal.reason);};
          signal.addEventListener("abort", cancel, {once: true}); if (signal.aborted) cancel();
          reading.then(value => {signal.removeEventListener("abort", cancel); if (signal.aborted) {new Uint8Array(value).fill(0); return;} resolve(value);},
            error => {signal.removeEventListener("abort", cancel); reject(error);});
        });
        const buffer = new Uint8Array(data); let raw: string;
        try {raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buffer);} finally {buffer.fill(0);}
        check(); if (signatureFile.files?.[0] !== file || new TextEncoder().encode(raw).length > 131072) throw Error("original terminal file changed");
        const approve: SignetTerminalRecoveryApproval = async (q, stop) => {
          check();
          const old = JSON.parse(q.original_control_json), candidate = JSON.parse(q.candidate_json), body = JSON.parse(original.prepared_json).body;
          if (q.operation !== "RECOVER_SIGNET_SWAP_CONTROL_SIGNATURE" || q.wallet_id !== wallet.id || q.trade_id !== trade || q.message_type !== kind ||
              q.recovery_only !== wallet.recoveryOnly || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true || q.adoption_clock !== "approved_at_utc" ||
              Object.keys(terminalRecoveryFlags).some(k => q[k as keyof typeof terminalRecoveryFlags] !== false) || canonicalJson(old) !== canonicalJson(original) ||
              candidate.format !== "purity-signet-terminal-signature-recovery-v1" || candidate.message_type !== kind || candidate.event_json !== raw ||
              candidate.event_id !== JSON.parse(raw).event_id || candidate.evaluated_at_utc !== body.created_at || candidate.signature_time !== "not_proved" ||
              candidate.prior_propagation_possible !== true || candidate.source_authenticated !== false || candidate.history_completeness_proved !== false ||
              Object.keys(terminalRecoveryFlags).some(k => candidate[k] !== false) || signatureFile.files?.[0] !== file) throw Error("invalid terminal recovery approval");
          const yes = await fundingConsent("Save evidence of the original termination of signature", "Keep verified in-house signatures encrypted only on this machine, without re-signing, not sealing, not sending or operating funds. The original signature date was not proven and could have been disseminated earlier; Suspension, stock, original observation and obligation to refund. Read-only copies will not activate them. ", [
            ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")],
            ["Original Message/Performance", kind + " / " + selected!.ownership.role], ["Original exchange/agreement", trade + " / " + selected!.ownership.agreement_id],
            ["Original Event ID", candidate.event_id], ["Current stage/cause/ACK reference", JSON.stringify(body.payload)],
            ["Original message created/due (UTC seconds)", body.created_at + " / " + body.expires_at],
            ["Date of original event verification reference/approval deadline (UTC seconds, no proof of signature)", body.created_at + " / " + original.approval_deadline_utc],
            ["Summary of the source/action nonce", q.source_digest + " / " + q.operation_nonce],
            ["This time, the clock is adopted.", "Independently record UTC approval and completion without changing the original deadline."], ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
          ], q.approval_deadline_utc, stop);
          check(); if (signatureFile.files?.[0] !== file) throw Error("original terminal file changed"); return yes;
        };
        const result = await wallet.recoverSwapControlSignature(trade, kind, raw, approve, signal);
        check(); await load(wallet, check);
        status.textContent = result ? "Encrypted saving of original termination signature evidence; The original signature date was not proven and could have been disseminated earlier. Failure to encapsulate or send, original observation and obligation of refund maintained. " : "Declined to save; the original unknown intent is kept. ";
      } finally {clearSignatureFile(); recoveryRunning = false; update();}
    });
  };
  seal.onclick = () => {
    if (seal.disabled || host.busy()) return;
    clearSignatureFile(); recoveryRunning = true;
    action(seal, "Preparing for independent PRIVATE seal approval...", async (wallet, signal, check) => {
      const trade = selected!.ownership.trade_id, kind = recoveryKind.value as Kind, local = state![kind === "ABORT" ? "local_abort" : "local_ack"]!;
      try {
        if (!("signature_recovery" in local)) throw Error("missing recovered original terminal signature");
        const approve: SignetTerminalPrivateApproval = async (q, stop) => {
          check();
          if (q.operation !== "SEAL_SIGNET_RECOVERED_CONTROL_PRIVATE" || q.wallet_id !== wallet.id || q.trade_id !== trade || q.message_type !== kind ||
              q.inner_event_json !== local.event_json || q.recovery_operation_nonce !== local.signature_recovery.operation_nonce ||
              Object.keys(terminalPrivateFlags).some(k => q[k as keyof typeof terminalPrivateFlags] !== false)) throw Error("invalid terminal PRIVATE approval");
          const event = JSON.parse(local.event_json);
          const yes = await fundingConsent("Encapsulation was terminated PRIVATE", "Create and encrypt independent PRIVATE envelopes only for verified in-house signatures, not sent, not renewed, not operating funds. Previous signature and dissemination still pending; Failure may leave an unknown intent, prohibiting automatic re-encapsulation. Sending must be subject to a separate authorization and the original observation and refund obligation maintained. ", [
            ["Personal wallet/message", wallet.id + " / " + kind], ["Original exchange/agreement", trade + " / " + selected!.ownership.agreement_id],
            ["Original inner layerevent ID", local.event_id], ["Original signature adoption nonce/UTC completion", q.recovery_operation_nonce + " / " + local.signature_recovery.completed_at_utc],
            ["Original message created/due (UTC seconds)", event.created_at + " / " + event.expires_at],
            ["Receive mailbox/encrypted public key", q.recipient_mailbox + " / " + q.recipient_key_id],
            ["Summary of the source/encapture nonce", q.source_digest + " / " + q.operation_nonce], ["This envelope is closed (UTC seconds)", q.approval_deadline_utc],
          ], q.approval_deadline_utc, stop);
          check(); return yes;
        };
        const result = await wallet.prepareRecoveredSwapControlPrivate(trade, kind, approve, signal);
        check(); await load(wallet, check);
        status.textContent = result ? "Independent PRIVATE is encrypted and not sent; Sending must be approved by a different date. " : "Sealing declined; the original signature evidence is kept. ";
      } finally {recoveryRunning = false; update();}
    });
  };
  recoverStop.onclick = () => {interrupt(); clearSignatureFile(); recoveryNeedsRead = true; status.textContent = "Recovered/encapture waiting, please reread the durable record; Unknown cannot automatically retry. "; update();};
  function sign(kind: Kind, trigger: HTMLButtonElement): void {
    action(trigger, "Preparing to terminate signature independently...", async (wallet, signal, check) => {
      const trade = selected!.ownership.trade_id, seconds = lifetime.value, peerId = peerAbort.value, code = reason.value;
      let refused = false;
      const approve: SignetSwapControlApproval = async (request, stop) => {
        check();
        if (request.operation !== "SIGN_SIGNET_" + kind || flags.some(key => request[key] !== false)) throw Error("invalid Signet terminal signature approval");
        const allowed = await fundingConsent("Signature Signet " + kind, kind === "ABORT" ?
          "Only local signatures and sustained suspension of new cooperative moves, non-dispatch, non-cancellation of funds and non-release of stocks; Continue to observe and retain protective resilience. " :
          "Only acknowledge receipt of the original counterparty ABORT, do not promise to stop any protective actions, and do not prove no funds or settlements. Sending of documents after signature is still subject to independent approval. ", [
          ["Original Exchange", request.trade_id], ["My wallet.", request.wallet_id], ["Full signing of proposals", request.prepared_json], ["Approval deadline (UTC seconds)", request.approval_deadline_utc],
        ], request.approval_deadline_utc, stop);
        check(); refused = !allowed; return allowed;
      };
      try {
        if (kind === "ABORT") await wallet.stageSwapAbort(trade, code, seconds, approve, signal);
        else await wallet.stageSwapAbortAck(trade, peerId, seconds, approve, signal);
      } catch (error) {if (!refused) throw error;}
      check(); await load(wallet, check);
      status.textContent = refused ? "Declined signing; the original is kept. " : "Signed and encrypted, reserved, not sent; Keep observing the exchange. ";
    });
  }
  function send(kind: Kind, trigger: HTMLButtonElement): void {
    action(trigger, "Preparing for independent termination of dispatch approval...", async (wallet, signal, check) => {
      const trade = selected!.ownership.trade_id, endpoint = checkedPrivateRelayEndpoint(relay.value);
      const approve: SignetSwapControlSendApproval = async (request, stop) => {
        check();
        if (request.operation !== "SEND_SIGNET_" + kind || flags.some(key => request[key] !== false)) throw Error("invalid Signet terminal send approval");
        const allowed = await fundingConsent("Send Signet " + kind,
          "Only the original PRIVATE text below will be delivered. Relay can see the delivery metadata, and ACK does not prove receipt or cessation. Unknown records maintained, explicitly re-trying only from the original text, not renewed, not automatically reissued. ", [
          ["Original Exchange", request.trade_id], ["My wallet.", request.wallet_id], ["Public key of the counterparty", request.peer_pubkey], ["Receive mailbox", request.recipient_mailbox],
          ["Original outer layerevent ID", request.event_id], ["Can not open message", request.inner_event_json], ["Receive Relay", request.relay_urls.join("\n")], ["Approval deadline (UTC seconds)", request.approval_deadline_utc],
        ], request.approval_deadline_utc, stop);
        check(); return allowed;
      };
      const result = kind === "ABORT" ? await wallet.sendSwapAbort(trade, [endpoint], approve, signal) : await wallet.sendSwapAbortAck(trade, [endpoint], approve, signal);
      check(); await load(wallet, check);
      status.textContent = result ? "Relay results recorded; Accepted is only relay ACK, unknown may not automatically reissue and the original observation obligation remains. " : "Declined sending; the original is kept. ";
    });
  }
  signAbort.onclick = () => sign("ABORT", signAbort); signAck.onclick = () => sign("ABORT_ACK", signAck);
  sendAbort.onclick = () => send("ABORT", sendAbort); sendAck.onclick = () => send("ABORT_ACK", sendAck);
  receive.onclick = () => action(receive, "Authenticating the other party to terminate/ACK...", async (wallet, signal, check) => {
    await wallet.receiveSwapPeerControl(selected!.ownership.trade_id, checkedPrivateRelayEndpoint(relay.value), {signal});
    check(); await load(wallet, check); status.textContent = "Authenticated the received private message. No ACK was sent automatically. Monitoring and protection obligations continue.";
  });
  stop.onclick = () => {interrupt(); clearSignatureFile(); if (recoveryRunning) recoveryNeedsRead = true; status.textContent = "Canceled waiting; Sending may have started. Read the durable record check. "; update();};
  for (const event of ["input", "change"]) panel.addEventListener(event, e => {
    if (e.target === signatureFile) {
      const file = signatureFile.files?.[0]; if (file === lastSignatureFile) {update(); return;}
      lastSignatureFile = file;
      if (recoveryRunning) {interrupt(); clearSignatureFile(); recoveryNeedsRead = true;} else interrupt();
      status.textContent = "The original termination document has been modified and is subject to independent approval. "; update(); return;
    }
    clearSignatureFile(); if (recoveryRunning) recoveryNeedsRead = true; interrupt(); if (e.target === trades) clear(); status.textContent = "Conditions modified. Re-operate after checking the originals. "; update();
  });
  window.addEventListener("pagehide", () => {interrupt(); clearSignatureFile(); recoveryNeedsRead = true;});
  update(); return {update};
}

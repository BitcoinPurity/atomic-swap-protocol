import {chainNames} from "./chain-display.js";
import {readyPrivateFlags, type ReadyPrivateIntentView} from "./signet-ready-private-intent.js";
import type {ReadyPrivateContinuation, ReadyPrivateContinuationApproval} from "./signet-ready-private-continuation.js";
import {readyRecoveryFlags, type ReadyRecoveryIntentView, type ReadyRecoveryApproval} from "./signet-ready-signature-recovery.js";
import {canonicalJson} from "./canonical.js";
import type {BrowserSignetWallet, SignetBroadcastedWatchResumeApproval, SignetLocalReady, SignetPreflightedWatchResumeApproval, SignetSwapWatch, SignetUnfundedWatchResumeApproval} from "./signet-wallet-vault.js";
import {staleTipHint, type SignetReaderSession} from "./signet-observation-ui.js";
import {checkedPrivateRelayEndpoint} from "./private-relay.js";
import {fundingConsent} from "./wallet-funding-transport-dialog.js";
import {nameSignetHistory, nameSignetStatus} from "./signet-panel-accessibility.js";

type Host = {
  wallet(): BrowserSignetWallet | undefined; busy(): boolean; cancel(): void;
  demo?: boolean;
  withReaders: SignetReaderSession;
  run(output: HTMLElement, pending: string, failure: string, task: (signal: AbortSignal) => Promise<void>): Promise<void>;
};

export function mountSignetReadyUI(host: Host) {
  const panel = document.getElementById("signet-ready-panel")!;
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, name?: string) => {
    const value = document.createElement(tag); value.textContent = text;
    if (name) value.id = "signet-ready-" + name;
    panel.append(value); return value;
  };
  const button = (name: string, text: string) => { const value = node("button", text, name); value.type = "button"; return value; };
  const input = (name: string, text: string) => {
    const label = node("label", text); label.htmlFor = "signet-ready-" + name;
    return node("input", "", name);
  };
  node("h2", "Signet READY and exchange observations", "heading");
  node("p", "READY is a promise to keep watching and respond as promised. Even if we don’t get the other one, we should keep an eye on it until the initial funding deadline.; If funds are found, follow up to the final exchange or refund. Do not ensure operation of closed, dormant or backstage browsers. Please maintain reliable user self-controlled observation and resilience. Sign, send, receive and observe separately, without authorizing the disclosure of funds or secrets. ");
  const list = button("list", "Read Signet Exchange List");
  const label = node("label", "Registered Signet Exchange"); label.htmlFor = "signet-ready-trades";
  const trades = node("select", "", "trades"); trades.add(new Option("Select original swap", ""));
  const read = button("read", "Read Signet READY History");
  const lifetime = input("lifetime", "READY validity period (sec, 1 to 3600)"); lifetime.inputMode = "numeric"; lifetime.maxLength = 4;
  const obligation = input("obligation", "I can keep an eye on the exchange and retain the ability to recycle or refund."); obligation.type = "checkbox";
  obligation.previousElementSibling!.prepend(obligation);
  const sign = button("sign", "Signature Signet READY");
  const signatureFile = input("signature-file", "Original READY file (original UTF-8 JSON, maximum 131072 bytes)"); signatureFile.type = "file"; signatureFile.accept = ".json,application/json";
  const recover = button("recover-signature", "Verify and save the original READY signature"), recoverStop = button("recover-stop", "Cancel original READY file verification");
  const sealPrivate = button("seal-private", "Independent Envelope Signet READY");
  const sealStop = button("seal-stop", "Cancel Waiting for New Envelope");
  const relay = input("relay", "READY Private Delivery Relay (WSS, local test available WS)"); relay.type = "url"; relay.maxLength = 2048;
  const send = button("send", "Send Signet READY"), receive = button("receive", "Receiving each other Signet READY");
  const observe = button("observe", "Observe Signet double-chain scripts");
  const status = node("p", "", "status"); nameSignetStatus(status, "Signet READY Operational status");
  const resumeWatch = button("resume-watch", "Review and resumption of Signet observation");
  const repackWatch = button("repack-watch", "No-lost compression Signet observation evidence");
  const overview = node("p", "", "overview"), observationSummary = node("p", "", "observation-summary");
  const originals = node("details", "", "originals"), summary = document.createElement("summary");
  summary.textContent = "Original verification, delivery and observation records"; originals.append(summary);
  const record = node("pre", "", "record"), peer = node("pre", "", "peer"), delivery = node("pre", "", "delivery");
  const observations = node("pre", "", "observations");
  originals.append(record, peer, delivery, observations);
  nameSignetHistory(record, "Signet Base READY Original");
  nameSignetHistory(peer, "Signet Side READY Original");
  nameSignetHistory(delivery, "Signet READY Launch history");
  nameSignetHistory(observations, "Signet READY Double-chain observation history");
  let owner: BrowserSignetWallet | undefined, epoch = 0;
  let demoTrade: string | undefined, demoReadyExpiry: string | null = null;
  let watches: readonly SignetSwapWatch[] = [], selected: SignetSwapWatch | undefined, ready: SignetLocalReady | null = null;
  let signingIntent: ReadyRecoveryIntentView | null = null;
  let privateIntent: ReadyPrivateIntentView | null = null;
  let continuation: ReadyPrivateContinuation | null = null;
  let cooperationPaused = false, sealRunning = false;
  let watchResumeEligible = false;
  let recoveryRunning = false, recoveryNeedsRead = true, lastSignatureFile: File | undefined;
  const clearSignatureFile = () => {signatureFile.value = ""; lastSignatureFile = undefined;};
  const interrupt = () => { epoch++; host.cancel(); };
  function clear(): void {
    clearSignatureFile(); recoveryNeedsRead = true;
    selected = undefined; ready = null; signingIntent = null; privateIntent = null;
    continuation = null;
    cooperationPaused = false;
    watchResumeEligible = false;
    for (const item of [overview, observationSummary, record, peer, delivery, observations]) item.textContent = "";
    originals.open = false;
    obligation.checked = false;
  }
  function update(): void {
    if (owner !== host.wallet()) {
      interrupt(); owner = host.wallet(); demoTrade = undefined; demoReadyExpiry = null; watches = []; clear();
      trades.replaceChildren(new Option("Select original swap", "")); lifetime.value = relay.value = status.textContent = "";
    }
    const busy = host.busy(), writable = !!owner && !owner.recoveryOnly;
    const loaded = !!selected && selected.ownership.trade_id === trades.value;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const beforeFunding = loaded && now < BigInt(selected!.ownership.first_funding_utc);
    const validLifetime = !!demoReadyExpiry || /^[1-9][0-9]{0,3}$/.test(lifetime.value) && Number(lifetime.value) <= 3600;
    lifetime.hidden = !!demoReadyExpiry;
    for (const label of Array.from(lifetime.labels ?? [])) label.hidden = lifetime.hidden;
    let validRelay = false;
    try { checkedPrivateRelayEndpoint(relay.value); validRelay = true; } catch {}
    const liveReady = ready && now >= BigInt(JSON.parse(ready.event_json).created_at) && now < BigInt(JSON.parse(ready.event_json).expires_at);
    list.disabled = busy || !owner; trades.disabled = busy || !owner || !watches.length;
    read.disabled = busy || !owner || !trades.value;
    sign.disabled = busy || !writable || !beforeFunding || !!ready || signingIntent?.status === "prepared" || !validLifetime || !obligation.checked;
    const originalUnknown = privateIntent?.status === "prepared";
    const sealedAt = continuation?.sealed_at_utc;
    const canSendContinuation = !recoveryNeedsRead && !cooperationPaused && continuation?.status === "sealed" &&
      sealedAt !== null && sealedAt !== undefined && now >= BigInt(sealedAt);
    sealPrivate.disabled = busy || !writable || !beforeFunding || !liveReady || !originalUnknown ||
      !!continuation || cooperationPaused || recoveryNeedsRead;
    sealStop.disabled = !sealRunning;
    send.disabled = busy || !writable || !loaded || !liveReady || !validRelay || (originalUnknown && !canSendContinuation);
    receive.disabled = busy || !writable || !loaded || !ready || !validRelay;
    observe.disabled = busy || !writable || !loaded;
    resumeWatch.hidden = !watchResumeEligible;
    resumeWatch.disabled = busy || !writable || !beforeFunding || !liveReady || !watchResumeEligible;
    repackWatch.hidden = !watchResumeEligible || typeof owner?.repackWatchEvidence !== "function";
    repackWatch.disabled = busy || !writable || !loaded || repackWatch.hidden;
    signatureFile.disabled = busy || !owner || !loaded || recoveryNeedsRead || !!ready || signingIntent?.status !== "prepared" || !!signingIntent.signature_recovery;
    recover.disabled = signatureFile.disabled || signatureFile.files?.length !== 1;
    recoverStop.disabled = !recoveryRunning;
    for (const item of [lifetime, obligation, relay]) item.disabled = !writable;
  }
  function action(pending: string, task: (wallet: BrowserSignetWallet, signal: AbortSignal, check: () => void) => Promise<void>): void {
    const original = host.wallet(), generation = epoch;
    const trigger = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    if (trigger !== recover) clearSignatureFile();
    void host.run(status, pending, "Signet READY operation not completed; Please read the permanent record check and maintain the original observation obligation. ", async signal => {
      const check = () => { signal.throwIfAborted(); if (!original || host.wallet() !== original || generation !== epoch) throw Error("Signet READY context changed"); };
      check();
      try {await task(original!, signal, check); check();}
      catch (error) {
        if (!signal.aborted && generation === epoch && host.wallet() === original && selected) {
          try {await load(original!, check);} catch {clear(); update();}
        }
        throw error;
      }
    }).finally(() => {
      const focus = trigger && !trigger.disabled ? trigger
        : (trigger === recover || trigger === sealPrivate || trigger === resumeWatch || trigger === repackWatch) && !read.disabled ? read : null;
      if (generation === epoch && host.wallet() === original && focus?.isConnected &&
          (document.activeElement === document.body || document.activeElement === trigger)) focus.focus();
    });
  }
  async function load(wallet: BrowserSignetWallet, check: () => void): Promise<void> {
    const trade = watches.find(row => row.ownership.trade_id === trades.value);
    if (!trade) throw Error("missing original Signet watch");
    const id = trade.ownership.trade_id;
    const [local, remote, attempts, seen, intent, privateState, newPrivate] = await Promise.all([
      wallet.getSwapReady(id), wallet.getSwapPeerReady(id), wallet.getSwapReadyDeliveries(id), wallet.getSwapWatchObservations(id), wallet.getSwapReadySigningIntent(id), wallet.getSwapReadyPrivateIntent(id),
      wallet.getSwapReadyPrivateContinuation(id),
    ]);
    if (newPrivate && (privateState?.status !== "prepared" || newPrivate.original_nonce !== privateState.nonce ||
        newPrivate.original_source_digest !== privateState.source_digest || newPrivate.inner_event_json !== local?.event_json)) {
      throw Error("inconsistent READY PRIVATE history");
    }
    const termination = privateState?.status === "prepared" ? await wallet.getSwapTermination(id) : null;
    check(); clearSignatureFile(); recoveryNeedsRead = false; selected = trade; ready = local; signingIntent = intent; privateIntent = privateState;
    continuation = newPrivate;
    cooperationPaused = termination?.paused === true;
    const pauses = [seen.first?.pause, seen.second?.pause].filter(Boolean);
    watchResumeEligible = !!local && !!remote && trade.ownership.role === "Initiator" && !wallet.recoveryOnly &&
      typeof wallet.resumeUnfundedSwapWatch === "function" && pauses.length > 0 && pauses.every(pause => pause?.reason === "read_failed");
    overview.textContent = (wallet.recoveryOnly ? "Read-only restored copy... " : "") + trade.ownership.role + " • Own READY: " +
      (local ? intent?.signature_recovery ? "Original READY signature recovered; The original signature date was not proven and could have been disseminated earlier; UTC adopted/completed this time " + intent.signature_recovery.approved_at_utc + " / " + intent.signature_recovery.completed_at_utc + "; original message expires at UTC " + JSON.parse(local.event_json).expires_at : "Signed, message due UTC " + JSON.parse(local.event_json).expires_at : intent?.status === "prepared" ? "The results of the signature are unknown and re-signature is prohibited; The original observation obligation is maintained" : "Not signed") +
      " • Counterparty READY: " + (remote ? "Authenticated" : "Not received") + " • The deadline for initial funding to UTC " + trade.ownership.first_funding_utc +
      (privateState ? privateState.status === "prepared" ? " • The results of the original PRIVATE sealing are unknown" : " PRIVATE has been saved and actually sealed/completed UTC " + privateState.native_at_utc + " / " + privateState.sealed_at_utc : "");
    if (newPrivate?.status === "prepared") overview.textContent += " • The results of the new seal are unknown, please check the persistent records and continue to observe";
    if (newPrivate?.status === "sealed") {
      overview.textContent += " • New envelope saved encrypted; actual sealing/completion UTC " + newPrivate.native_at_utc + " / " + newPrivate.sealed_at_utc;
    }
    if (cooperationPaused) overview.textContent += " :: Cooperation has been suspended and the original observation obligation maintained";
    observationSummary.textContent = (["first", "second"] as const).map((side, index) => {
      const value = seen[side];
      return (index === 0 ? "First leg." : "Second leg.") + " (" + chainNames[trade.ownership[side].chain] + "): " +
        (!value ? "Not yet observed" : value.pause ? "Paused (" + value.pause.reason + ")" : value.outcome === "observed" ? "This observation has been recorded" : "Observe malfunctions." + value.outcome + ")");
    }).join(" · ");
    const history = newPrivate && {
      status: newPrivate.status,
      original_nonce: newPrivate.original_nonce,
      original_source_digest: newPrivate.original_source_digest,
      nonce: newPrivate.nonce,
      source_digest: newPrivate.source_digest,
      prepared_at_utc: newPrivate.prepared_at_utc,
      approved_at_utc: newPrivate.approved_at_utc,
      deadline_utc: newPrivate.deadline_utc,
      native_at_utc: newPrivate.native_at_utc,
      sealed_at_utc: newPrivate.sealed_at_utc,
      outer_event_id: newPrivate.result?.outer_event_id ?? null,
    };
    record.textContent = JSON.stringify({mode: wallet.recoveryOnly ? "Read-only restored copy" : "Active Wallet", watch: trade, ready: local, ...(intent?.status === "prepared" ? {signing_intent: intent} : {}), ...(privateState ? {private_intent: privateState} : {}),
      ...(history ? {private_continuation: history} : {})}, null, 2);
    peer.textContent = remote ? JSON.stringify(remote, null, 2) : "Counterparty READY not received. Your monitoring obligation continues. ";
    delivery.textContent = JSON.stringify(attempts, null, 2);
    observations.textContent = JSON.stringify(seen, null, 2);
    update();
  }
  list.onclick = () => action("Reading original Signet exchange...", async (wallet, _signal, check) => {
    const rows = (await wallet.listSwapWatches()).filter(row => !host.demo || row.ownership.trade_id === demoTrade);
    check(); clear(); watches = rows;
    trades.replaceChildren(new Option("Select original swap", ""), ...rows.map(row => new Option(row.ownership.role + " · " + row.ownership.trade_id, row.ownership.trade_id)));
    status.textContent = rows.length ? "Please select the original exchange and read history. " : "There is no registered exchange for the current wallet. ";
  });
  read.onclick = () => action("Authenticating Ready History...", async (wallet, _signal, check) => {
    clear(); await load(wallet, check); status.textContent = "Local authentication records read; Not the current chain of funds approval. ";
  });
  recover.onclick = () => {
    if (recover.disabled || host.busy()) return;
    recover.focus({preventScroll:true}); recoveryRunning = true;
    action("Verifying original READY signature file...", async (wallet, signal, check) => {
      const trade = selected!, intent = signingIntent!, file = signatureFile.files?.[0];
      try {
        if (!file || signatureFile.files?.length !== 1 || file.size === 0 || file.size > 131072 || intent.status !== "prepared" || intent.signature_recovery || ready) throw Error("missing original READY signature file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve,reject)=>{
          const cancel=()=>{signal.removeEventListener("abort",cancel);reject(signal.reason);};
          signal.addEventListener("abort",cancel,{once:true});if(signal.aborted)cancel();
          reading.then(value=>{signal.removeEventListener("abort",cancel);if(signal.aborted){new Uint8Array(value).fill(0);return;}resolve(value);},
            error=>{signal.removeEventListener("abort",cancel);reject(error);});
        });
        const buffer=new Uint8Array(data);let raw:string;
        try{raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(buffer);}finally{buffer.fill(0);}
        check();if(signatureFile.files?.length!==1 || signatureFile.files?.[0]!==file || new TextEncoder().encode(raw).length>131072)throw Error("original READY file changed");
        const approve:ReadyRecoveryApproval=async(q,stop)=>{
          check();
          const old=JSON.parse(q.original_intent_json),candidate=JSON.parse(q.candidate_json),event=JSON.parse(raw),{event_id,signature:_,...body}=event,context=JSON.parse(old.context_json);
          if(q.operation!=="RECOVER_SIGNET_READY_SIGNATURE" || q.wallet_id!==wallet.id || q.trade_id!==trade.ownership.trade_id || q.recovery_only!==wallet.recoveryOnly ||
            q.adoption_clock!=="approved_at_utc" || q.signature_time!=="not_proved" || q.prior_propagation_possible!==true ||
            Object.keys(readyRecoveryFlags).some(k=>q[k as keyof typeof readyRecoveryFlags]!==false) ||
            old.format!=="purity-signet-wallet-ready-signing-intent-v1" || old.wallet_id!==wallet.id || old.trade_id!==trade.ownership.trade_id || old.status!=="prepared" || old.result!==null || old.completed_at_utc!==null ||
            old.prepared_at_utc!==intent.prepared_at_utc || old.approval_deadline_utc!==intent.approval_deadline_utc || context.now_utc!==intent.prepared_at_utc ||
            old.watch_json!==canonicalJson({registered_at_utc:trade.registered_at_utc,first:trade.first,second:trade.second}) || old.unsigned_json!==canonicalJson(body) ||
            body.message_type!=="READY" || body.author_pubkey!==trade.ownership.local_author_pubkey || body.payload.trade_id!==trade.ownership.trade_id || body.payload.agreement_id!==trade.ownership.agreement_id ||
            body.payload.sender_role!==trade.ownership.role || body.created_at!==intent.prepared_at_utc || body.network_context!==context.order.network_context ||
            candidate.format!=="purity-signet-ready-signature-recovery-candidate-v1" || candidate.event_json!==raw || candidate.event_id!==event_id || candidate.evaluated_at_utc!==intent.prepared_at_utc ||
            candidate.signature_time!=="not_proved" || candidate.prior_propagation_possible!==true || Object.keys(readyRecoveryFlags).some(k=>candidate[k]!==false || old[k]!==false) ||
            signatureFile.files?.length!==1 || signatureFile.files?.[0]!==file)throw Error("invalid original READY evidence approval");
          const yes=await fundingConsent("Save original READY signature evidence", "Save verified original READY only on this machine without re-signing, sealing, sending, reading chains or financing. The original signature date was not proven and could have been disseminated earlier; Original observation and protection obligations, entry and stock maintenance. Read-only copies will not activate, and follow-up actions will still be subject to the current door ban and independent approval. ", [
            ["Personal wallet/mode",wallet.id+(wallet.recoveryOnly?" / Read-only restored copy":" / Activity Wallet")],
            ["Original exchange/agreement",trade.ownership.trade_id+" / "+trade.ownership.agreement_id],["Personal role/author",trade.ownership.role+" / "+trade.ownership.local_author_pubkey],
            ["Leg chain and amount (minimal unit)",chainNames[trade.ownership.first.chain]+":"+trade.ownership.first.amount_sat+" / "+chainNames[trade.ownership.second.chain]+":"+trade.ownership.second.amount_sat],
            ["First funding deadline (UTC seconds)",trade.ownership.first_funding_utc],["Original READY ID/nonce",event_id+" / "+body.nonce],
            ["Original observation anchor/real capability",JSON.stringify({observation_start:body.payload.observation_start,capabilities:body.payload.capabilities})],
            ["Original message created/due (UTC seconds)",body.created_at+" / "+body.expires_at],
            ["Deadline for original preparation/ratification (UTC seconds, no proof of signing time)",intent.prepared_at_utc+" / "+intent.approval_deadline_utc],
            ["Summary of origin of original intention",old.source_digest],["Summary of the source/action nonce",q.source_digest+" / "+q.operation_nonce],
            ["This time, the clock is adopted.","Independently record UTC approval and completion without changing the original deadline."],["Deadline for this saved authorization (UTC seconds)",q.approval_deadline_utc],
          ],q.approval_deadline_utc,stop);
          check();if(signatureFile.files?.length!==1 || signatureFile.files?.[0]!==file)throw Error("original READY file changed");return yes;
        };
        const result=await wallet.recoverSwapReadySignature(trade.ownership.trade_id,raw,approve,signal);
        check();await load(wallet,check);
        status.textContent=result?"Encrypted to save original READY signature evidence; The original signature date was not proven and could have been disseminated earlier. Not sealed or sent, original period maintained with observation obligation. ":"Declined to save; the original unknown intent is kept. ";
      }finally{clearSignatureFile();recoveryRunning=false;update();}
    });
  };
  recoverStop.onclick=()=>{interrupt();clearSignatureFile();recoveryNeedsRead=true;status.textContent="Canceled the original READY file verification. Read the saved records again. Unknown outcomes are never retried automatically.";update();};
  sealPrivate.onclick = () => {
    if (sealPrivate.disabled || host.busy()) return;
    sealPrivate.focus({preventScroll: true});
    sealRunning = true;
    action("Preparing independent READY seal approval...", async (wallet, signal, check) => {
      const trade = selected!.ownership;
      const local = ready!;
      const original = privateIntent!;
      const event = JSON.parse(local.event_json);
      const approve: ReadyPrivateContinuationApproval = async (request, stop) => {
        check();
        const references = [request.operation_nonce, request.source_digest, request.recipient_mailbox, request.recipient_key_id];
        const deadline = BigInt(request.approval_deadline_utc);
        if (request.operation !== "CONTINUE_SIGNET_READY_PRIVATE" || request.wallet_id !== wallet.id ||
            request.trade_id !== trade.trade_id || request.inner_event_json !== local.event_json ||
            request.original_nonce !== original.nonce || request.original_source_digest !== original.source_digest ||
            request.operation_nonce === original.nonce || references.some(value => !/^[0-9a-f]{64}$/.test(value)) ||
            request.operation_nonce === "0".repeat(64) || deadline > BigInt(event.expires_at) ||
            deadline > BigInt(trade.first_funding_utc) ||
            Object.keys(readyPrivateFlags).some(key => request[key as keyof typeof readyPrivateFlags] !== false)) {
          throw Error("invalid independent READY PRIVATE approval");
        }
        const allowed = await fundingConsent("Independent Envelope Signet READY",
          "The results of the original encapsulation are unknown and may have been disseminated earlier. This time create a new encrypted envelope for the same article READY and save it on this machine. Sending requires a separate approval. Please continue to observe the original exchange. ", [
            ["Wallet", wallet.id],
            ["Exchange/agreement", trade.trade_id + " / " + trade.agreement_id],
            ["Original READY ID", local.event_id],
            ["Original message created/ due (UTC seconds)", event.created_at + " / " + event.expires_at],
            ["Original envelope summary of nonce/source", original.nonce + " / " + original.source_digest],
            ["New Envelope, nonce/source summary", request.operation_nonce + " / " + request.source_digest],
            ["Counterpart mailbox/key ID", request.recipient_mailbox + " / " + request.recipient_key_id],
            ["First-time funding cut-off (UTC seconds)", trade.first_funding_utc],
            ["Cover approval deadline (UTC seconds)", request.approval_deadline_utc],
          ], request.approval_deadline_utc, stop);
        check();
        return allowed;
      };
      try {
        const result = await wallet.prepareSwapReadyPrivateContinuation(trade.trade_id, approve, signal);
        check();
        await load(wallet, check);
        status.textContent = result ? "New envelope saved encrypted. Sending requires separate approval. " : "Declined the new envelope. ";
      } finally {
        sealRunning = false;
        update();
      }
    });
  };
  sealStop.onclick = () => {
    recoveryNeedsRead = true;
    interrupt();
    status.textContent = "Canceled waiting, please reread encapsulation history. ";
    update();
  };
  sign.onclick = () => action("Preparing for independent READY approval...", async (wallet, signal, check) => {
    const trade = selected!, seconds = demoReadyExpiry ? null : lifetime.value;
    const expiry = String(Math.min(Math.floor(Date.now() / 1000) + 30, Number(trade.ownership.first_funding_utc)));
    const allowed = await fundingConsent("Signature Signet READY", "Even if we don’t get the other one, we should keep an eye on it until the initial funding deadline.; Keep track of the funding until it’s final. The browser backstage is not guaranteed to run continuously. Only signing and encrypting Ready, not sending, not authorizing funding. ", [
      ["Original Exchange", trade.ownership.trade_id], ["Original agreement", trade.ownership.agreement_id], ["My role.", trade.ownership.role],
      ["First funding deadline (UTC seconds)", trade.ownership.first_funding_utc],
      seconds === null ? ["Can not open message", demoReadyExpiry!] : ["This message is valid in seconds", seconds],
      ["Leg chain and amount (minimal unit)", chainNames[trade.ownership.first.chain] + ":" + trade.ownership.first.amount_sat + " / " + chainNames[trade.ownership.second.chain] + ":" + trade.ownership.second.amount_sat],
    ], expiry, signal);
    check(); if (!allowed) { status.textContent = "Declined signing; the original is kept. "; return; }
    await host.withReaders(signal, (readers, stop) => wallet.stageSwapReady(trade.ownership.trade_id, readers, seconds, stop));
    check(); await load(wallet, check); status.textContent = "READY signed and encrypted, not yet sent; Please keep observing the exchange. ";
  });
  send.onclick = () => action("Preparing independent READY for approval...", async (wallet, signal, check) => {
    const trade = selected!, local = ready!, endpoint = checkedPrivateRelayEndpoint(relay.value);
    const outerEventId = continuation?.result?.outer_event_id;
    const event = JSON.parse(local.event_json), expiry = String(Math.min(Math.floor(Date.now() / 1000) + 30, Number(event.expires_at)));
    const allowed = await fundingConsent("Send Signet READY", "Send encrypted READY to Relay below only. Relay can see delivery metadata; ACK is not the one who receives, deals or settles. Failure or unknown cannot be automatically re-issued and the observation obligation is maintained. ", [
      ["Original Exchange", trade.ownership.trade_id], ["It’s the Réady.", local.event_id],
      ...(outerEventId ? [["New Envelope Event ID", outerEventId] as const] : []),
      ["Receive Relay", endpoint], ["Message due (UTC seconds)", event.expires_at],
    ], expiry, signal);
    check(); if (!allowed) { status.textContent = "Declined sending; the original is kept. "; return; }
    if (outerEventId) {
      const current = await wallet.getSwapReadyPrivateContinuation(trade.ownership.trade_id);
      check();
      if (current?.result?.outer_event_id !== outerEventId) throw Error("READY PRIVATE continuation changed before send");
    }
    const result = await host.withReaders(signal, (readers, stop) => wallet.publishSwapReady(trade.ownership.trade_id, readers, endpoint, {signal: stop}));
    check(); await load(wallet, check); status.textContent = "Relay delivery:" + result.status + "; No receipt or settlement on behalf of the other party. Please continue to observe. ";
  });
  receive.onclick = () => action("Authenticating each other’s READY...", async (wallet, signal, check) => {
    const options = host.demo ? {signal, timeout_ms: 10_000} : {signal};
    await wallet.receiveSwapPeerReady(selected!.ownership.trade_id, checkedPrivateRelayEndpoint(relay.value), options);
    check(); await load(wallet, check); status.textContent = "Private receipt verified; No response must be received and kept under constant observation. ";
  });
  observe.onclick = () => action("Observation of original double-chain script...", async (wallet, signal, check) => {
    const faults: unknown[] = [];
    await host.withReaders(signal, (readers, stop) =>
      wallet.observeSwapWatch(selected!.ownership.trade_id, readers, stop, (_leg, error) => faults.push(error)));
    check(); await load(wallet, check);
    status.textContent = "This double-link observation is recorded.; Check legs failure/suspension and continuous observation, not financial approval. " +
      (host.demo ? "" : staleTipHint(faults));
  });
  repackWatch.onclick = () => action("Checking compressed Signet observation evidence...", async (wallet, signal, check) => {
    const result = await wallet.repackWatchEvidence((request, approvalStop) => {
      check();
      if (request.wallet_id !== wallet.id || request.operation !== "REPACK_SIGNET_WATCH_EVIDENCE" ||
          request.funds_authorized !== false || request.broadcast_authorized !== false)
        throw Error("invalid Signet watch evidence repack approval");
      return fundingConsent("No-lost compression Signet observation evidence",
        "This operation recodes the observation evidence for the current wallet, preserves the original signature, history, pause and deadline. Read compressed backup requires a new version. ",
        [["Wallet ID", request.wallet_id], ["Compressable Evidence Blocks", String(request.repacked_chunks)],
          ["Releaseable space (bytes)", String(request.saved_bytes)]],
        String(Math.floor(Date.now() / 1000) + 30), approvalStop);
    }, signal);
    check(); await load(wallet, check);
    status.textContent = !result ? "Compression Not Approved. "
      : result.saved_bytes > 0 ? "Released " + result.saved_bytes + " Bytes. Select to review and resume Signet observation. " : "There’s no room for freeing up the evidence. ";
  });
  resumeWatch.onclick = () => action("Reviewing the original funding and observation evidence for the two Signet chains...", async (wallet, signal, check) => {
    const trade = selected!, id = trade.ownership.trade_id;
    const [disclosures, broadcasts] = await Promise.all([wallet.getSwapFundingDisclosures(id), wallet.getSwapFundingBroadcasts(id)]);
    check();
    const approve = (request: SignetUnfundedWatchResumeApproval | SignetPreflightedWatchResumeApproval | SignetBroadcastedWatchResumeApproval, approvalStop: AbortSignal) => {
      check();
      if (request.trade_id !== id || request.agreement_id !== trade.ownership.agreement_id)
        throw Error("Signet watch resume identity changed");
      const disclosure = request.operation === "RESUME_PREFLIGHTED_SIGNET_WATCH";
      const broadcast = request.operation === "RESUME_BROADCASTED_SIGNET_WATCH";
      return fundingConsent(broadcast ? "Resume broadcast Signet observation" : disclosure ? "Restore pre-screened Signet observation" : "Restore Signet Observation",
        broadcast ? "Review of original funding for broadcast and current twin-chain status and release of the suspension resulting from failure to read. If restored, the original funds notification may be signed and sent by the original deadline. "
          : "Unlock the pause that resulted from the failure of the original exchange. Maintain original financing signature, observation history and deadline. Funding pre-inspection, broadcast and counterparty notification still need to be operated independently. ", [
        ["Original Exchange", request.trade_id], ["Signed contribution txid", request.funding_txid], ["Signed for funding wtxid", request.funding_wtxid],
        ...(disclosure ? [["Original Precheck Endpoint", request.endpoint], ["Record of pre-screening maintained", request.preflight_attempt_ids.join("\n")]] as const : []),
        ...(broadcast ? [["Original broadcast endpoint", request.endpoint], ["Original broadcast record", request.broadcast_attempt_id]] as const : []),
        ...request.observations.map(({chain, tip_height, tip_hash, pause_at_utc}) =>
          [chainNames[chain] + " Chain point.", tip_height + " · " + tip_hash + (pause_at_utc ? " · Suspension UTC " + pause_at_utc : "")] as const),
      ], request.expires_at_utc, approvalStop);
    };
    const result = await host.withReaders(signal, (readers, stop) =>
      broadcasts.length ? wallet.resumeBroadcastedSwapWatch(id, readers, approve, stop)
        : disclosures.length ? wallet.resumePreflightedSwapWatch(id, readers, approve, stop)
          : wallet.resumeUnfundedSwapWatch(id, readers, approve, stop)).catch(async error => {
        const detail = error instanceof Error ? error.message : "";
        const diagnostic = /^Signet watch resume read failure \(([a-zA-Z0-9: ,]+)\)$/.exec(detail);
        const failures = error instanceof AggregateError ? error.errors.map(cause => cause instanceof Error ? cause.message : "") : [detail];
        const explanations = new Map([
          ["Signet watch resume approval or original READY expired", "This review or approval was timed out, or the original READY/cap-leg funding period has passed. Please check the deadline for this form. "],
          ["stale Signet tip", "The chain has gone beyond review. Please refresh the progress on the chain. "],
          ["Signet watch resume observation tip changed", "The chain has changed during the review. Please review. "],
          ["current Signet snapshot required", "The chain has changed during the review. Please review. "],
          ["public Signet tip moved", "The chain has changed during the review. Please review. "],
          ["Electrum tip changed", "The chain has changed during the review. Please review. "],
          ["Signet original funding mempool evidence changed", "Evidence of original funding of memory pool changed. Please check the status of the original contribution. "],
          ["Signet original input evidence is unavailable or changed", "Public sources failed to confirm that all original inputs were still available. "],
          ["Signet nodes did not report the verified input available", "Public sources failed to confirm that all original inputs were still available. "],
          ["Signet watch resume requires the original Electrum source", "The current Electrum does not match the services used in the original funding. "],
          ["Signet watch resume requires one original Electrum broadcast and its result", "Incomplete original broadcast or return record. Please check the original funding. "],
          ["Signet watch resume requires the accepted original Electrum broadcast", "There’s no original broadcast yet. Electrum, pick up a reply. Please check the original funding. "],
          ["Signet watch resume requires the original unspent funding output", "The evidence on the chain fails to confirm the only, unexplored source of original funding. Please check the original funding. "],
          ["Signet watch resume requires two fresh observations without contract activity", "Double-chain observation did not simultaneously meet recovery conditions. Please check the original funding and contract activities. "],
          ["Signet watch resume requires uninterrupted retained evidence apart from read failures", "There were gaps in the original observation history or other reasons for the suspension. "],
          ["Signet retained watch evidence head is missing", "Wallet missing original observation history. "],
          ["Signet watch evidence history limit reached", "This single observation record is up to the limit, and the wallet cannot be added to this review. "],
          ["Signet negotiation exceeds the portable recovery limit", "Wallet recovery record reached maximum capacity. "],
          ["Signet watch has no read failure to resume", "There is no unsolved reading pause on this list at this time. "],
        ]);
        const explained = failures.find(message => explanations.has(message));
        const reason = diagnostic ? "The double-chain review failed and the observation was suspended (para." + diagnostic[1] + ")."
          : explained ? "Observation not completed. " + explanations.get(explained)
          : error instanceof DOMException && error.name === "TimeoutError" ? "The double-chain review was timed out and the observation was still suspended. "
          : /^Electrum (window|headers|history|transaction|position|positions|status) unavailable$/.test(detail)
            ? "Electrum query failed (" + detail + "The observation is still suspended. "
            : "Observation not completed. The wallet failed to check and save this double-chain evidence. Read the original exchange record. ";
        check();
        try {await load(wallet, check);} catch {check();}
        status.textContent = reason + (host.demo ? "" : staleTipHint(failures));
        return undefined;
      });
    if (result === undefined) return;
    check(); await load(wallet, check);
    status.textContent = result ? "Resumed Signet observation. Original financing signature and history retained. " : "Recovery not authorized and observation suspended. ";
  });
  trades.onchange = () => { interrupt(); clear(); update(); };
  for (const name of ["input", "change"]) panel.addEventListener(name, event => {
    if (event.target === trades) return;
    if (sealRunning) recoveryNeedsRead = true;
    if (event.target === signatureFile) {
      const file=signatureFile.files?.[0];if(file===lastSignatureFile){update();return;}lastSignatureFile=file;
      if(recoveryRunning){interrupt();clearSignatureFile();recoveryNeedsRead=true;}else interrupt();
      status.textContent="The original READY document has been amended and is subject to independent approval. ";update();return;
    }
    clearSignatureFile();if(recoveryRunning)recoveryNeedsRead=true;interrupt();update();
  });
  for(const name of ["input","submit"])document.getElementById("signet-observation-settings")!.addEventListener(name,()=>{
    interrupt();clearSignatureFile();if(recoveryRunning || sealRunning)recoveryNeedsRead=true;update();
  });
  window.addEventListener("pagehide",()=>{interrupt();clearSignatureFile();recoveryNeedsRead=true;});
  update(); return {update, selectDemoTrade(id: string, endpoint: string, expires: string | null) {
    action("Reading a pen presentation for READY...", async (wallet, _signal, check) => {
      const rows = await wallet.listSwapWatches(); check();
      const match = rows.find(row => row.ownership.trade_id === id);
      if (!match) throw Error("missing demo READY watch");
      demoTrade = id;
      demoReadyExpiry = expires;
      if (trades.value !== id) clear();
      watches = rows;
      trades.replaceChildren(new Option(match.ownership.role + " · " + id, id));
      lifetime.value = "3600";
      relay.value = endpoint;
      await load(wallet, check);
      status.textContent = "";
    });
  }};
}

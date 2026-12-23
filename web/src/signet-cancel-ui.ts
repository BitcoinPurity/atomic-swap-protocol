import {chainNames} from "./chain-display.js";
import type {SignetCancelSignatureRecoveryApproval} from "./signet-cancel-signature-recovery.js";
import type {BrowserSignetWallet, SignetSwapWatch, AnySignetWalletSignedFunding, SignetWalletFundingCancel, SignetSwapTermination,
  SignetFundingCancelCandidate, SignetFundingCancelParameters, SignetCancelCandidateSubmissions, SignetFundingCancelObservation,
  SignetFundingCancelFamilyObservation, SignetFundingCancelApproval, SignetFundingCancelReplacementApproval, SignetCancelCandidateDispatchApproval} from "./signet-wallet-vault.js";
import type {SignetReaderSession} from "./signet-observation-ui.js";
import {parseSignetEndpoints} from "./signet-reader.js";
import {PUBLIC_SIGNET_ELECTRUM} from "./signet-electrum.js";
import {signingUint} from "./wallet-signing.js";
import {fundingConsent} from "./wallet-funding-transport-dialog.js";
import {nameSignetHistory, nameSignetStatus} from "./signet-panel-accessibility.js";

type Host = {wallet(): BrowserSignetWallet | undefined; busy(): boolean; cancel(): void; withReaders: SignetReaderSession;
  run(output: HTMLElement, pending: string, failure: string, task: (signal: AbortSignal) => Promise<void>): Promise<void>};
const fees = [["fee_sat", "New signature costs (minimum unit)"], ["local_fee_cap", "Maximum local cost (minimal unit)"],
  ["min_fee_increment_sat", "Minimum cost increment (minimal unit)"], ["local_min_net_amount", "Minimum personal return amount (minimal unit)"],
  ["max_tip_age_seconds", "Maximum period of limitation for chain tipping (seconds, 1 to 30)"]] as const;
const flags = ["funds_authorized", "broadcast_authorized", "secret_exposure_authorized", "recovery_reactivated", "inventory_release_authorized", "receipt_authorized"] as const;

export function mountSignetCancelUI(host: Host): {update(): void} {
  const panel = document.getElementById("signet-cancel-panel")!;
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, name?: string) => {
    const n = document.createElement(tag); n.textContent = text; if (name) n.id = "signet-cancel-" + name; panel.append(n); return n;
  };
  const button = (name: string, text: string) => {const b = node("button", text, name); b.type = "button"; return b;};
  const label = (name: string, text: string) => {const n = node("label", text); n.htmlFor = "signet-cancel-" + name;};
  const input = (name: string, text: string) => {label(name, text); const n = node("input", "", name); n.inputMode = "numeric"; n.maxLength = 20; return n;};
  node("h2", "Signet, cancel your own funding.", "heading");
  node("p", "Cancel all original inputs and return the amount to your wallet. Please sign the letter yourself. ABORT, or until the end of the fee. After checking the original transaction and input, sign and broadcast approvals separately. Continue to observe the original funds and refunds. ");
  const list = button("list", "Read Signet Unexchange List"); label("trades", "Cancel the original Signet exchange");
  const trades = node("select", "", "trades"); trades.add(new Option("Select original swap", ""));
  const read = button("read", "Read Signet Cancel History"), overview = node("p", "", "overview"); overview.style.overflowWrap = "anywhere";
  node("p", "The amount below is for new proposals only and will not be rewritten for signed candidates. Cost follow-up has to increase historical costs and minimize incremental costs; Prepared said the results might be unknown and could not be automatically signed. ");
  const values = Object.fromEntries(fees.map(([k, title]) => [k, input(k, title)]));
  const sign = button("sign", "Sign Signet Cancel"), replace = button("replace", "Sign Signet Cancel Costs Following");
  label("candidate", "View rejected candidates (old ones read only, only the latest sent)");
  const candidate = node("select", "", "candidate"); candidate.add(new Option("Select the original candidate", ""));
  node("p", "Prepared unknown intent to return signed documents, save local evidence and not re-sign. The original signature date was not proven and could have been disseminated earlier; No authority granted for disclosure, broadcasting or release of inventory. Keep unknown without original file. ", "recovery-note");
  label("signature-file", "Original cancelled transaction file (HEX up to 800000 bytes)");
  const signatureFile = node("input", "", "signature-file"); signatureFile.type = "file"; signatureFile.accept = ".hex,.txt,text/plain";
  const recover = button("recover-signature", "Verify and save the previously cancelled signature");
  const endpoint = input("endpoint", "Receive signed cancelled chain service"); endpoint.type = "url"; endpoint.inputMode = "url"; endpoint.maxLength = 2048;
  endpoint.placeholder = "Automatically use the chain Electrum";
  const blocks = input("blocks", "Pre-screening target (number of blocks, 1 to 1008)");
  const ackSummary = node("p", "", "ack-summary"); ackSummary.style.overflowWrap = "anywhere";
  label("ack", "I checked the unknown/acceded broadcast and confirmed that the original signature bytes could still be disseminated.");
  const ack = node("input", "", "ack"); ack.type = "checkbox";
  const preflight = button("preflight", "Disclose Signet Cancel for Pre-Check");
  label("preflight-id", "This candidate ' s latest permitted single pre-test");
  const ticket = node("select", "", "preflight-id"); ticket.add(new Option("Select this candidate precheck", ""));
  const broadcast = button("broadcast", "Broadcast Signet Cancel"), observe = button("observe", "Observe Signet Uncanner All"), stop = button("stop", "Cancel this callout waiting");
  const status = node("p", "", "status"); nameSignetStatus(status, "Signet Cancel Operation");
  const historySummary = node("p", "", "history-summary"), observationSummary = node("p", "", "observation-summary");
  const details = node("details", "", "details"), summary = document.createElement("summary"); summary.textContent = "Verification of originals, candidates, attempts and observation records"; details.append(summary);
  const record = node("pre", "", "record"), historyView = node("pre", "", "history"), observationView = node("pre", "", "observations"); details.append(record, historyView, observationView);
  nameSignetHistory(record, "Signet Unapply Original");
  nameSignetHistory(historyView, "Signet cancels the distribution history");
  nameSignetHistory(observationView, "Signet Cancel Observation History");
  let owner: BrowserSignetWallet | undefined, epoch = 0, running = false, needsRead = false, watches: readonly SignetSwapWatch[] = [];
  let selected: SignetSwapWatch | undefined, signed: AnySignetWalletSignedFunding | undefined, root: SignetWalletFundingCancel | null = null, terminal: SignetSwapTermination | null = null;
  let candidates: readonly SignetFundingCancelCandidate[] = [], submissions: SignetCancelCandidateSubmissions | null = null;
  let family: SignetFundingCancelFamilyObservation | null = null, legacy: SignetFundingCancelObservation | null = null;
  let lastSignatureFile: File | undefined;
  const clearSignatureFile = () => {signatureFile.value = ""; lastSignatureFile = undefined;};
  const interrupt = () => {epoch++; if (running) needsRead = true; host.cancel();};
  const ackIds = () => [...(submissions?.legacy ?? []), ...(submissions?.attempts ?? [])]
    .filter(v => v.status === "unknown" || v.action === "broadcast" && v.status === "accepted").map(v => v.attempt_id).sort();
  const current = () => candidates.find(c => c.request_digest === candidate.value);
  const electrumEndpoint = () => selected && PUBLIC_SIGNET_ELECTRUM[selected.ownership[selected.ownership.local_leg].chain];
  const risk = () => !!legacy && !!(legacy.anchors.length || legacy.first_mempool_mismatch) || !!family?.members.some(m => m.observation.anchors.length || m.observation.first_mempool_mismatch || m.first_unverified);
  const policy = (): SignetFundingCancelParameters => {
    const p = Object.fromEntries(fees.map(([k]) => {if (signingUint(values[k].value) === 0n) throw Error("positive cancellation limits required"); return [k, values[k].value];})) as SignetFundingCancelParameters;
    if (BigInt(p.fee_sat) > BigInt(p.local_fee_cap) || BigInt(p.max_tip_age_seconds) > 30n) throw Error("invalid cancellation limits"); return p;
  };
  function clear(reset = false): void {
    clearSignatureFile();
    selected = undefined; signed = undefined; root = terminal = null; candidates = []; submissions = null; family = null; legacy = null;
    for (const n of [overview, record, historyView, observationView, historySummary, observationSummary, ackSummary]) n.textContent = "";
    candidate.replaceChildren(new Option("Select the original candidate", "")); ticket.replaceChildren(new Option("Select this candidate precheck", "")); ack.checked = false;
    if (reset) {details.open = false; for (const n of [...Object.values(values), endpoint, blocks]) n.value = ""; status.textContent = ""; needsRead = false;}
  }
  function update(): void {
    if (owner !== host.wallet()) {interrupt(); owner = host.wallet(); watches = []; clear(true); trades.replaceChildren(new Option("Select original swap", ""));}
    const busy = host.busy(), writable = !!owner && !owner.recoveryOnly, loaded = !!selected && selected.ownership.trade_id === trades.value && !needsRead;
    const latest = candidates.at(-1), chosen = current(), newest = chosen?.request_digest === latest?.request_digest && chosen?.status === "signed";
    let validFees = false, service = "", target = false; try {policy(); validFees = true;} catch {}
    const standard = electrumEndpoint(), electrum = !!standard && (endpoint.value === "" || endpoint.value === standard);
    if (electrum) service = standard;
    else try {service = parseSignetEndpoints([endpoint.value])[0];} catch {}
    try {const n = signingUint(blocks.value); target = n > 0n && n <= 1008n;} catch {}
    const cutoff = selected?.ownership[selected.ownership.local_leg === "first" ? "first_funding_utc" : "second_funding_utc"];
    const stopped = terminal?.local_abort?.status === "signed" || !!cutoff && BigInt(Math.floor(Date.now() / 1000)) >= BigInt(cutoff);
    const validStop = stopped, acknowledged = !ackIds().length || ack.checked;
    const accepted = [...(submissions?.legacy ?? []), ...(submissions?.attempts ?? [])].some(s => s.request_digest === chosen?.request_digest && s.action === "broadcast" && s.status === "accepted");
    list.disabled = busy || !owner; trades.disabled = busy || !owner || !watches.length; read.disabled = busy || !owner || !trades.value;
    sign.disabled = busy || !writable || !loaded || !signed || !!root || !validFees || !validStop;
    replace.disabled = busy || !writable || !loaded || !newest || !validFees || risk() || BigInt(values.fee_sat.value || "0") <= BigInt(latest?.fee_sat ?? "0");
    const recoverable = loaded && !!signed && chosen?.request_digest === latest?.request_digest && chosen?.status === "prepared";
    signatureFile.disabled = busy || !owner || !recoverable;
    recover.disabled = signatureFile.disabled || signatureFile.files?.length !== 1;
    candidate.disabled = busy || !owner || !candidates.length;
    preflight.hidden = electrum;
    for (const field of [blocks, ticket]) {
      field.hidden = electrum;
      for (const label of Array.from(field.labels ?? [])) label.hidden = electrum;
    }
    preflight.disabled = electrum || busy || !writable || !loaded || !newest || !service || !target || !acknowledged || accepted || risk();
    const last = submissions?.attempts.at(-1), allowed = last?.action === "preflight" && last.status === "allowed" && last.request_digest === chosen?.request_digest && last.attempt_id === ticket.value &&
      last.scope.endpoint === service && BigInt(last.approval_deadline_utc) > BigInt(Math.floor(Date.now() / 1000));
    broadcast.disabled = busy || !writable || !loaded || !newest || !service || !acknowledged || accepted || risk() ||
      (electrum ? chosen?.sequence !== "0" || ackIds().length !== 0 : !allowed);
    observe.disabled = busy || !owner || !loaded || root?.status !== "signed"; stop.disabled = !running || !busy;
    ticket.disabled = busy || !writable || !loaded; ack.disabled = !writable || !loaded || !ackIds().length;
    for (const n of [...Object.values(values), endpoint, blocks]) n.disabled = !writable;
  }
  async function load(wallet: BrowserSignetWallet, check: () => void, preferred = candidate.value): Promise<string> {
    const watch = watches.find(w => w.ownership.trade_id === trades.value); if (!watch) throw Error("missing original cancellation watch"); clear();
    const id = watch.ownership.trade_id, [all, control, original] = await Promise.all([wallet.listSignedFunding(), wallet.getSwapTermination(id), wallet.getSwapFundingCancel(id)]); check();
    let rows: readonly SignetFundingCancelCandidate[] = [], attempts: SignetCancelCandidateSubmissions | null = null, observed: SignetFundingCancelFamilyObservation | null = null, old: SignetFundingCancelObservation | null = null;
    if (original?.status === "signed") [rows, attempts, observed, old] = await Promise.all([wallet.getSwapFundingCancelCandidates(id), wallet.getSwapFundingCancelCandidateSubmissions(id), wallet.getSwapFundingCancelCandidateObservations(id), wallet.getSwapFundingCancelObservation(id)]);
    else if (original) rows = [{...original, sequence: "0", previous_request_digest: null, previous_txid: null, vsize: null}];
    check(); selected = watch; signed = all.find(s => s.template.trade_id === id && s.template.leg === watch.ownership.local_leg); terminal = control; root = original; candidates = rows; submissions = attempts; family = observed; legacy = old; needsRead = false;
    candidate.replaceChildren(new Option("Select the original candidate", ""), ...rows.map(c => new Option(c.sequence + " · " + c.status + " :: Costs" + c.fee_sat + " · " + c.cancel_txid, c.request_digest)));
    candidate.value = rows.some(c => c.request_digest === preferred) ? preferred : rows.at(-1)?.request_digest ?? "";
    const last = attempts?.attempts.at(-1); ticket.replaceChildren(new Option("Select this candidate precheck", ""));
    if (last?.action === "preflight" && last.status === "allowed" && last.request_digest === candidate.value) ticket.add(new Option(last.scope.endpoint + " · " + last.attempt_id, last.attempt_id));
    overview.textContent = (wallet.recoveryOnly ? "Read-only restored copy... " : "") + watch.ownership.role + " · " + chainNames[watch.ownership[watch.ownership.local_leg].chain] + " · " +
      (signed ? "Original signed funding " + signed.template.txid : "No money signed.") + " · " + (rows.length ? "Recent candidate " + rows.at(-1)!.sequence + " / " + rows.at(-1)!.status + " / Cost " + rows.at(-1)!.fee_sat : "No candidate withdrawn") +
      (rows.at(-1)?.status === "prepared" ? "; Signing may have occurred and needs to be restored manually, not supplemented" : "") + (rows.at(-1)?.signature_recovery ? "; Original signature retrieved, only local evidence retained; The original signature date was not proven and could have been disseminated earlier; no broadcast or inventory-release authorization" : "") + (terminal?.local_abort?.status === "prepared" ? "; Your ABORT signing outcome is unknown and is kept without re-signing. After your own funding deadline you can independently review the cancellation." : "") + (risk() ? "; Confirmed or Witness risk retained, manual recovery required" : "") + "; Original observation and stock protection maintained. ";
    record.textContent = JSON.stringify({trade_id: id, agreement_id: watch.ownership.agreement_id, role: watch.ownership.role, chain: watch.ownership[watch.ownership.local_leg].chain,
      original_funding: signed ? {txid: signed.template.txid, wtxid: signed.wtxid} : null, candidates: rows}, null, 2);
    historyView.textContent = JSON.stringify(attempts, null, 2); observationView.textContent = JSON.stringify({legacy: old, family: observed}, null, 2);
    historySummary.textContent = [...(attempts?.legacy ?? []), ...(attempts?.attempts ?? [])].map(a => a.action + " · " + a.status + " · " + a.scope.txid).join("; ") || "No attempt to submit; Signature does not amount to disclosure or broadcasting. "; historySummary.style.overflowWrap = "anywhere";
    ackSummary.textContent = ackIds().length ? "Attempts that may have been disseminated will need to be collated:" + ackIds().join(" / ") : "No unknown/accredited broadcasts to confirm; It’s not an undistributed certificate on the Internet. ";
    const displacedKinds = new Set([
      ...(old?.anchors ?? []), ...(observed?.members.flatMap(member => member.observation.anchors) ?? []),
    ].filter(anchor => anchor.displaced !== null).map(anchor => anchor.kind));
    const reorgs = [
      displacedKinds.has("funding") ? "The previous confirmation of the original contribution has lapsed as a result of the chain reorganization. " : "",
      displacedKinds.has("cancel") ? "The cancellation of prior confirmations of the transaction has lapsed as a result of chain reorganization. " : "",
    ].join("");
    const fundingSeen = observed ? observed.members.some(member => member.observation.latest.funding !== null) : !!old?.latest.funding;
    const chainHistory = reorgs + (fundingSeen ? "Last observation recorded the original funding confirmation. " : "");
    observationSummary.textContent = chainHistory + (observed ?
      "Saved " + observed.members.length + " Candidate observation.; Not final, not release inventory. Former HTLC secret/refundback watch continues. " :
      "A full directory of observations is not yet maintained; No funds can be inferred from this or release of stockpiles is permitted. ");
    update();
    return chainHistory;
  }
  function action(trigger: HTMLButtonElement, pending: string, task: (wallet: BrowserSignetWallet, signal: AbortSignal, check: () => void) => Promise<void>): void {
    if (trigger.disabled || host.busy()) return; trigger.focus({preventScroll: true});
    const original = host.wallet(), generation = epoch; running = true;
    void host.run(status, pending, "Signet cancel operation not completed; Read the Protracted Record reconciliation, unknown does not automatically retry and original funding is maintained with refund observation. ", async signal => {
      const check = () => {signal.throwIfAborted(); if (!original || host.wallet() !== original || generation !== epoch) throw Error("Signet cancellation context changed");}; check();
      try {await task(original!, signal, check); check();} catch (error) {
        if (!signal.aborted && generation === epoch && host.wallet() === original) {try {await load(original!, check);} catch {clear(); needsRead = true; update();}}
        throw error;
      }
    }).finally(() => {running = false; update(); const focus = !trigger.disabled ? trigger : !read.disabled ? read : null;
      if (generation === epoch && host.wallet() === original && focus?.isConnected && (document.activeElement === document.body || document.activeElement === trigger)) focus.focus();});
  }
  list.onclick = () => action(list, "Reading canceling original exchange...", async (wallet, _signal, check) => {const rows = await wallet.listSwapWatches(); check(); clear(true); watches = rows;
    trades.replaceChildren(new Option("Select original swap", ""), ...rows.map(w => new Option(w.ownership.role + " · " + w.ownership.trade_id, w.ownership.trade_id))); status.textContent = "Select the original exchange and read it. ";});
  read.onclick = () => action(read, "Authenticating cancel originals and history...", async (wallet, _signal, check) => {const chainHistory = await load(wallet, check); status.textContent = chainHistory + "Local authentication history read, does not prove that the current chain terminal or funds are available. ";});
  recover.onclick = () => action(recover, "Verifying original signed cancelled file...", async (wallet, signal, check) => {
    const chosen = current()!, id = selected!.ownership.trade_id, file = signatureFile.files?.[0];
    if (!file || signatureFile.files?.length !== 1 || file.size === 0 || file.size > 800000 || chosen.status !== "prepared" || chosen.request_digest !== candidates.at(-1)?.request_digest) throw Error("missing original cancellation signature file");
    const raw = (await file.text()).trim(); check();
    if (signatureFile.files?.[0] !== file || !/^(?:[0-9a-f]{2})+$/.test(raw) || raw.length > 800000) throw Error("invalid original cancellation signature file");
    const approve: SignetCancelSignatureRecoveryApproval = async (q, stop) => {
      check();
      const old = JSON.parse(q.original_record_json), p = JSON.parse(old.prepared_json), verified = JSON.parse(q.candidate_json);
      if (q.operation !== "RECOVER_SIGNET_CANCEL_SIGNATURE" || q.wallet_id !== wallet.id || q.trade_id !== id || q.request_digest !== chosen.request_digest || q.recovery_only !== wallet.recoveryOnly ||
          q.signature_time !== "not_proved" || q.prior_propagation_possible !== true || flags.some(k => q[k] !== false) || old.status !== "prepared" || old.wallet_id !== wallet.id || old.trade_id !== id ||
          old.approved_at_utc !== chosen.approved_at_utc || old.approval_deadline_utc !== chosen.approval_deadline_utc || p.request_digest !== chosen.request_digest || p.txid !== chosen.cancel_txid ||
          p.funding_txid !== chosen.funding_txid || p.funding_wtxid !== chosen.funding_wtxid || p.chain !== chosen.chain || p.leg !== chosen.leg || p.fee_sat !== chosen.fee_sat || p.net_amount_sat !== chosen.net_amount_sat ||
          p.return_script !== chosen.return_script || verified.request_digest !== chosen.request_digest || verified.txid !== chosen.cancel_txid || verified.signed_tx_hex !== raw || signatureFile.files?.[0] !== file) throw Error("invalid original cancellation signature recovery approval");
      return fundingConsent("Save original designing evidence", "Keep verified original signatures encrypted only on this machine without re-signing, unreading chains, not disclosing or broadcasting. The original signature date was not proven and could have been disseminated earlier; Old unknown/reorganization/secret risk and former HTLC observation maintained without release of stocks. Read-only restored copy will not activate it. ", [
        ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")], ["Original exchange/selection serial number", id + " / " + chosen.sequence], ["Summary of original request", q.request_digest],
        ["Original contribution txid/wtxid", p.funding_txid + " / " + p.funding_wtxid], ["Cancel txid/verified wtxid", verified.txid + " / " + verified.wtxid], ["Legs/chains", p.leg + " / " + chainNames[chosen.chain]],
        ["Net cost/person (minimum unit)", p.fee_sat + " / " + p.net_amount_sat], ["Returning Script", p.return_script], ["All original inputs", String(p.sign_requests.length)],
        ["Original approval/original deadline (UTC seconds, no proof of signing time)", old.approved_at_utc + " / " + old.approval_deadline_utc], ["Summary of local sources/actions", q.source_digest + " / " + q.operation_nonce],
        ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
      ], q.approval_deadline_utc, stop);
    };
    const result = await wallet.recoverSwapFundingCancelSignature(id, chosen.request_digest, raw, approve, signal);
    check(); await load(wallet, check, chosen.request_digest);
    status.textContent = result ? "Encrypted to save the previously cancelled signature evidence; The original signature date was not proven and could have been disseminated earlier. Unread chain, disclosure or broadcast, original protection maintained. " : "Declined to save; the original unknown intent is kept and the original file selection cleared. ";
  });
  function signing(replacement: boolean): void {action(replacement ? replace : sign, "Reviewing unsigned conditions...", async (wallet, signal, check) => {
    const id = selected!.ownership.trade_id, p = policy(), previous = candidates.at(-1); let refused = false;
    const approve: SignetFundingCancelApproval & SignetFundingCancelReplacementApproval = async (q, stop) => {
      check(); if (q.wallet_id !== wallet.id || q.trade_id !== id || flags.some(k => q[k] !== false) || q.operation !== (replacement ? "SIGN_SIGNET_FUNDING_CANCEL_REPLACEMENT" : "SIGN_SIGNET_FUNDING_CANCEL")) throw Error("invalid cancellation signing approval");
      const proposal = JSON.parse(q.prepared_json), title = replacement ? "Sign Signet Cancel Costs Following" : "Sign Signet Cancel";
      const rows: [string, string][] = [["Original Exchange", id], ["My wallet.", wallet.id], ["Original funding", proposal.funding_txid], ["Cancel txid", proposal.txid], ["Legs/chains", proposal.leg + " / " + chainNames[proposal.chain as keyof typeof chainNames]],
        ["Net cost/person (minimum unit)", proposal.fee_sat + " / " + proposal.net_amount_sat], ["Returning Script", proposal.return_script], ["All original inputs", String(proposal.sign_requests.length)], ["This risk check", q.review_json]];
      if (terminal?.local_abort?.status === "prepared") {
        if (proposal.termination?.kind !== "CUTOFF_PASSED") throw Error("unknown ABORT cannot authorize cancellation before the funding cutoff");
        rows.splice(rows.length - 1, 0, ["Original ABORT", "Signing outcome unknown; the original and pause are kept, no re-signing"], ["Independent termination basis", "Your funding deadline has passed (UTC seconds) / " + proposal.termination.cutoff_utc]);
      }
      if (q.operation === "SIGN_SIGNET_FUNDING_CANCEL_REPLACEMENT") rows.push(["Backward", q.predecessor.cancel_txid], ["Minimum increment effective", q.effective_min_fee_increment_sat], ["Original dissemination history", JSON.stringify({legacy: q.prior_submissions, candidates: q.prior_candidate_submissions ?? []})]);
      const yes = await fundingConsent(title, "Sign locally only and save encrypted, not disclosed or broadcast. The old funding and the old candidate may still be part of it, prepared cannot be signed.; Continue the former HTLC covert and refunded observations, not releasing stocks. ", rows, q.approval_deadline_utc, stop); check(); refused = !yes; return yes;
    };
    const result = await host.withReaders(signal, (readers, stop) => replacement ? wallet.stageSwapFundingCancelReplacement(id, readers, previous!.request_digest, p, approve, stop) : wallet.stageSwapFundingCancel(id, readers, p, approve, stop));
    check(); await load(wallet, check, result?.request_digest ?? candidate.value); status.textContent = refused || !result ? "Declined signing; the original is kept. " : "Can not open message. Radio needs independent approval. ";
  });}
  sign.onclick = () => signing(false); replace.onclick = () => signing(true);
  function dispatch(send: boolean): void {action(send ? broadcast : preflight, "Reviewing undisclose conditions...", async (wallet, signal, check) => {
    const id = selected!.ownership.trade_id, c = current()!, standard = electrumEndpoint();
    if (standard && (endpoint.value === "" || endpoint.value === standard)) {
      if (!send || c.sequence !== "0" || ackIds().length) throw Error("Electrum cancellation requires the first candidate");
      const result = await host.withReaders(signal, (readers, stop) => wallet.broadcastSwapFundingCancel(id, readers, standard, null, async (q, approvalSignal) => {
        check();
        if (q.wallet_id !== wallet.id || q.trade_id !== id || q.request_digest !== c.request_digest ||
            q.scope.endpoint !== standard || q.scope.txid !== c.cancel_txid || q.scope.wtxid !== c.cancel_wtxid ||
            q.operation !== "BROADCAST_SIGNET_FUNDING_CANCEL" || flags.some(k => q[k] !== false)) throw Error("invalid cancellation approval");
        const yes = await fundingConsent("Broadcast Signet Cancel", "Wallet checked for original input and candidate signature. Please approve the transfer to the current chain. ", [
          ["Original Exchange", id], ["Transactions ID", q.scope.txid], ["Net cost/meself", c.fee_sat + " / " + c.net_amount_sat],
        ], q.approval_deadline_utc, approvalSignal);
        check(); return yes;
      }, stop));
      check(); await load(wallet, check, c.request_digest);
      status.textContent = !result ? "Declined broadcasting. " : result.status === "accepted" ? "Electrum received the transaction. Please check and confirm. " : "Broadcast outcome is unknown. Please check the original transaction. ";
      return;
    }
    const url = parseSignetEndpoints([endpoint.value])[0], target = blocks.value, attempt = ticket.value, acknowledged = ackIds();
    if (acknowledged.length && !ack.checked) throw Error("explicit uncertainty acknowledgement required");
    const approve: SignetCancelCandidateDispatchApproval = async (q, stop) => {
      check(); if (q.wallet_id !== wallet.id || q.trade_id !== id || q.candidate.request_digest !== c.request_digest || flags.some(k => q[k] !== false) || q.operation !== (send ? "BROADCAST_SIGNET_CANCEL_CANDIDATE" : "PREFLIGHT_SIGNET_CANCEL_CANDIDATE")) throw Error("invalid cancellation dispatch approval");
      const title = send ? "Broadcast Signet Cancel" : "Disclose Signet Cancel for Pre-Check";
      const yes = await fundingConsent(title, "The chain service will be broadcast by signature.; Refusal of follow-up broadcast, closure or failure of request cannot be withdrawn. Unknown/accidented may have been disseminated before, not automatically reissued and not certified for cancellation of terminal or inventory availability. ", [
        ["Original Exchange", id], ["Serial number/Summary", q.candidate.sequence + " / " + q.candidate.request_digest], ["Precision txid/wtxid", q.scope.txid + " / " + q.scope.wtxid], ["Net cost/meself", q.candidate.fee_sat + " / " + q.candidate.net_amount_sat],
        ["Receiving chain services", q.scope.endpoint], ["This pre-test/cost target", q.preflight_attempt_id ?? q.blocks ?? ""], ["The original attempt was clearly confirmed", q.acknowledged_attempt_ids.join(" / ") || "None"],
        ["Original dissemination history", JSON.stringify({legacy: q.legacy_submissions, candidates: q.candidate_submissions})], ["This risk check", q.review_json],
      ], q.approval_deadline_utc, stop); check(); return yes;
    };
    const result = await host.withReaders(signal, (readers, stop) => send ? wallet.broadcastFundingCancelCandidate(id, readers, url, c.request_digest, acknowledged, attempt, approve, stop) : wallet.preflightFundingCancelCandidate(id, readers, url, c.request_digest, acknowledged, target, approve, stop));
    check(); await load(wallet, check, c.request_digest); status.textContent = result ? "Keep this one " + result.status + "; It’s not the end. Unknown has to check and re-confirm, not try again automatically. " : "Declined this disclosure; the original is kept. ";
  });}
  preflight.onclick = () => dispatch(false); broadcast.onclick = () => dispatch(true);
  observe.onclick = () => action(observe, "Checking original funding and all candidate cancellations...", async (wallet, signal, check) => {
    const id = selected!.ownership.trade_id, chain = selected!.ownership[selected!.ownership.local_leg].chain;
    await host.withReaders(signal, (readers, stop) => wallet.recoveryOnly ? wallet.reviewRecoveredFundingCancelCandidates(id, readers[chain], stop) : wallet.reconcileSwapFundingCancelCandidates(id, readers[chain], stop));
    check(); const chainHistory = await load(wallet, check); status.textContent = chainHistory + "This observation is maintained; It’s not final or funds available to prove it. The old HTLC secret/refund continues. ";
  });
  stop.onclick = () => {interrupt(); clearSignatureFile(); status.textContent = "Canceled waiting; The movement may have started. Please reread the permanent record. "; update();};
  for (const event of ["input", "change"]) panel.addEventListener(event, e => {
    if (e.target === signatureFile) {
      const file = signatureFile.files?.[0];
      if (file === lastSignatureFile) {update(); return;}
      lastSignatureFile = file;
    } else clearSignatureFile();
    interrupt(); if (e.target === trades) clear(true); if (e.target !== ticket) ticket.value = "";
    if (e.target !== ack && e.target !== ticket) ack.checked = false;
    if (e.target === candidate) ticket.replaceChildren(new Option("Select this candidate precheck", ""));
    status.textContent = "The conditions have been changed. Check the original records.; Interrupted operation to read again. "; update();
  });
  for (const event of ["input", "submit"]) document.getElementById("signet-observation-settings")!.addEventListener(event, () => {interrupt(); clearSignatureFile(); ack.checked = false; ticket.value = ""; status.textContent = "Chain source modified, pending expiration of approval; Please read and review. "; update();});
  window.addEventListener("pagehide", () => {interrupt(); clearSignatureFile();}); update(); return {update};
}

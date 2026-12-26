import {chainNames} from "./chain-display.js";
import {fundingNoticeIntentFlags} from "./signet-funding-notice-intent.js";
import type {FundingNoticeRecoveryApproval} from "./signet-funding-notice-signature-recovery.js";
import type {SignetFundingNoticePrivateApproval} from "./signet-funding-notice-private.js";
import {fundingRecoveryFlags, type SignetFundingSignatureRecoveryApproval} from "./signet-funding-signature-recovery.js";
import {parseSignetFundingLocators, fundingLocatorIndex as index, type SignetFundingLocator} from "./signet-funding-locators.js";
export {parseSignetFundingLocators} from "./signet-funding-locators.js";
import type {BrowserSignetWallet, SignetSwapWatch, SignetWalletFrozenFunding, AnySignetWalletSignedFunding, SignetIsolationTransferApproval,
  SignetFundingDraft, SignetFundingSigningApproval, SignetFundingPreflightApproval, SignetFundingBroadcastApproval,
  SignetFundingDisclosureHistory, SignetFundingBroadcastHistory, SignetLocalFundingNotice, SignetFrozenFundingInputs} from "./signet-wallet-vault.js";
import {signetFundingPreflightDeadline} from "./signet-wallet-vault.js";
import {canonicalJson} from "./canonical.js";
import {staleTipHint, type SignetReaderSession} from "./signet-observation-ui.js";
import {parseSignetEndpoints} from "./signet-reader.js";
import {mainnet} from "./public-network.js";
import {PUBLIC_SIGNET_ELECTRUM, SignetTipMovedError} from "./signet-electrum.js";
import type {WalletFundingRiskPolicy} from "./wallet-funding.js";
import {signingUint} from "./wallet-signing.js";
import {transportUint} from "./signet-order-transport.js";
import {checkedPrivateRelayEndpoint} from "./private-relay.js";
import {fundingConsent} from "./wallet-funding-transport-dialog.js";
import {collapseDemoFields} from "./signet-demo-ui.js";
import {nameSignetHistory, nameSignetStatus} from "./signet-panel-accessibility.js";


type Host = {
  wallet(): BrowserSignetWallet | undefined; busy(): boolean; cancel(): void; withReaders: SignetReaderSession;
  demo?: boolean;
  run(output: HTMLElement, pending: string, failure: string, task: (signal: AbortSignal) => Promise<void>): Promise<void>;
};
const riskFields = [["max_own_amount", "Maximum home-funded (minimum unit)"], ["min_root_depth", "Source root minimum depth"],
  ["min_first_confirmations", "Minimum confirmation for first leg"], ["min_first_chainwork_delta", "First leg minimum new chain work (decimal)"],
  ["max_fee_sat", "Maximum cost of the current policy (minimum unit)"], ["max_tip_age_seconds", "Maximum period of limitation for chain tipping (seconds, maximum 30)"],
  ["min_refund_headroom_seconds", "Minimum refund remaining time (sec)"]] as const;
const feeFields = [["fee_sat", "Cost (minimal unit)"], ["local_fee_cap", "Maximum local cost (minimal unit)"],
  ["local_cpfp_reserve", "My Change/CPFP reserve (minimal unit)"], ["min_input_depth", "Enter minimum confirmation"],
  ["intended_min_depth", "Minimum depth of source in target chain"], ["opposite_min_depth", "The other chain is the lowest depth."]] as const;

function fundingAmount(chain: "bitcoin" | "purity", units: string): string {
  if (chain === "bitcoin") return BigInt(units).toLocaleString("en-US") + " sats";
  const value = units.padStart(9, "0"), fraction = value.slice(-8).replace(/0+$/, "");
  return value.slice(0, -8) + (fraction ? "." + fraction : "") + " BTC1";
}

export function mountSignetFundingUI(host: Host) {
  const panel = document.getElementById("signet-funding-panel")!;
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, name?: string) => {
    const value = document.createElement(tag); value.textContent = text;
    if (name) value.id = "signet-funding-" + name;
    panel.append(value); return value;
  };
  const button = (name: string, text: string) => { const value = node("button", text, name); value.type = "button"; return value; };
  const input = (name: string, text: string) => {
    const label = node("label", text); label.htmlFor = "signet-funding-" + name;
    const value = node("input", "", name); value.inputMode = "numeric"; value.maxLength = 20; return value;
  };
  node("h2", "Signet Funding and Notification of Funds", "heading");
  node("p", "Wallet can be found from a public Signet source for confirmed input. Freezing, signature, financial notification, disclosure pre-screening and broadcasting approvals respectively. Once a signed transaction is disclosed, the chain service can broadcast immediately; Please observe and retain the ability to refund. ");
  const list = button("list", "Read Signet Funding Exchange List");
  const label = node("label", "Original Signet Exchange"); label.htmlFor = "signet-funding-trades";
  const trades = node("select", "", "trades"); trades.add(new Option("Select original swap", ""));
  const read = button("read", "Read Signet funding history");
  const overview = node("p", "", "overview"), status = node("p", "", "status");
  const peerTransaction = node("p", "", "peer-transaction");
  peerTransaction.hidden = true;
  nameSignetStatus(status, "Signet Funding Operation Status");
  const signatureLabel = node("label", "Original funded document (original lower case HEX, maximum 800000 bytes)"); signatureLabel.htmlFor = "signet-funding-signature-file";
  const signatureFile = node("input", "", "signature-file"); signatureFile.type = "file"; signatureFile.accept = ".hex,.txt,text/plain";
  const recover = button("recover-signature", "Verify and save original financing signature"), recoverStop = button("recover-stop", "Cancel the original contribution document");
  node("p", "Retrievation of signature evidence only for unknown intent, not re-signing, disclosing or broadcasting. The original signature date was not proven and could have been disseminated earlier; Existing cut-off, entry appointment, continuous observation and refund obligation maintained. Read-only recovery copy only saves evidence. ");
  const locatorDetails = node("details", "", "locator-options");
  const locatorSummary = document.createElement("summary"); locatorSummary.textContent = "Advanced currency: Import source location file";
  const locatorFile = input("locators", "Source location file for the selection of currencies (local JSON, up to 1 MiB)"); locatorFile.type = "file"; locatorFile.accept = ".json,application/json";
  const locatorLabel = locatorFile.previousElementSibling!;
  const locatorHelp = node("p", "Location file provides only query locations. Automatically selects the wallet address from a public source. ");
  locatorDetails.append(locatorSummary, locatorLabel, locatorFile, locatorHelp);
  const reconcileIsolation = button("reconcile-isolation", "Reconcile the original balance organizing transaction");
  locatorDetails.append(reconcileIsolation);
  const restoreInputs = button("restore-inputs", "Restore original freeze input proposal");
  const inputs = Object.fromEntries([...feeFields, ...riskFields].map(([key, title]) => [key, input(key, title)]));
  inputs.min_first_chainwork_delta.maxLength = 39;
  const peerHeight = input("peer-height", "Participant: First leg confirmed to create height");
  const automaticHelp = node("p", host.demo ? "Review the amounts and fees. After you approve, the wallet signs and broadcasts the funding transaction." :
    "When the balance is insufficient, the wallet will ask you to approve a transaction to transfer it back. Confirmed and reviewed for funding approval. ", "automatic-help");
  const prepare = button("prepare", "Verify, freeze and sign Signet funding");
  const endpoint = input("endpoint", "Receive signed funded chain service (HTTPS for HTTP test)"); endpoint.type = "url"; endpoint.inputMode = "url"; endpoint.maxLength = 2048;
  const blocks = input("blocks", "Pre-screening target (number of blocks, 1 to 1008)");
  const preflight = button("preflight", "Disclosure of Signet funding for pre-screening");
  const preflightLabel = node("label", "A pre-check attempt on this original transaction"); preflightLabel.htmlFor = "signet-funding-preflight-id";
  const preflightId = node("select", "", "preflight-id"); preflightId.add(new Option("Select allowed precheck", ""));
  const broadcast = button("broadcast", "Broadcast Signet Funding"), reconcile = button("reconcile", "Check Signet funding status");
  const reconciliation = node("pre", "", "reconciliation");
  nameSignetHistory(reconciliation, "Signet Funding Status Check");
  const lifetime = input("notice-lifetime", "Cash notification period (seconds, 1 to 3600)");
  const noticeSign = button("notice-sign", "Verify and sign the Signet fund notification");
  const noticeRecoverySection = node("section", "", "notice-recovery"); noticeRecoverySection.setAttribute("aria-label", "Original funds notification restoration and independent sealing");
  const noticeSignatureLabel = node("label", "Original funds notification inner layer signature file (original UTF-8 JSON, maximum 131072 bytes)"); noticeSignatureLabel.htmlFor = "signet-funding-notice-signature-file";
  const noticeSignatureFile = node("input", "", "notice-signature-file"); noticeSignatureFile.type = "file"; noticeSignatureFile.accept = ".json,application/json";
  const noticeRecover = button("notice-recover-signature", "Verify and save the original notice signature"), noticeSeal = button("notice-seal", "Independent encapsulation notification PRIVATE"), noticeRecoverStop = button("notice-recover-stop", "Recover/encapture of the original notification pending");
  const noticeRecoveryNote = node("p", "Retrieving only the evidence of the previously unknown internal signature, not re-signing or sending. The original signature date was not proven and could have been disseminated earlier; Independent PRIVATE sealing and sending separate approvals, unknown does not automatically redo. Read-only copies of reinstatements only preserve evidence, and original financial, observation and refund obligations remain. ");
  noticeRecoverySection.append(noticeSignatureLabel, noticeSignatureFile, noticeRecover, noticeSeal, noticeRecoverStop, noticeRecoveryNote);
  const relay = input("relay", "Private notification of funds play (WSS, this machine test is available WS)"); relay.type = "url"; relay.inputMode = "url"; relay.maxLength = 2048;
  const noticeSend = button("notice-send", "Send Signet Funding Notifications"), noticeReceive = button("notice-receive", "Receiving counterparty Signet funds notification");
  const originals = node("details", "", "originals"), summary = document.createElement("summary");
  summary.textContent = "Verification of original funding, notification and submission records"; originals.append(summary);
  const record = node("pre", "", "record"), noticeView = node("pre", "", "notice"), noticeDelivery = node("pre", "", "notice-delivery");
  const disclosuresView = node("pre", "", "disclosures"), broadcastsView = node("pre", "", "broadcasts");
  originals.append(record, noticeView, noticeDelivery, disclosuresView, broadcastsView);
  nameSignetHistory(record, "Signet Financed Original Authentication");
  nameSignetHistory(noticeView, "Signet original financial notification");
  nameSignetHistory(noticeDelivery, "Signet Financial Notification Launch History");
  nameSignetHistory(disclosuresView, "Signet Funding Disclosure History");
  nameSignetHistory(broadcastsView, "Signet Funding Broadcast History");
  const textInputs = [...Object.values(inputs), peerHeight, endpoint, blocks, lifetime, relay];
  if (host.demo) collapseDemoFields("Cost and input verification settings", [...Object.values(inputs), peerHeight]);
  const lastInputValues = new Map(textInputs.map(input => [input, input.value]));
  const setTextValue = (input: HTMLInputElement, value: string) => {
    input.value = value;
    lastInputValues.set(input, input.value);
  };
  let owner: BrowserSignetWallet | undefined, epoch = 0, watches: readonly SignetSwapWatch[] = [], selected: SignetSwapWatch | undefined;
  let demoTrade: string | undefined;
  let context: SignetFundingDraft["context"] | null = null, readyPair: readonly unknown[] | null = null;
  let frozen: SignetWalletFrozenFunding | undefined, signed: AnySignetWalletSignedFunding | undefined;
  let signingIntent: Awaited<ReturnType<BrowserSignetWallet["getFundingSigningIntent"]>> = null;
  let restoredInputs: SignetFrozenFundingInputs | null = null;
  let noticeIntent: Awaited<ReturnType<BrowserSignetWallet["getSwapFundingNoticeIntent"]>> = null;
  let noticeEvidence: Awaited<ReturnType<BrowserSignetWallet["getSwapFundingNoticeRecoveredSignature"]>> = null;
  let noticePrivate: Awaited<ReturnType<BrowserSignetWallet["getSwapFundingNoticePrivate"]>> = null;
  let noticePaused = false, noticeRecoveryRunning = false, noticeRecoveryNeedsRead = true, lastNoticeFile: File | undefined;
  const clearNoticeFile = () => {noticeSignatureFile.value = ""; lastNoticeFile = undefined;};
  let localNotice: SignetLocalFundingNotice | null = null, peerNotice: Awaited<ReturnType<BrowserSignetWallet["getSwapPeerFundingNotice"]>> = null;
  let disclosures: readonly SignetFundingDisclosureHistory[] = [], broadcasts: readonly SignetFundingBroadcastHistory[] = [];
  let recoveryRunning = false, recoveryNeedsRead = true, lastSignatureFile: File | undefined;
  const clearSignatureFile = () => {signatureFile.value = ""; lastSignatureFile = undefined;};
  const interrupt = () => { epoch++; host.cancel(); };
  const value = (key: string) => { const v = inputs[key].value; if (transportUint(v, key === "min_first_chainwork_delta" ? 128n : 64n) === 0n) throw Error("positive funding limit required"); return v; };
  const policy = (): WalletFundingRiskPolicy => Object.fromEntries(riskFields.map(([key]) => [key, value(key)])) as WalletFundingRiskPolicy;
  function clear(resetFields = false): void {
    clearSignatureFile(); recoveryNeedsRead = true; clearNoticeFile(); noticeRecoveryNeedsRead = true; noticeEvidence = null; noticePrivate = null; noticePaused = false;
    selected = undefined; context = null; readyPair = null; frozen = signed = undefined; signingIntent = null; localNotice = peerNotice = null; noticeIntent = null; restoredInputs = null;
    disclosures = []; broadcasts = []; preflightId.replaceChildren(new Option("Select allowed precheck", "")); originals.open = false;
    peerTransaction.hidden = true;
    for (const item of [overview, peerTransaction, status, record, noticeView, noticeDelivery, disclosuresView, broadcastsView, reconciliation]) item.textContent = "";
    if (resetFields) {
      for (const input of textInputs) setTextValue(input, "");
      locatorFile.value = "";
    }
  }
  function update(): void {
    if (owner !== host.wallet()) { interrupt(); owner = host.wallet(); demoTrade = undefined; watches = []; clear(true); trades.replaceChildren(new Option("Select original swap", "")); }
    const busy = host.busy(), writable = !!owner && !owner.recoveryOnly, loaded = !!selected && selected.ownership.trade_id === trades.value;
    let complete = false, livePolicy = false, chainService = false, relayService = false;
    try {
      policy(); livePolicy = true;
      for (const [key] of feeFields) value(key);
      complete = signingUint(inputs.fee_sat.value) <= signingUint(inputs.local_fee_cap.value) && signingUint(inputs.local_fee_cap.value) <= signingUint(inputs.max_fee_sat.value);
    } catch {}
    const electrum = Object.values(PUBLIC_SIGNET_ELECTRUM).some(source => source === endpoint.value);
    if (electrum) chainService = true;
    else try { parseSignetEndpoints([endpoint.value]); chainService = true; } catch {}
    try { checkedPrivateRelayEndpoint(relay.value); relayService = true; } catch {}
    const first = selected?.ownership.local_leg === "first", peerLocation = first || !!peerNotice && /^(0|[1-9][0-9]{0,9})$/.test(peerHeight.value);
    const allowed = disclosures.find(row => row.attempt_id === preflightId.value);
    const unresolved = broadcasts.some(row => !(row.status === "rejected" && row.outcome?.state === "rejected" && row.outcome.reason === "policy"));
    list.disabled = busy || !owner; trades.disabled = busy || !owner || !watches.length; read.disabled = busy || !owner || !trades.value;
    signatureFile.disabled = busy || !owner || !loaded || !frozen || !!signed || recoveryNeedsRead || signingIntent?.status !== "prepared" || !!signingIntent.signature_recovery;
    recover.disabled = signatureFile.disabled || signatureFile.files?.length !== 1;
    recoverStop.disabled = !recoveryRunning;
    restoreInputs.disabled = busy || !writable || !loaded || !frozen || !!signed || signingIntent?.status === "prepared";
    reconcileIsolation.disabled = busy || !writable || !loaded;
    const hasLocators = !!(locatorFile.files?.length || restoredInputs);
    automaticHelp.hidden = hasLocators || !!frozen || !!signed;
    if (automaticHelp.hidden) prepare.removeAttribute("aria-describedby");
    else prepare.setAttribute("aria-describedby", automaticHelp.id);
    const combined = !!host.demo && !!selected && endpoint.value === PUBLIC_SIGNET_ELECTRUM[selected.ownership[selected.ownership.local_leg].chain];
    prepare.hidden = combined && !!signed;
    broadcast.hidden = combined && (!signed || unresolved);
    prepare.textContent = combined ? "Confirm funding" : frozen && !signed ? "Verify and sign frozen Signet funding" :
      hasLocators ? "Verify, freeze and sign Signet funding" : "Automatically select and prepare Signet funding";
    prepare.disabled = busy || !writable || !loaded || !context || !readyPair || !!signed || signingIntent?.status === "prepared" || !complete || !peerLocation || (!!frozen && !hasLocators);
    preflight.hidden = !!host.demo || electrum;
    preflight.disabled = preflight.hidden || busy || !writable || !signed || !livePolicy || !chainService || !/^[1-9][0-9]{0,3}$/.test(blocks.value) || Number(blocks.value) > 1008;
    broadcast.disabled = busy || !writable || !signed || !livePolicy || !chainService || unresolved || !electrum &&
      (allowed?.status !== "allowed" || allowed.endpoint !== endpoint.value || signetFundingPreflightDeadline(allowed) <= BigInt(Math.floor(Date.now() / 1000)));
    reconcile.disabled = busy || !writable || !signed;
    let noticeLive = false;
    if (noticeEvidence && selected) {const event = JSON.parse(noticeEvidence.inner_event_json), now = BigInt(Math.floor(Date.now()/1000));
      noticeLive = [event.expires_at, selected.ownership.local_leg === "first" ? selected.ownership.first_funding_utc : selected.ownership.second_funding_utc,
        ...event.payload.ready_events.map((e: {expires_at: string}) => e.expires_at)].every(end => now < BigInt(end));}
    noticeSignatureFile.disabled = busy || !owner || !loaded || !signed || noticeRecoveryNeedsRead || noticeIntent?.status !== "prepared" || !!noticeEvidence;
    noticeRecover.disabled = noticeSignatureFile.disabled || noticeSignatureFile.files?.length !== 1;
    noticeRecoverStop.disabled = !noticeRecoveryRunning;
    noticeSeal.disabled = busy || !writable || !loaded || !context || !noticeEvidence || !!noticePrivate || noticeRecoveryNeedsRead || !noticeLive || noticePaused;
    noticeSign.disabled = busy || !writable || noticePaused || !signed || !!localNotice || noticeIntent?.status === "prepared" || !/^[1-9][0-9]{0,3}$/.test(lifetime.value) || Number(lifetime.value) > 3600;
    noticeSend.disabled = busy || !writable || noticePaused || !localNotice || !relayService;
    noticeReceive.disabled = busy || !writable || !loaded || !readyPair || !relayService;
    preflightId.disabled = busy || !writable || !disclosures.length;
    for (const item of [...Object.values(inputs), locatorFile, endpoint, blocks, lifetime, relay]) item.disabled = !writable;
    peerHeight.disabled = !writable || first;
  }
  function action(trigger: HTMLButtonElement, pending: string, task: (wallet: BrowserSignetWallet, signal: AbortSignal, check: () => void) => Promise<void>): void {
    trigger.focus({preventScroll: true});
    const original = host.wallet(), generation = epoch;
    const failure = trigger === prepare ? (host.demo ? "Funding was interrupted. Check the original transaction record on this page." : "Funding preparation did not complete. Check the funding and balance consolidation records.") :
      "The Signet funding operation did not complete. Check the saved records. A disclosed transaction may still be mined.";
    void host.run(status, pending, failure, async signal => {
      const check = () => { signal.throwIfAborted(); if (!original || host.wallet() !== original || generation !== epoch) throw Error("Signet funding context changed"); };
      check(); await task(original!, signal, check); check();
    }).finally(() => { const focus = !trigger.disabled ? trigger : (trigger === recover || trigger === noticeRecover || trigger === noticeSeal) && !read.disabled ? read : null;
      if (generation === epoch && host.wallet() === original && focus?.isConnected &&
        (document.activeElement === document.body || document.activeElement === trigger)) focus.focus(); });
  }
  function applyFrozenInputs(saved: SignetFrozenFundingInputs): void {
    if (!frozen || canonicalJson(saved.template) !== canonicalJson(frozen.template) ||
        saved.first_funding_hint && saved.first_funding_hint.notice_event_id !== peerNotice?.event_id)
      throw Error("Signet frozen proposal no longer matches the original");
    restoredInputs = saved;
    locatorFile.value = "";
    for (const [key, value] of Object.entries({fee_sat: saved.fee_sat, local_fee_cap: saved.local_fee_cap,
      local_cpfp_reserve: saved.local_cpfp_reserve, ...saved.input_policy})) setTextValue(inputs[key], value);
    setTextValue(peerHeight, saved.first_funding_hint?.creation_height ?? "");
    preflightId.value = "";
  }
  async function load(wallet: BrowserSignetWallet, check: () => void, preferred = preflightId.value): Promise<string> {
    const watch = watches.find(v => v.ownership.trade_id === trades.value); if (!watch) throw Error("missing original funding watch");
    const id = watch.ownership.trade_id;
    let original: SignetFundingDraft["context"] | null = null;
    for (const row of await wallet.listNegotiations()) {
      if (!row.bound || row.status !== "signed" || row.kind === "order") continue;
      const saved = row.kind === "accept" ? (await wallet.getMakerAccept(row.session_nonce))?.context_json : (await wallet.getTakerTake(row.session_nonce))?.binding?.context_json;
      check(); if (!saved) continue;
      const c = JSON.parse(saved);
      if (c.accept.payload.trade_id === id) {
        if (c.accept.payload.agreement_id !== watch.ownership.agreement_id || c[watch.ownership.party === "maker" ? "order" : "take"].author_pubkey !== watch.ownership.local_author_pubkey) throw Error("funding original changed");
        original = c; break;
      }
    }
    const [allFrozen, allSigned, local, peer, ownNotice, remoteNotice, deliveries, preflights, submits, intent, noticeState, evidence, envelope, termination] = await Promise.all([
      wallet.listFrozenFunding(), wallet.listSignedFunding(), wallet.getSwapReady(id), wallet.getSwapPeerReady(id), wallet.getSwapFundingNotice(id), wallet.getSwapPeerFundingNotice(id),
      wallet.getSwapFundingNoticeDeliveries(id), wallet.getSwapFundingDisclosures(id), wallet.getSwapFundingBroadcasts(id), wallet.getFundingSigningIntent(id, watch.ownership.local_leg), wallet.getSwapFundingNoticeIntent(id), wallet.getSwapFundingNoticeRecoveredSignature(id), wallet.getSwapFundingNoticePrivate(id), wallet.getSwapTermination(id),
    ]);
    check(); selected = watch; context = original;
    readyPair = local && peer ? watch.ownership.role === "Initiator" ? [JSON.parse(local.event_json), JSON.parse(peer.inner_event_json)] : [JSON.parse(peer.inner_event_json), JSON.parse(local.event_json)] : null;
    frozen = allFrozen.find(v => v.template.trade_id === id && v.template.leg === watch.ownership.local_leg);
    signed = allSigned.find(v => v.template.trade_id === id && v.template.leg === watch.ownership.local_leg);
    signingIntent = intent; recoveryNeedsRead = false; clearSignatureFile();
    localNotice = ownNotice; peerNotice = remoteNotice; noticeIntent = noticeState; noticeEvidence = evidence; noticePrivate = envelope; noticePaused = termination?.paused === true; noticeRecoveryNeedsRead = false; clearNoticeFile(); disclosures = preflights; broadcasts = submits;
    if (host.demo && !wallet.recoveryOnly && frozen && !signed && signingIntent?.status !== "prepared" &&
        !restoredInputs && !locatorFile.files?.length) {
      const saved = await wallet.getFrozenFundingInputs(id, watch.ownership.local_leg);
      check();
      if (saved) applyFrozenInputs(saved);
    }
    peerTransaction.hidden = !remoteNotice;
    if (remoteNotice) {
      const chain = watch.ownership[remoteNotice.leg].chain;
      peerTransaction.textContent = (remoteNotice.leg === "first" ? "First leg." : "Second leg.") + " · " +
        chainNames[chain] + " · " + fundingAmount(chain, remoteNotice.amount_sat) +
        " :: Transactions ID " + remoteNotice.txid + " • Output " + remoteNotice.vout;
    } else peerTransaction.textContent = "";
    overview.textContent = (wallet.recoveryOnly ? "Read-only restored copy... " : "") + watch.ownership.role + " · " + chainNames[watch.ownership[watch.ownership.local_leg].chain] + " · " +
      (signed ? "Signed " + signed.template.txid : signingIntent?.status === "prepared" ? "Signing outcome unknown. Review the original intent manually. Re-signing and disclosure are blocked for " + signingIntent.template.txid : frozen ? "Frozen " + frozen.template.txid : "Not yet frozen") + (!context ? " :: Original negotiation records are missing. Funding preparation is blocked." : "") + (!readyPair ? " • Waiting for both READY records" : "");
    if (!signed && signingIntent?.status === "prepared")
      overview.textContent += ". If you kept the original signed transaction HEX, select \"Original funded document\" and click \"Verify and save original financing signature\". The signature cannot be recovered from the transaction ID alone. ";
    if (signed?.format === "purity-signet-wallet-recovered-funding-v1") overview.textContent += " • The original financial signature was recovered; The original signature date was not proven and could have been disseminated earlier. Historical verification UTC:" +
      signed.evaluated_at_utc + "; This time, UTC was approved/completed:" + signed.signature_recovery.approved_at_utc + " / " + signed.signature_recovery.completed_at_utc + ". The original deadline is maintained against the current risk door. ";
    record.textContent = JSON.stringify({watch, frozen: frozen ?? null, signed: signed ?? null, signing_intent: signingIntent}, null, 2);
    if (evidence) overview.textContent += " • The original internal signature of the financial notification has been retrieved; The original signature date was not proven and could have been disseminated earlier. Historical verification UTC " + noticeState!.prepared_at_utc + "; UTC adopted/completed this time " + evidence.signature_recovery.approved_at_utc + " / " + evidence.signature_recovery.completed_at_utc + ". Original prepared and deadline maintained. ";
    if (envelope) overview.textContent += envelope.status === "prepared" ? " The results of the independent PRIVATE are unknown and re-encapsulating or sending is prohibited.; Maintenance of original funding and protection obligations" : " • Independent PRIVATE saved encrypted; actual Native/completion UTC " + envelope.native_at_utc + " / " + envelope.sealed_at_utc + "; Sending a separate approval";
    else if (evidence) overview.textContent += " • Not yet independently sealed and prohibited from sending";
    if (noticePaused) overview.textContent += " :: Cooperation has been suspended and history and financial protection maintained";
    const submissionHistory = submits.some(row => row.status === "unknown")
      ? "Broadcast was attempted and the result is unknown. Do not resend automatically; continue to observe the original funds and refunds. "
      : submits.some(row => row.status === "accepted")
        ? "Node reported receiving funding. Please continue to observe the original funds and refunds. "
        : "";
    if (submissionHistory) overview.textContent += " · " + submissionHistory;
    if(noticeState && !evidence) overview.textContent += noticeState.status === "prepared" ? " :: The results of the signature/enclosed financial notice are unknown and re-signing or sending is prohibited; Maintenance of original financing and protection obligations" : " • Financial notification of actual Native/complete UTC " + noticeState.native_at_utc + " / " + noticeState.completed_at_utc;
    const {inner_event_json: _rawNotice, ...evidenceView} = evidence ?? {inner_event_json: null};
    noticeView.textContent = JSON.stringify({local: ownNotice, peer: remoteNotice, ...(noticeState?{intent:noticeState}:{}), ...(evidence?{signature_evidence: evidenceView}:{}), ...(envelope?{private:envelope}:{}), cooperative_paused: noticePaused}, null, 2); noticeDelivery.textContent = JSON.stringify(deliveries, null, 2);
    disclosuresView.textContent = JSON.stringify(preflights, null, 2); broadcastsView.textContent = JSON.stringify(submits, null, 2);
    preflightId.replaceChildren(new Option("Select allowed precheck", ""), ...preflights.map(v => new Option(v.status + " · " + v.endpoint + " · " + v.attempt_id, v.attempt_id)));
    if (preflights.some(v => v.attempt_id === preferred)) preflightId.value = preferred;
    update();
    return submissionHistory;
  }
  const approve: SignetFundingSigningApproval & SignetFundingPreflightApproval & SignetFundingBroadcastApproval = (request, signal) => {
    if (request.funds_authorized !== false || request.broadcast_authorized !== false) throw Error("invalid funding approval");
    const {template, tips, peer_first} = request.review;
    const signing = request.operation === "SIGN_SIGNET_FUNDING";
    const title = signing ? "Sign Signet Funding" : request.operation === "PREFLIGHT_SIGNET_FUNDING" ? "Disclosure of Signet funding for pre-screening" : "Broadcast Signet Funding";
    const rows: [string, string][] = [["Original Exchange", template.trade_id], ["Original agreement", template.agreement_id], ["Legs/chains", template.leg + " / " + chainNames[template.chain]],
      ["Exact Txid", template.txid], ["Contract amount (minimal unit)", template.htlc_amount], ["I’m in change (minimal unit)", template.change_amount], ["Cost (minimal unit)", template.fee_sat],
      ["Current double-chain risk limit", JSON.stringify(request.review.policy)], ["Double-chain verified chain tipping.", tips.bitcoin.tip_hash + " / " + tips.purity.tip_hash]];
    if (peer_first) rows.push(["First leg confirmation and chain work.", peer_first.confirmed.output.confirmations + " / " + peer_first.chainwork_delta]);
    if (!signing) rows.push(["Receiving chain services", request.endpoint], ["Wtxid", request.wtxid], ["Virtual Size", request.vsize]);
    if (request.operation === "BROADCAST_SIGNET_FUNDING" && request.preflight_attempt_id !== null) rows.push(["This pre-screening", request.preflight_attempt_id]);
    if (request.operation === "PREFLIGHT_SIGNET_FUNDING") rows.push(["Cost target (number of blocks)", request.blocks]);
    return fundingConsent(title, signing ? "Sign the original frozen transaction locally and save it encrypted. This step leaves the transaction local and preserves the frozen funding. If signing fails, check the original record." :
      "The chain service can broadcast immediately after receiving the signed transaction. The disclosure cannot be withdrawn, even if you decline a later broadcast, close the page, or the request fails. Keep the original record and the ability to refund, and continue monitoring the transaction.", rows, request.approval_deadline_utc, signal);
  };
  list.onclick = () => action(list, "Reading original funding exchange...", async (wallet, _signal, check) => {
    const rows = (await wallet.listSwapWatches()).filter(row => !host.demo || row.ownership.trade_id === demoTrade);
    check(); clear(true); watches = rows;
    trades.replaceChildren(new Option("Select original swap", ""), ...rows.map(v => new Option(v.ownership.role + " · " + v.ownership.trade_id, v.ownership.trade_id)));
    status.textContent = rows.length ? "Please select the original exchange and read the records. " : "There is no registered exchange for the current wallet. ";
  });
  read.onclick = () => action(read, "Authenticating original funding history...", async (wallet, _signal, check) => {
    try {
      const submissionHistory = await load(wallet, check);
      status.textContent = submissionHistory + "Local authentication original read; Does not represent approval of current chain funds. ";
    } catch (error) {clear(); update(); throw error;}
  });
  recover.onclick = () => {
    if (recover.disabled || host.busy()) return;
    recoveryRunning = true;
    action(recover, "Verifying original funded signature file...", async (wallet, signal, check) => {
      const watch = selected!, intent = signingIntent!, template = frozen!.template, file = signatureFile.files?.[0];
      const reload = async () => {check(); await load(wallet, check);};
      try {
        if (!file || signatureFile.files?.length !== 1 || file.size === 0 || file.size > 800000 || intent.status !== "prepared" || intent.signature_recovery) throw Error("missing original funding signature file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve, reject) => {
          const cancel = () => {signal.removeEventListener("abort", cancel); reject(signal.reason);};
          signal.addEventListener("abort", cancel, {once: true}); if (signal.aborted) cancel();
          reading.then(value => {signal.removeEventListener("abort", cancel); if (signal.aborted) {new Uint8Array(value).fill(0); return;} resolve(value);},
            error => {signal.removeEventListener("abort", cancel); reject(error);});
        });
        const buffer = new Uint8Array(data); let raw: string;
        try {raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buffer);} finally {buffer.fill(0);}
        check(); if (signatureFile.files?.[0] !== file || raw.length > 800000 || !/^(?:[0-9a-f]{2})+$/.test(raw)) throw Error("invalid original funding signature file");
        const approveRecovery: SignetFundingSignatureRecoveryApproval = async (q, stop) => {
          check();
          const old = JSON.parse(q.original_record_json), verified = JSON.parse(q.candidate_json), original = JSON.parse(old.context_json);
          if (q.operation !== "RECOVER_SIGNET_FUNDING_SIGNATURE" || q.wallet_id !== wallet.id || q.trade_id !== watch.ownership.trade_id || q.leg !== watch.ownership.local_leg ||
              q.recovery_only !== wallet.recoveryOnly || q.adoption_clock !== "approved_at_utc" || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true ||
              Object.keys(fundingRecoveryFlags).some(k => q[k as keyof typeof fundingRecoveryFlags] !== false) || old.wallet_id !== wallet.id || old.status !== "prepared" || old.result !== null || old.completed_at_utc !== null ||
              canonicalJson(old.template) !== canonicalJson(template) || old.prepared_at_utc !== intent.prepared_at_utc || old.approved_at_utc !== intent.approved_at_utc || old.approval_deadline_utc !== intent.approval_deadline_utc ||
              original.now_utc !== intent.prepared_at_utc || verified.format !== "purity-signet-funding-signature-recovery-v1" || verified.trade_id !== template.trade_id || verified.agreement_id !== template.agreement_id ||
              verified.chain !== template.chain || verified.leg !== template.leg || verified.txid !== template.txid || verified.signed_tx_hex !== raw || verified.evaluated_at_utc !== intent.prepared_at_utc || signatureFile.files?.[0] !== file)
            throw Error("invalid original funding signature recovery approval");
          const yes = await fundingConsent("Preservation of evidence of original financial signature", "Keep verified original signatures encrypted only on this machine and do not re-sign, read chains, disclose or broadcast. The original signature date was not proven and could have been disseminated earlier; Maintenance of the original observation and refund obligation without release of input or inventory. The current risk and subsequent operation are approved separately, with the original duration unchanged, so read-only copy recovery will not activate. ", [
            ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")],
            ["Original orientation/personal role", original.order.payload.side + " / " + watch.ownership.role], ["Original exchange/agreement", template.trade_id + " / " + template.agreement_id],
            ["Original leg/chain", template.leg + " / " + chainNames[template.chain]], ["Original contribution txid/verified wtxid", template.txid + " / " + verified.wtxid],
            ["Contract amount/person change/cost (minimal unit)", template.htlc_amount + " / " + template.change_amount + " / " + template.fee_sat],
            ["End of original contribution (UTC seconds)", watch.ownership.local_leg === "first" ? watch.ownership.first_funding_utc : watch.ownership.second_funding_utc],
            ["Original verification reference/approval/cut-off (UTC seconds, no proof of signing time)", intent.prepared_at_utc + " / " + intent.approved_at_utc + " / " + intent.approval_deadline_utc],
            ["Summary of original intent", q.original_record_digest], ["Summary of the source/action nonce", q.source_digest + " / " + q.operation_nonce],
            ["This time, the clock is adopted.", "Independently record UTC approval and completion without changing the original deadline."], ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
          ], q.approval_deadline_utc, stop);
          check(); if (signatureFile.files?.[0] !== file) throw Error("original funding signature file changed"); return yes;
        };
        const result = await wallet.recoverFundingSignature(watch.ownership.trade_id, watch.ownership.local_leg, raw, approveRecovery, signal);
        await reload(); status.textContent = result ? "Encrypted preservation of original funded signature evidence; The original signature date was not proven and could have been disseminated earlier. Not disclosed or broadcast, original duration maintained with door ban. " : "Declined to save; the original unknown intent is kept. ";
      } catch (error) {
        try {await reload();} catch {if (!signal.aborted) clear(); recoveryNeedsRead = true;}
        throw error;
      } finally {clearSignatureFile(); recoveryRunning = false; update();}
    });
  };
  recoverStop.onclick = () => {interrupt(); clearSignatureFile(); recoveryNeedsRead = true; status.textContent = "The original contribution document has been cancelled, please reread the permanent record; Unknown does not automatically retry. "; update();};
  restoreInputs.onclick = () => action(restoreInputs, "Reading original source of the freeze proposal...", async (wallet, _signal, check) => {
    const watch = selected!; restoredInputs = null;
    const saved = await wallet.getFrozenFundingInputs(watch.ownership.trade_id, watch.ownership.local_leg); check();
    if (!saved) { status.textContent = "The record does not save the input source; Please provide the original location document and cannot be inferred from the vacancy. "; return; }
    applyFrozenInputs(saved);
    for (const [key] of riskFields) setTextValue(inputs[key], "");
    status.textContent = "The original proposal data were restored, not signed or sent; Please complete this risk limit, revalidate the current evidence and independently approve it. The signature result is unknown and cannot be restored automatically. ";
  });
  reconcileIsolation.onclick = () => action(reconcileIsolation, "Reconciling original balance-processing transactions...", async (wallet, signal, check) => {
    const id = selected!.ownership.trade_id;
    const result = await host.withReaders(signal, (readers, stop) => wallet.reconcileAutomaticIsolation(id, readers,
      (request, approvalSignal) => fundingConsent("Reissuance of original balance processing transactions",
        "Reissuance of original bytes of previously signed transactions to this wallet. Original charges and transactions ID maintained. ",
        [["Trade chain", chainNames[request.chain]], ["Original Received Address", request.address], ["Original amount/handling fee", request.amount_sat + " / " + request.fee_sat]],
        request.approval_deadline_utc, approvalSignal), stop));
    check();
    status.textContent = {
      accepted: "Chain services received original balance-processing transactions. ",
      confirmed: "Original balance-processing transaction confirmed. ",
      conflict: "Checked to confirm conflict and release original input appointment. Original signature reserved. ",
      declined: "Declined resending the original transaction. ",
      mempool: "Original balance-processing transaction still in the memory pool. ",
      unknown: "There’s not enough evidence to confirm the transaction, and the entry is still valid. ",
    }[result.kind] + " · " + result.txid;
  });
  prepare.onclick = () => action(prepare, "Validates the source of the selection and the original funding proposal...", async (wallet, signal, check) => {
    const watch = selected!, original = context!, pair = readyPair!, limits = policy(), file = locatorFile.files?.[0];
    const saved = restoredInputs;
    if (file ? file.size === 0 || file.size > 1_048_576 : frozen && !saved) throw Error("invalid Signet locator file");
    const fees = Object.fromEntries(feeFields.slice(0, 3).map(([key]) => [key, value(key)])) as Pick<SignetFundingDraft, "fee_sat" | "local_fee_cap" | "local_cpfp_reserve">;
    const inputPolicy = {min_input_depth: value("min_input_depth"), intended_min_depth: value("intended_min_depth"), opposite_min_depth: value("opposite_min_depth")};
    const peer = watch.ownership.local_leg === "second" ? {first_notice: JSON.parse(peerNotice!.event_json), creation_height: index(peerHeight.value)} : undefined;
    const locators = file ? parseSignetFundingLocators(new TextDecoder("utf-8", {fatal: true}).decode(await file.arrayBuffer())) : saved?.locators; check();
    await host.withReaders(signal, async (readers, stop) => {
      let selectedInputs: readonly SignetFundingLocator[] | undefined | null = locators;
      if (!selectedInputs) {
        const {ownership} = watch;
        const deadline = 1000 * Math.min(Number(ownership.local_leg === "first" ? ownership.first_funding_utc : ownership.second_funding_utc),
          ...pair.map(event => Number((event as {expires_at: string}).expires_at)));
        const approveTransfer: SignetIsolationTransferApproval = (request, approvalSignal) => fundingConsent("Collapse Signet Wallet Balance",
          "This transfer transfers money back to the wallet and requires a separate fee. Check transactions locally after approval before submitting to selected Electrum service. It’ll be available for funding only after confirmation. ", [
            ["Chain", chainNames[request.chain]], ["Receiving chain services", request.endpoint], ["Personal receipt address", request.address],
            ["Amount to be paid (minimal unit)", request.amount_sat], ["Fees (minimal unit)", request.fee_sat],
          ], request.approval_deadline_utc, approvalSignal);
        let pending: string | undefined, missed: unknown;
        while (Date.now() < deadline) {
          missed = undefined;
          const result = await wallet.prepareAutomaticFundingInputs(ownership.trade_id, readers, inputPolicy, fees, limits, approveTransfer, peer, stop)
            .catch(error => {
              stop.throwIfAborted();
              if (error instanceof SignetTipMovedError) return {kind: "retry"} as const;
              if (!pending) throw error;
              missed = error;
              return null;
            });
          check();
          if (Date.now() >= deadline) break;
          if (result?.kind === "funding") {
            selectedInputs = result.locators;
            break;
          }
          if (result && result.kind !== "pending" && result.kind !== "retry") {
            status.textContent = {
              "no-anchor": mainnet ? "The wallet has no verifiable isolated inputs. Add a confirmed coin that descends from a coinbase mined after the fork." :
                "The wallet has no verifiable isolated inputs. Add suitable test coins.",
              "ancestry-unavailable": "Electrum could not verify the ancestry of some inputs. Automatic coin selection found no usable inputs. Import known input locators in advanced settings or add confirmed test coins with shorter transaction ancestry.",
              insufficient: host.demo ? "There are not enough eligible confirmed test coins." : "The available balance or fee budget is too low.",
              declined: "Balance consolidation was declined.",
              conflict: "A confirmed transaction conflicts with the original balance consolidation. Check the original record in advanced coin selection.",
            }[result.kind];
            return;
          }
          if (result?.kind === "pending") pending = result.txid;
          status.textContent = pending ? "Waiting for the isolation transaction to reach the required confirmations. " + pending + (host.demo ? "" : staleTipHint(missed)) : "The chain tip or original record changed. Retrying coin selection…";
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              stop.removeEventListener("abort", cancel);
              resolve();
            }, Math.max(0, Math.min(15_000, deadline - Date.now())));
            function cancel() {
              clearTimeout(timer);
              reject(stop.reason);
            }
            stop.addEventListener("abort", cancel, {once: true});
            if (stop.aborted) cancel();
          });
        }
        if (!selectedInputs) {
          status.textContent = pending ? "The funding window has closed. Check the original consolidation transaction in advanced coin selection. " + pending + (host.demo ? "" : staleTipHint(missed)) : "The funding window has closed.";
          return;
        }
      }
      const chain = watch.ownership[watch.ownership.local_leg].chain;
      const combined = host.demo && endpoint.value === PUBLIC_SIGNET_ELECTRUM[chain];
      if (combined) {
        const observations = await wallet.observeSwapWatch(watch.ownership.trade_id, readers, stop);
        check();
        if (Object.values(observations).some(state => !state.latest || state.pause || state.outcome !== "observed"))
          throw Error("Chain observations are incomplete. Refresh the on-chain progress for both chains.");
        if (observations[watch.ownership.local_leg].funding) throw Error("The original funding is already visible on-chain. Check that transaction.");
      }
      const preparePreview = () => wallet.prepareFunding(watch.ownership[watch.ownership.local_leg].chain, readers, selectedInputs, inputPolicy,
        {...fees, context: original, leg: watch.ownership.local_leg, initiator_ready: pair[0], participant_ready: pair[1]}, stop);
      const preview = await preparePreview();
      check(); const {template} = preview;
      if (template.trade_id !== watch.ownership.trade_id || template.agreement_id !== watch.ownership.agreement_id || template.leg !== watch.ownership.local_leg || template.chain !== watch.ownership[watch.ownership.local_leg].chain) throw Error("funding preview changed original");
      if (frozen && canonicalJson(frozen.template) !== canonicalJson(template)) throw Error("Signet proposal differs from the original frozen funding");
      if (combined) {
        const result = await wallet.confirmDemoFunding(preview, limits, peer, (transaction, url, deadline, approvalSignal) => {
          const leg = transaction.leg;
          const accept = original.accept as {payload: {settlement: Record<typeof leg, {refund_locktime: string}>}};
          const refundTime = new Date(Number(accept.payload.settlement[leg].refund_locktime) * 1000);
          return fundingConsent("Sign and broadcast this funding transaction", "Approving reserves the inputs, signs this transaction, and submits it to the Electrum server below.", [
            ["Funding", (leg === "first" ? "First leg" : "Second leg") + " · " + chainNames[chain]],
            ["Amount to lock", fundingAmount(chain, transaction.htlc_amount)], ["Fee", fundingAmount(chain, transaction.fee_sat)],
            ["Change", fundingAmount(chain, transaction.change_amount)],
            ["Refund timelock (UTC)", refundTime.toLocaleString("en-US", {dateStyle: "medium", timeStyle: "medium", timeZone: "UTC"})],
            ["Transaction ID", transaction.txid], ["Broadcast via Electrum", url],
          ], deadline, approvalSignal);
        }, stop).finally(async () => {check(); await load(wallet, check);});
        check();
        status.textContent = !result ? "Funding was not approved." : result.status === "accepted" ? "Electrum accepted the original funding transaction. Tracking on-chain confirmations." :
          result.status === "unknown" ? "The broadcast result is unknown. Checking the original transaction." : "Electrum rejected the funding transaction. Check the original record.";
        return;
      }
      let signingPreview = preview;
      if (!frozen) {
        const risk = await wallet.reviewFundingRisk(preview, limits, peer, stop); check();
        const now = Math.floor(Date.now() / 1000);
        const end = Math.min(now + 30, ...Object.values(risk.tips).map(t => Number(t.observed_at_utc) + Number(limits.max_tip_age_seconds)));
        const amounts = [["Chain/legs", chainNames[template.chain] + " / " + template.leg], ["Contract amount", template.htlc_amount],
          ["My Change/CPFP reserve", template.change_amount + " / " + fees.local_cpfp_reserve], ["Cost/local cap", template.fee_sat + " / " + fees.local_fee_cap]] as const;
        const technical = [["Original Exchange", template.trade_id], ["Exact Txid", template.txid],
          [host.demo ? "Electrum funding inputs" : "Verified currency selection and isolation", JSON.stringify(preview.input_reviews)], ["Current double-chain risk review", JSON.stringify(risk)]] as const;
        const allowed = await fundingConsent("Freezing Signet Funding", `Approve within ${end - now} seconds. Freezing reserves the inputs locally. Signing and broadcast each require separate approval.`,
          amounts, String(end), stop, technical);
        check();
        if (!allowed) {
          status.textContent = Math.floor(Date.now() / 1000) >= end
            ? "Freezing approval timed out. No funding record was created. Prepare and verify funding again before approving."
            : "Declined freezing; no new funding was recorded. ";
          return;
        }
        const saved = await wallet.freezeFunding(preview, stop); check();
        await load(wallet, check);
        status.textContent = "The original funding has been frozen and re-checking the double-chain input for independent signature...";
        signingPreview = await preparePreview(); check();
        if (canonicalJson(signingPreview.template) !== canonicalJson(saved.template))
          throw Error("Signet signing proposal differs from the exact frozen funding");
      }
      const result = await wallet.stageFundingSignature(signingPreview, limits, approve, peer, stop).catch(async error => {
        if (!signal.aborted) {
          try {check(); await load(wallet, check);} catch {clear(); update(); throw error;}
          const timeout = error instanceof Error && (error.name === "TimeoutError" ||
            error.message === "Signet funding signing approval expired" || error.message === "stale Signet funding risk tips");
          if (!signed && signingIntent?.status === "prepared") {
            const reason = timeout ? "Signing timeout. " : "Signature not completed. " + (error instanceof Error ? error.message + "." : "");
            status.textContent = reason + "The wallet saved only the signing intent locally. No funding was broadcast. Check the original transaction and recovery instructions below.";
            return undefined;
          }
          if (frozen && !signed && !signingIntent && timeout) {
            status.textContent = "Signing verification or approval timed out. The original funding is still frozen. Select Verify and sign frozen Signet funding to try again.";
            return undefined;
          }
        }
        throw error;
      });
      check();
      if (result === undefined) return;
      await load(wallet, check); status.textContent = result ? "Original funding signed and encrypted, not disclosed or broadcast. " : "Declined signing; the original freeze and reservation are kept. ";
    });
  });
  preflight.onclick = () => action(preflight, "I’m preparing to make an independent financial disclosure...", async (wallet, signal, check) => {
    const id = selected!.ownership.trade_id, url = parseSignetEndpoints([endpoint.value])[0], target = index(blocks.value), limits = policy();
    const result = await host.withReaders(signal, (readers, stop) => wallet.preflightSwapFunding(id, readers, url, target, limits, approve, stop));
    check(); await load(wallet, check, result?.attempt_id); status.textContent = result ? "Original contribution pre-screening:" + result.status + "; Disclosures that transactions can be broadcasted and must continue to be observed. " : "Declined disclosure; nothing was sent. ";
  });
  broadcast.onclick = () => action(broadcast, "Preparing an independent funding broadcast approval...", async (wallet, signal, check) => {
    const electrum = Object.values(PUBLIC_SIGNET_ELECTRUM).some(source => source === endpoint.value);
    const id = selected!.ownership.trade_id, url = electrum ? endpoint.value : parseSignetEndpoints([endpoint.value])[0];
    const attempt = electrum ? null : preflightId.value, limits = policy();
    const result = await host.withReaders(signal, (readers, stop) => wallet.broadcastSwapFunding(id, readers, url, attempt, limits, approve, stop));
    check(); await load(wallet, check); status.textContent = result ? "Original funded broadcasting:" + result.status + "; Please wait for confirmation on the chain and check the transaction if the results are unknown. " :
      electrum ? "Declined this broadcast. " : "Declined this broadcast; an earlier disclosure may still be mined. ";
  });
  reconcile.onclick = () => action(reconcile, "Reconciling original funding and witness...", async (wallet, signal, check) => {
    const id = selected!.ownership.trade_id, url = broadcasts.some(v => v.endpoint === endpoint.value) ? endpoint.value : undefined;
    const faults: unknown[] = [];
    const result = await host.withReaders(signal, (readers, stop) =>
      wallet.reconcileSwapFundingBroadcast(id, readers, stop, url, (_leg, error) => faults.push(error)));
    check(); await load(wallet, check); reconciliation.textContent = JSON.stringify(result, null, 2); status.textContent = "This check has been documented; Unknown is not an absentee certificate and does not automatically open for re-issuance. " +
      (host.demo ? "" : staleTipHint(faults));
  });
  noticeSign.onclick = () => action(noticeSign, "Reconciling original funds notification...", async (wallet, signal, check) => {
    const watch = selected!, seconds = lifetime.value, faults: unknown[] = [];
    await host.withReaders(signal, (readers, stop) =>
      wallet.observeSwapWatch(watch.ownership.trade_id, readers, stop, (_leg, error) => faults.push(error))); check();
    const end = String(Math.min(Math.floor(Date.now() / 1000) + 30, Number(watch.ownership.local_leg === "first" ? watch.ownership.first_funding_utc : watch.ownership.second_funding_utc)));
    const allowed = await fundingConsent("Sign Signet Funding Notifications", "Sign and encrypt the original contribution notification only; Do Not Send. Notify the original transaction to be bound with both parties READY, not to change contract or funds txid and deliver a separate approval. ", [
      ["Original Exchange", watch.ownership.trade_id], ["Original contribution txid/wtxid", signed!.template.txid + " / " + signed!.wtxid], ["Validity period (sec)", seconds],
    ], end, signal); check();
    if (!allowed) { status.textContent = "Declined signing the funding notice. "; return; }
    try {await wallet.stageSwapFundingNotice(watch.ownership.trade_id, seconds, signal);}
    catch(error){if(error instanceof Error)error.cause??=faults;if(!signal.aborted){try{check();await load(wallet,check);}catch{clear();update();}}else{clear();update();}throw error;}
    check(); await load(wallet, check); status.textContent = "Original funds notification signed and encrypted, not sent. ";
  });
  noticeRecover.onclick = () => {
    if (noticeRecover.disabled || host.busy()) return;
    noticeRecoveryRunning = true;
    action(noticeRecover, "Verifying original funds notification signature file...", async (wallet, signal, check) => {
      const watch = selected!, intent = noticeIntent!, funding = signed!, file = noticeSignatureFile.files?.[0];
      const reload = async () => {check(); await load(wallet, check);};
      try {
        if (!file || noticeSignatureFile.files?.length !== 1 || file.size === 0 || file.size > 131072 || intent.status !== "prepared" || intent.signature_recovery) throw Error("missing original funding notice file");
        const reading = file.arrayBuffer();
        const data = await new Promise<ArrayBuffer>((resolve, reject) => {
          const cancel = () => {signal.removeEventListener("abort", cancel); reject(signal.reason);};
          signal.addEventListener("abort", cancel, {once: true}); if (signal.aborted) cancel();
          reading.then(value => {signal.removeEventListener("abort", cancel); if (signal.aborted) {new Uint8Array(value).fill(0); return;} resolve(value);},
            error => {signal.removeEventListener("abort", cancel); reject(error);});
        });
        const buffer = new Uint8Array(data); let raw: string;
        try {raw = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buffer);} finally {buffer.fill(0);}
        check(); if (noticeSignatureFile.files?.[0] !== file || new TextEncoder().encode(raw).length > 131072) throw Error("original funding notice file changed");
        const approveRecovery: FundingNoticeRecoveryApproval = async (q, stop) => {
          check(); const old = JSON.parse(q.original_intent_json), candidate = JSON.parse(q.candidate_json), inner = JSON.parse(raw), {event_id: _id, signature: _signature, ...body} = inner;
          const options = JSON.parse(old.options_json);
          if (q.operation !== "RECOVER_SIGNET_FUNDING_NOTICE_SIGNATURE" || q.wallet_id !== wallet.id || q.trade_id !== watch.ownership.trade_id || q.recovery_only !== wallet.recoveryOnly || q.adoption_clock !== "approved_at_utc" || q.signature_time !== "not_proved" || q.prior_propagation_possible !== true ||
            Object.keys(fundingNoticeIntentFlags).some(k => q[k as keyof typeof fundingNoticeIntentFlags] !== false || candidate[k] !== false) || old.wallet_id !== wallet.id || old.trade_id !== q.trade_id || old.status !== "prepared" || old.result !== null || old.native_at_utc !== null || old.completed_at_utc !== null ||
            old.prepared_at_utc !== intent.prepared_at_utc || old.deadline_utc !== intent.deadline_utc || old.source_digest !== intent.source_digest || old.funding_wtxid !== funding.wtxid || options.inner_nonce !== intent.inner_nonce || options.outer_nonce !== intent.outer_nonce ||
            JSON.parse(old.context_json).now_utc !== intent.prepared_at_utc || old.unsigned_json !== canonicalJson(body) || candidate.format !== "purity-signet-local-funding-notice-verification-v1" || candidate.inner_event_json !== raw || candidate.inner_event_id !== inner.event_id ||
            candidate.trade_id !== q.trade_id || candidate.agreement_id !== watch.ownership.agreement_id || candidate.leg !== watch.ownership.local_leg || candidate.funding_txid !== funding.template.txid || candidate.funding_wtxid !== funding.wtxid || candidate.signature_time !== "not_proved" || candidate.prior_propagation_possible !== true || noticeSignatureFile.files?.[0] !== file)
            throw Error("invalid original funding notice recovery approval");
          const yes = await fundingConsent("Maintaining evidence of signature of original funds notification", "Keep verified in-house signatures encrypted only on this machine, without re-signing, not sealing, not sending or operating funds. The original signature date was not proven and could have been disseminated earlier; Original prepared, duration, funds and maintenance of the obligation to protect. Read-only recovery copy only saves evidence. ", [
            ["Personal wallet/mode", wallet.id + (wallet.recoveryOnly ? " / Read-only restored copy" : " / Activity Wallet")], ["Original exchange/agreement", q.trade_id + " / " + candidate.agreement_id],
            ["Original leg/chain/role", candidate.leg + " / " + chainNames[funding.template.chain] + " / " + watch.ownership.role], ["Original fundstxid/wtxid", candidate.funding_txid + " / " + candidate.funding_wtxid],
            ["Original contractual amount (minimum unit)", funding.template.htlc_amount], ["Original noticeevent ID", candidate.inner_event_id], ["Original message created/due (UTC seconds)", inner.created_at + " / " + inner.expires_at],
            ["Original verification reference/cut-off (UTC seconds, no proof of signing time)", intent.prepared_at_utc + " / " + intent.deadline_utc], ["Summary of the source/action nonce", q.source_digest + " / " + q.operation_nonce],
            ["This time, the clock is adopted.", "Independently record UTC approval and completion without changing the original deadline."], ["Deadline for this saved authorization (UTC seconds)", q.approval_deadline_utc],
          ], q.approval_deadline_utc, stop);
          check(); if (noticeSignatureFile.files?.[0] !== file) throw Error("original funding notice file changed"); return yes;
        };
        const result = await wallet.recoverSwapFundingNoticeSignature(watch.ownership.trade_id, raw, approveRecovery, signal);
        await reload(); status.textContent = result ? "Encrypted storage of signature evidence for the original funds notification; The original signature date was not proven and could have been disseminated earlier. Not sealed or sent, original period maintained. " : "Declined to save the original notice; the original unknown intent is kept. ";
      } catch (error) {try {await reload();} catch {clear(); noticeRecoveryNeedsRead = true;} throw error;}
      finally {clearNoticeFile(); noticeRecoveryRunning = false; update();}
    });
  };
  noticeSeal.onclick = () => {
    if (noticeSeal.disabled || host.busy()) return;
    clearNoticeFile(); noticeRecoveryRunning = true;
    action(noticeSeal, "Preparing an independent funding notification for PRIVATE sealing approval...", async (wallet, signal, check) => {
      const watch = selected!, local = noticeEvidence!, original = JSON.parse(canonicalJson(context!)), peer = original[watch.ownership.party === "maker" ? "take" : "order"].payload.contact;
      const reload = async () => {check(); await load(wallet, check);};
      try {
        const approvePrivate: SignetFundingNoticePrivateApproval = async (q, stop) => {
          check();
          if (q.operation !== "SEAL_SIGNET_RECOVERED_FUNDING_NOTICE_PRIVATE" || q.wallet_id !== wallet.id || q.trade_id !== watch.ownership.trade_id || q.inner_event_json !== local.inner_event_json || q.recovery_operation_nonce !== local.signature_recovery.operation_nonce ||
            q.operation_nonce === noticeIntent!.outer_nonce || q.recipient_mailbox !== peer.recipient_mailbox || q.recipient_key_id !== peer.recipient_key_id || Object.keys(fundingNoticeIntentFlags).some(k => q[k as keyof typeof fundingNoticeIntentFlags] !== false)) throw Error("invalid independent notice PRIVATE approval");
          const inner = JSON.parse(local.inner_event_json);
          const yes = await fundingConsent("Encapsulating original funds notification PRIVATE", "Create and encrypt independent PRIVATE for verified originalinner only, without sending, not renewing or operating funds. Previous signature and dissemination still pending; Failure may leave an unknown intent to prohibit automatic re-encapsulation. Sending must be subject to a separate authorization, and the original funds are maintained in relation to the obligation to protect. ", [
            ["Personal wallet/original exchange", wallet.id + " / " + q.trade_id], ["Original agreement", watch.ownership.agreement_id], ["Original noticeevent ID", local.inner_event_id],
            ["Original adoption/UTC", q.recovery_operation_nonce + " / " + local.signature_recovery.completed_at_utc], ["Original message created/due (UTC seconds)", inner.created_at + " / " + inner.expires_at],
            ["Counterpartmailbox/ keyID", q.recipient_mailbox + " / " + q.recipient_key_id], ["Summary of current source/new envelopence", q.source_digest + " / " + q.operation_nonce], ["This envelope is closed (UTC seconds)", q.approval_deadline_utc],
          ], q.approval_deadline_utc, stop); check(); return yes;
        };
        const result = await wallet.prepareRecoveredSwapFundingNoticePrivate(watch.ownership.trade_id, approvePrivate, signal);
        await reload(); status.textContent = result ? "Independent funds notification PRIVATE is encrypted and not sent; Sending must be approved by a different authority, with the original deadline maintained. " : "Sealing declined; the original signature evidence is kept. ";
      } catch (error) {try {await reload();} catch {clear(); noticeRecoveryNeedsRead = true;} throw error;}
      finally {noticeRecoveryRunning = false; update();}
    });
  };
  noticeRecoverStop.onclick = () => {interrupt(); clearNoticeFile(); noticeRecoveryNeedsRead = true; status.textContent = "Unrecovered notification/encapture waiting, please reread the durable record; Unknown does not automatically retry. "; update();};
  noticeSend.onclick = () => action(noticeSend, "Preparing to send approval for independent funds...", async (wallet, signal, check) => {
    const watch = selected!, message = localNotice!, url = checkedPrivateRelayEndpoint(relay.value), event = JSON.parse(message.inner_event_json);
    const end = String(Math.min(Math.floor(Date.now() / 1000) + 30, Number(event.expires_at)));
    const allowed = await fundingConsent("Send Signet Funding Notifications", "Send the original encrypted notice to the selected relay. The relay can see delivery metadata. Its ACK confirms relay receipt only. Failed or unknown deliveries require separate action.", [
      ["Original Exchange", watch.ownership.trade_id], ["Original notice", message.inner_event_id], ["Original contribution txid", signed!.template.txid], ["Receive Relay", url],
    ], end, signal); check(); if (!allowed) { status.textContent = "Declined sending; the original funding notice is kept. "; return; }
    const result = await host.withReaders(signal, (readers, stop) =>
      wallet.publishSwapFundingNotice(watch.ownership.trade_id, readers, url, {signal: stop, timeout_ms: 60_000}));
    check(); await load(wallet, check); status.textContent = "Funding notice relay result: " + result.status + "; not a trade or confirmation. ";
  });
  noticeReceive.onclick = () => action(noticeReceive, "Authenticating the counterparty’s funding notice…", async (wallet, signal, check) => {
    const inbox = await wallet.receiveSwapPeerFundingNotice(selected!.ownership.trade_id, checkedPrivateRelayEndpoint(relay.value), {signal, timeout_ms: 10_000}); check();
    await load(wallet, check);
    status.textContent = peerNotice ? (inbox.changed ? "Verified and saved the counterparty’s funding notice. " : "The counterparty’s original funding notice is already saved. ") +
      "Check on-chain confirmations on the Progress page." : "No funding notice has arrived from the counterparty.";
  });
  trades.onchange = () => { interrupt(); clear(true); update(); };
  for (const event of ["input", "change"]) panel.addEventListener(event, e => {
    if (e.target === trades) return;
    if (e.target instanceof HTMLInputElement && lastInputValues.has(e.target)) {
      if (lastInputValues.get(e.target) === e.target.value) return;
      lastInputValues.set(e.target, e.target.value);
    }
    if (e.target === noticeSignatureFile) {
      const file = noticeSignatureFile.files?.[0]; if (file === lastNoticeFile) {update(); return;}
      lastNoticeFile = file; clearSignatureFile();
      if (noticeRecoveryRunning) {interrupt(); clearNoticeFile(); noticeRecoveryNeedsRead = true;} else interrupt();
      status.textContent = "The original notice signature document has been modified and requires independent approval. "; update(); return;
    }
    if (e.target === signatureFile) {
      const file = signatureFile.files?.[0]; if (file === lastSignatureFile) {update(); return;}
      lastSignatureFile = file; clearNoticeFile(); if (noticeRecoveryRunning) noticeRecoveryNeedsRead = true;
      if (recoveryRunning) {interrupt(); clearSignatureFile(); recoveryNeedsRead = true;} else interrupt();
      status.textContent = "The original funding signature document has been modified and requires independent approval. "; update(); return;
    }
    clearSignatureFile(); clearNoticeFile(); if (noticeRecoveryRunning) noticeRecoveryNeedsRead = true;
    if (e.target === locatorFile) restoredInputs = null;
    interrupt(); if (e.target !== preflightId) preflightId.value = "";
    status.textContent = "Conditional change, re-route after checking the original record. "; update();
  });
  for (const event of ["input", "submit"]) document.getElementById("signet-observation-settings")!.addEventListener(event, () => {
    interrupt(); clearSignatureFile(); clearNoticeFile(); if (noticeRecoveryRunning) noticeRecoveryNeedsRead = true; preflightId.value = ""; status.textContent = "Chain source modified, pending operation cancelled; Maintenance of original funds records. "; update();
  });
  window.addEventListener("pagehide", () => {interrupt(); clearSignatureFile(); clearNoticeFile(); noticeRecoveryNeedsRead = true; recoveryNeedsRead = true;});
  update(); return {update, selectDemoTrade(id: string, values: Record<string, string>) {
    action(read, "Funding to read this presentation...", async (wallet, _signal, check) => {
      const rows = await wallet.listSwapWatches(); check();
      const match = rows.find(row => row.ownership.trade_id === id);
      if (!match) throw Error("missing demo funding watch");
      demoTrade = id;
      if (trades.value !== id) clear(true);
      watches = rows;
      trades.replaceChildren(new Option(match.ownership.role + " · " + id, id));
      const fields: Record<string, HTMLInputElement> = {...inputs, endpoint, blocks, lifetime, relay, peerHeight};
      for (const [key, value] of Object.entries(values)) {
        const field = fields[key];
        if (field && (!field.value || key === "peerHeight" || key === "endpoint")) setTextValue(field, value);
      }
      endpoint.readOnly = true;
      await load(wallet, check);
      status.textContent = "Read the financial records of this exchange. ";
    });
  }};
}

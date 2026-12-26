import {signetChainNames as chainNames} from "./chain-display.js";
import {mountSignetReceiptUI} from "./signet-receipt-ui.js";
import {mountSignetMarketUI} from "./signet-market-ui.js";
import {mountSignetReadyUI} from "./signet-ready-ui.js";
import {mountSignetFundingUI} from "./signet-funding-ui.js";
import {mountSignetCancelUI} from "./signet-cancel-ui.js";
import {mountSignetTerminalUI} from "./signet-terminal-ui.js";
import {parseSignetDemo, signetDemoOffer as demoOffer} from "./signet-demo-state.js";
import {arrangeDemoPanel, mountSignetDemo} from "./signet-demo-ui.js";
import {publicNetwork} from "./public-network.js";
import {PUBLIC_SIGNET_ELECTRUM, readElectrumWalletOutputs} from "./signet-electrum.js";
import {
  BrowserSignetWallet, redeemPreflightDeadline, maxSignetRecoveryFileBytes, type SignetRefundApproval, type RefundPreflightApproval, type RefundBroadcastApproval,
  type SignetRefundSubmission, type SignetWalletRefundCandidate, type SignetRefundReconciliation,
  type SignetWalletRefundReplacement, type SignetRefundReplacementApproval, type RefundReplacementPreflightApproval, type RefundReplacementBroadcastApproval,
  type SignetRefundManualRecoveryApproval,
  type SignetRedeemApproval, type SignetRevealApproval, type SignetFirstRedeemPreflightApproval, type SignetFirstRedeemBroadcastApproval,
  type SignetWalletRedeemSignature, type SignetWalletRevealBoundary, type SignetWalletFirstRedeem,
  type SignetFirstRedeemPreflight, type SignetFirstRedeemBroadcast, type SignetFirstRedeemReconciliation,
  type SignetParticipantRedeemApproval, type SignetWalletParticipantRedeem, type SignetParticipantRedeemPreflight,
  type SignetParticipantRedeemBroadcast, type SignetParticipantRedeemReconciliation,
} from "./signet-wallet-vault.js";
import {observeSignetWallet, type SignetWalletVerifier} from "./signet-wallet.js";
import {staleTipHint, type SignetReaderSession} from "./signet-observation-ui.js";
import {fundingConsent} from "./wallet-funding-transport-dialog.js";

const chains = ["bitcoin", "purity"] as const;
const hexKey = /^[0-9a-f]{64}$/;
const heightText = /^[1-9][0-9]{0,9}$/;
const maxBackupBytes = 2048;
const refundAmount = /^[1-9][0-9]{0,15}$/;

type RefundApproval = Parameters<SignetRefundApproval | RefundPreflightApproval | RefundBroadcastApproval>[0];
function approveSignetRefund(request: RefundApproval, signal: AbortSignal): Promise<boolean> {
  if (request.funds_authorized !== false || request.broadcast_authorized !== false)
    throw Error("invalid Signet refund approval");
  const signing = request.operation === "SIGN_SIGNET_REFUND";
  const preflight = request.operation === "PREFLIGHT_SIGNET_REFUND";
  const title = signing ? "Sign Signet Refund" : preflight ? "Disclosure of Signet refunds for pre-screening" : "Broadcast Signet Refund";
  const note = signing ? "Only local signatures and encrypted temporary. " :
    preflight ? "The chain service receives the signed transaction and can broadcast immediately. Preflight and broadcast are approved separately. " :
      "Submission of original refunds to reconciled endpoint. Node reception only for reply. Check first when the results are unknown. ";
  const rows: [string, string][] = [
    ["Chain", chainNames[request.chain]], ["Original Exchange", request.trade_id], ["Original contribution txid", request.funding_txid],
    ["Refund target script", request.refund_script], ["Net refund (minimum unit)", request.net_amount_sat],
    ["Cost (minimal unit)", request.fee_sat], ["Chain MTP / Refund Timelock", request.mtp + " / " + request.refund_locktime],
    ["Verified chain tipping", request.tip_hash],
  ];
  if (!signing) {
    rows.push(["Chain service", request.endpoint], ["Refund txid", request.txid], ["Refund wtxid", request.wtxid]);
    if (request.recovery_only) rows.push(["Wallet Mode", "Restored copy · submits the original signed refund"]);
    if (request.retry_of) rows.push(["Pre-refund broadcasts", request.retry_of]);
  }
  rows.push(["Approval expires (UTC seconds)", request.approval_deadline_utc]);
  return fundingConsent(title, note, rows, request.approval_deadline_utc, signal);
}

type ReplacementApproval = Parameters<SignetRefundReplacementApproval | RefundReplacementPreflightApproval | RefundReplacementBroadcastApproval>[0];
function approveSignetRefundReplacement(request: ReplacementApproval, signal: AbortSignal): Promise<boolean> {
  if (request.funds_authorized !== false || request.broadcast_authorized !== false || request.secret_exposure_authorized !== false)
    throw Error("invalid Signet refund replacement approval");
  const signing = request.operation === "SIGN_SIGNET_REFUND_REPLACEMENT";
  const extra = signing ? request : request.replacement;
  if (signing && !extra.package_hint) throw Error("missing replacement signing package");
  const title = signing ? "Sign Signet Refund Replacement" : request.operation === "PREFLIGHT_SIGNET_REFUND_REPLACEMENT"
    ? "Disclosure of Signet refund replacement for pre-checking" : "Broadcast Signet Refund Replacement";
  const note = signing ? "Save this replacement only locally and encrypt. " : request.operation === "PREFLIGHT_SIGNET_REFUND_REPLACEMENT"
    ? "The chain service receives the signed replacement and can broadcast immediately. Preflight and broadcast are approved separately. " : "Submit the exact signed replacement below. Node reception does not equal confirmation. Check if the result is unknown. ";
  const rows: [string, string][] = [
    ["Chain", chainNames[request.chain]], ["Original Exchange", request.trade_id], ["Original contribution txid", request.funding_txid],
    ["Refund target script", request.refund_script], ["Net refund (minimum unit)", request.net_amount_sat], ["New costs (minimum unit)", request.fee_sat],
    ["Forward txid", extra.predecessor.txid], ["Forward wtxid", extra.predecessor.wtxid], ["Forward costs", extra.predecessor.fee_sat],
    ["Fee cap", extra.local_fee_cap], ["Minimum net refund", extra.local_min_net_amount], ["Minimum cost increment", extra.min_fee_increment_sat],
    ["Verified chain tipping", request.tip_hash], ["Chain MTP / Refund Timelock", request.mtp + " / " + request.refund_locktime],
  ];
  if (extra.package_hint) rows.push(["Chain service", extra.package_hint.endpoint], ["Actual cost of the current package", extra.package_hint.package_fee_sat],
    ["Node priority costs", extra.package_hint.modified_package_fee_sat], ["Lower cost of package", extra.package_hint.replacement_fee_floor_sat]);
  else rows.push(["Current continuation", "All certified sources report funds available, no conflict packages" ]);
  if (!signing) {
    rows.push(["Receiving chain services", request.endpoint], ["Replace txid", request.txid], ["Replace wtxid", request.wtxid]);
    if (request.recovery_only) rows.push(["Wallet Mode", "Restored copy · protective submission of the original signed replacement"]);
    if (request.retry_of) rows.push(["Pre-broadcasting attempt", request.retry_of]);
    if (request.operation === "BROADCAST_SIGNET_REFUND_REPLACEMENT") rows.push(["This pre-screening attempt", request.preflight_attempt_id]);
  }
  if (!signing && request.manual_recovery) {
    const decision = request.manual_recovery;
    rows.push(["This manual risk determination", decision.context], ["This is an attempt.", decision.review.attempt_id],
      ["Manual risk policy", `Confirm ${decision.review.policy.min_confirmations} • Minimum cumulative chain work ${decision.review.policy.min_chainwork_delta} • Limitation period ${decision.review.policy.max_observation_age_seconds} sec`]);
  }
  rows.push(["Approval expires (UTC seconds)", request.approval_deadline_utc]);
  return fundingConsent(title, note, rows, request.approval_deadline_utc, signal);
}

const approveSignetRefundManualRecovery: SignetRefundManualRecoveryApproval = (request, signal) => {
  const r = request.review;
  if (request.operation !== "APPROVE_SIGNET_REFUND_REPLACEMENT_RECOVERY" || r.funds_authorized !== false ||
      r.broadcast_authorized !== false || r.secret_exposure_authorized !== false) throw Error("invalid Signet manual recovery approval");
  const rows: [string, string][] = [
    ["Wallet Mode", r.recovery_only ? "Restored copy" : "Active Wallet"], ["Wallet", r.wallet_id], ["Chain", chainNames[r.chain]],
    ["Original Exchange", r.trade_id], ["Current Operation", r.action === "preflight" ? "Independent pre-screen disclosure" : "Independent broadcasting"],
    ["This is an attempt.", r.attempt_id], ["Pre-broadcasting attempt", r.retry_of], ["Replace txid", r.candidate.txid], ["Replace wtxid", r.candidate.wtxid],
    ["Original contribution txid", r.candidate.funding_txid], ["Refund target script", r.candidate.refund_script],
    ["Net refund (minimum unit)", r.candidate.net_amount_sat], ["Cost (minimal unit)", r.candidate.fee_sat],
    ["Verified chain tipping", r.tip_hash], ["Chain Point height", r.tip_height], ["Original-funded block", r.creation_block_hash], ["Original funded height", r.creation_height],
    ["Current funding confirmed", r.confirmations], ["Current cumulative chain work (decimal)", BigInt("0x" + r.chainwork_delta).toString()],
    ["Minimum funding recognition", r.policy.min_confirmations], ["Minimum cumulative chain work (decimal)", r.policy.min_chainwork_delta],
    ["Maximum time limit for observation (sec)", r.policy.max_observation_age_seconds], ["Chain-point observation (UTC seconds)", r.tip_observed_at_utc],
    ["This review (UTC seconds)", r.reviewed_at_utc], ["Chain MTP / Refund Timelock", r.mtp + " / " + r.candidate.refund_locktime],
  ];
  if (r.preflight_attempt_id) rows.push(["This pre-screening attempt", r.preflight_attempt_id]);
  for (const [label, view] of [["Original record", r.original], ["Reinstatement of review", r.recovered]] as const) {
    if (!view) continue;
    const confirmed = view.first_confirmation?.spend, mismatch = view.mempool?.first_mismatch;
    if (confirmed) rows.push([label + "First confirmation", `${confirmed.txid} / ${confirmed.wtxid} • Blocks ${confirmed.block_hash} / ${confirmed.height}`]);
    if (view.first_confirmation_reorg) rows.push([label + "First reorganization", `${view.first_confirmation_reorg.tip_hash} / ${view.first_confirmation_reorg.tip_height} · UTC ${view.first_confirmation_reorg.observed_at_utc}`]);
    if (mismatch) rows.push([label + "The first time I saw it was not consistent.", `${mismatch.txid} • Expected ${mismatch.expected_wtxid} • Nodal reports ${mismatch.wtxid} · ${mismatch.endpoint} · UTC ${mismatch.observed_at_utc}`]);
    if (view.mempool) rows.push([label + "Recent Node Watch", `${view.mempool.latest.endpoint} · ${view.mempool.latest.status === "not_reported" ? "No candidate reported" : view.mempool.latest.status} · UTC ${view.mempool.latest.observed_at_utc}`]);
  }
  rows.push(["Summary of risks", request.context], ["Approval expires (UTC seconds)", r.approval_deadline_utc]);
  return fundingConsent("Manual review Signet refund replacement continuation", "This decision not to clear the original suspension only recognizes this protective follow-on risk below, which does not represent the end of the chain. After that, an accurate pre-screening or broadcast must be independently approved. ", rows, r.approval_deadline_utc, signal);
};

type RedeemApproval = Parameters<SignetRedeemApproval | SignetRevealApproval | SignetFirstRedeemPreflightApproval |
  SignetFirstRedeemBroadcastApproval | SignetParticipantRedeemApproval>[0];
function approveSignetRedeem(request: RedeemApproval, signal: AbortSignal): Promise<boolean> {
  const deadline = request.approval_deadline_utc;
  const rows: [string, string][] = [["Approval expires (UTC seconds)", deadline]];
  if (request.operation === "SIGN_SIGNET_REDEEM") {
    rows.push(["Original Exchange", request.trade_id], ["Chain", chainNames[request.chain]], ["Original contribution txid", request.funding_txid],
      ["Collection script", request.payout_script], ["Net (minimal unit)", request.net_amount_sat],
      ["Cost (minimal unit)", request.fee_sat], ["Verified chain tipping", request.tip_hash]);
    const title = request.leg === "first" ? "Sign Signet Follow-up Exchange" : "Sign Signet First Exchange";
    return fundingConsent(title, "Local signature & encryption suspense using unidentified transactions. ", rows, deadline, signal);
  }
  if (request.operation === "PREFLIGHT_SIGNET_PARTICIPANT_REDEEM" || request.operation === "BROADCAST_SIGNET_PARTICIPANT_REDEEM") {
    const {scope, review} = request;
    rows.push(["Chain", chainNames[scope.chain]], ["Receiving chain services", scope.endpoint], ["First leg original.", review.funding_txid],
      ["First leg confirmed.", review.confirmations], ["The first leg has confirmed the tip of the chain.", scope.tip_hash],
      ["Chain MTP / Refund Timelock", review.mtp + " / " + review.refund_locktime],
      ["Refund required (seconds)", review.required_headroom_seconds], ["The cost of the second leg.", review.observed_spend.txid],
      ["The second leg cost money.", review.observed_spend.height === null ? "Memory pool when assembled 0 confirmations" : "Blocks " + review.observed_spend.height], ["txid", scope.txid], ["Wtxid", scope.wtxid],
      ["Cost (minimal unit)", scope.fee_sat]);
    if (request.continuation_of) rows.push(["Continue original unknown broadcast", request.continuation_of]);
    if (request.operation === "PREFLIGHT_SIGNET_PARTICIPANT_REDEEM") {
      rows.push(["Cost target (number of blocks)", request.scope.blocks]);
      return fundingConsent("Disclosure of Signet’s subsequent conversion for pre-screening", "The chain service receives a transaction with the original and can be broadcast immediately. Broadcast is approved separately. ",
        rows, deadline, signal);
    }
    if (request.preflight_attempt_id !== null) rows.push(["Original pre-screening attempt", request.preflight_attempt_id]);
    return fundingConsent("Broadcast Signet Follow-up Exchange", "Submit an image of the transaction to a reconciled node. First leg confirmation has to be reconciled separately. ", rows, deadline, signal);
  }
  const {review} = request;
  rows.push(["Original Exchange", review.trade_id], ["txid", review.redeem_txid], ["Cost (minimal unit)", review.fee_sat],
    ["The first leg has confirmed the tip of the chain.", review.risk.first.tip_hash], ["The second leg has confirmed the tip of the chain.", review.risk.second.tip_hash]);
  if (review.risk.first.confirmations && review.risk.second.confirmations)
    rows.push(["First leg/second leg confirmed", review.risk.first.confirmations + " / " + review.risk.second.confirmations]);
  if (review.risk.expires_at_utc) rows.push(["This double-chain review is due (UTC seconds)", review.risk.expires_at_utc]);
  if (request.operation === "APPROVE_SIGNET_SECRET_EXPOSURE")
    return fundingConsent("Grant Signet Exposure Borders", "Locally preserves a potentially exposed record of the image. Disclosure to nodes still requires additional approval. ", rows, deadline, signal);
  const {scope} = request;
  rows.push(["Chain", chainNames[scope.chain]], ["Receiving chain services", scope.endpoint], ["Wtxid", scope.wtxid]);
  if (request.operation === "PREFLIGHT_SIGNET_FIRST_REDEEM") {
    rows.push(["Cost target (number of blocks)", request.scope.blocks]);
    return fundingConsent("Disclosure of Signet’s first exchange for pre-screening", "The chain service will receive the original and can broadcast the transaction immediately. Unable to undo after disclosure. ",
      rows, deadline, signal);
  }
  if (request.preflight_attempt_id !== null) rows.push(["Original pre-screening attempt", request.preflight_attempt_id]);
  return fundingConsent("Broadcast Signet First Exchange", "Submit an image of the transaction to a reconciled node. We still need to check the chain after receiving a node response. ",
    rows, deadline, signal);
}

export function mountSignetWalletUI(
  loadVerifier: () => Promise<SignetWalletVerifier>,
  withReaders: SignetReaderSession,
): void {
  const element = (name: string) => document.getElementById("signet-wallet-" + name)!;
  const field = (name: string) => element(name) as HTMLInputElement;
  const button = (name: string) => element(name) as HTMLButtonElement;
  const select = element("select") as HTMLSelectElement;
  const unlock = field("key"), backup = field("backup-key"), file = field("file"), retained = field("retained");
  const recoveryFile = field("recovery-file");
  const status = element("status"), scanStatus = element("scan-status");
  const starts = {bitcoin: field("bitcoin-start"), purity: field("purity-start")};
  const refundStatus = element("refund-status"), refundTrade = element("refund-trade") as HTMLSelectElement;
  const refundMode = element("refund-mode") as HTMLSelectElement;
  const manualChoice = field("refund-manual-choice");
  const manualInputs = {confirmations: field("refund-manual-confirmations"), work: field("refund-manual-work"), age: field("refund-manual-age")};
  const refundPreflight = element("refund-preflight-id") as HTMLSelectElement;
  const refundAttempt = element("refund-attempt") as HTMLSelectElement;
  const refundInputs = {
    height: field("refund-height"), fee: field("refund-fee"), cap: field("refund-cap"), minimum: field("refund-minimum"),
    endpoint: field("refund-endpoint"), blocks: field("refund-blocks"), increment: field("refund-increment"),
  };
  const redeemTrade = element("redeem-trade") as HTMLSelectElement;
  const redeemStatus = element("redeem-status"), redeemPolicy = element("redeem-policy") as HTMLTextAreaElement;
  const redeemPreflight = element("redeem-preflight-id") as HTMLSelectElement;
  const redeemAttempt = element("redeem-attempt") as HTMLSelectElement;
  const redeemInputs = {fee: field("redeem-fee"), cap: field("redeem-cap"), minimum: field("redeem-minimum"),
    endpoint: field("redeem-endpoint"), blocks: field("redeem-blocks"), policy: redeemPolicy};
  let redeemTrades: {id: string; chain: keyof typeof chainNames; role: "Initiator" | "Participant"}[] = [];
  let redeemSigned: SignetWalletRedeemSignature | null = null, redeemBoundary: SignetWalletRevealBoundary | null = null;
  let redeemCandidate: SignetWalletFirstRedeem | SignetWalletParticipantRedeem | null = null;
  let redeemBroadcast: SignetFirstRedeemBroadcast | SignetParticipantRedeemBroadcast | null = null;
  let redeemRows: readonly (SignetFirstRedeemPreflight | SignetParticipantRedeemPreflight)[] = [];
  let redeemBroadcastHistory: readonly (SignetFirstRedeemBroadcast | SignetParticipantRedeemBroadcast)[] = [];
  let redeemObservation: SignetFirstRedeemReconciliation | SignetParticipantRedeemReconciliation | null = null;

  function redeemContinuation(): string | undefined {
    const prior = redeemBroadcast, observation = redeemObservation;
    if (!prior || !("kind" in prior) || prior.status !== "unknown" || prior.continuation_of ||
        prior.attempt_id !== redeemAttempt.value || prior.scope.endpoint !== redeemInputs.endpoint.value ||
        !observation || observation.first_confirmation || observation.latest.state !== "no_confirmed_spend" ||
        observation.mempool?.status !== "not_reported" || observation.mempool.attempt_id !== prior.attempt_id ||
        observation.mempool.observed_at_utc !== observation.latest.observed_at_utc ||
        Math.floor(Date.now() / 1000) - Number(observation.latest.observed_at_utc) > 60) return undefined;
    return prior.attempt_id;
  }
  let refundTrades: {id: string; chain: keyof typeof chainNames}[] = [];
  let refundRows: readonly SignetRefundSubmission[] = [];
  let refundCandidate: SignetWalletRefundCandidate | SignetWalletRefundReplacement | null = null;
  let refundObservation: SignetRefundReconciliation | null = null;
  let refundImportedObservation: SignetRefundReconciliation | null = null;
  let wallet: BrowserSignetWallet | undefined;
  let active: {controller: AbortController; kind?: "scan" | "refund" | "redeem" | "market" | "funding" | "terminal" | "cancel" | "receipt" | "demo"} | undefined;
  const demo = parseSignetDemo(new URL(location.href)) ?? undefined;
  let demoUI: ReturnType<typeof mountSignetDemo> | undefined;
  let demoRedeemTrade: string | undefined;
  let listVersion = 0;
  let focusUnlockAfterAction = false;

  function clearManualRefund(): void {
    manualChoice.checked = false;
    for (const input of Object.values(manualInputs)) input.value = "";
  }

  function updateRedeemAssemble(): void {
    const trade = redeemTrades.find(({id}) => id === redeemTrade.value);
    const canAssemble = trade?.role === "Participant"
      ? redeemSigned?.fee_sat === redeemInputs.fee.value && (!demo || demoRedeemTrade === trade.id)
      : !!redeemBoundary;
    button("redeem-assemble").disabled = !!active || !wallet || wallet.recoveryOnly || !trade || !canAssemble || !!redeemCandidate;
  }

  function buttons(): void {
    const busy = !!active, locked = !wallet, canUnlock = hexKey.test(unlock.value);
    const recoveryOnly = wallet?.recoveryOnly === true;
    market.update();
    readyUI.update();
    fundingUI.update();
    terminalUI.update();
    cancelUI.update();
    receiptUI.update();
    demoUI?.update();
    button("create").disabled = busy || !locked || !canUnlock || !retained.checked;
    button("open").disabled = busy || !locked || !canUnlock || !select.value;
    button("lock").disabled = locked && !busy;
    button("generate-key").disabled = busy || !locked;
    button("generate-backup").disabled = busy;
    button("export").disabled = busy || locked || recoveryOnly || !hexKey.test(backup.value) || !retained.checked;
    button("export-recovery").disabled = busy || locked || !hexKey.test(backup.value) || !retained.checked;
    button("restore").disabled = busy || !locked || !canUnlock || !hexKey.test(backup.value) ||
      !retained.checked || !file.files?.length;
    const recoverySize = recoveryFile.files?.[0]?.size ?? 0;
    button("restore-recovery").disabled = busy || !locked || !canUnlock || !hexKey.test(backup.value) ||
      !retained.checked || recoverySize === 0 || recoverySize > maxSignetRecoveryFileBytes;
    button("scan").disabled = busy || locked || !demo && chains.some(chain => !heightText.test(starts[chain].value));
    button("stop").disabled = active?.kind !== "scan" || active.controller.signal.aborted;
    unlock.disabled = busy || !locked;
    backup.disabled = busy;
    file.disabled = busy || !locked;
    recoveryFile.disabled = busy || !locked;
    retained.disabled = busy;
    select.disabled = busy || !locked;
    for (const chain of chains) starts[chain].disabled = busy;
    const ready = !busy && !locked && !!refundTrade.value;
    const replacement = refundMode.value === "replacement";
    const {height, fee, cap, minimum, endpoint, blocks, increment} = refundInputs;
    const electrumRefund = !replacement && (!!demo || Object.values(PUBLIC_SIGNET_ELECTRUM).some(source => source === endpoint.value));
    const location = ready && heightText.test(height.value);
    const candidate = refundCandidate?.format === "purity-signet-wallet-refund-replacement-v1" ? refundCandidate : null;
    const paused = !!(refundObservation?.first_confirmation || refundImportedObservation?.first_confirmation ||
      refundObservation?.mempool?.first_mismatch || refundImportedObservation?.mempool?.first_mismatch);
    const unresolved = refundRows.filter(row => row.kind === "broadcast" && row.fee_sat === candidate?.fee_sat &&
      !(row.outcome?.state === "rejected" && row.outcome.reason === "policy"));
    const superseded = new Set(unresolved.map(row => row.retry_of));
    const leaves = unresolved.filter(row => !superseded.has(row.attempt_id));
    const latestLeaf = leaves.length === 1 ? leaves[0] : undefined;
    const matches = !!candidate && fee.value === candidate.fee_sat && endpoint.value === candidate.package_hint.endpoint &&
      cap.value === candidate.local_fee_cap && minimum.value === candidate.local_min_net_amount && increment.value === candidate.min_fee_increment_sat;
    const ownReview = !recoveryOnly || (refundObservation !== refundImportedObservation && !!refundObservation &&
      refundObservation.latest.state === "unknown");
    const hasDisclosures = refundRows.some(row => row.fee_sat === candidate?.fee_sat);
    const canDispatch = replacement ? !paused && !unresolved.length && ownReview && matches &&
      (!recoveryOnly || !hasDisclosures || refundObservation?.mempool?.latest.status === "not_reported") :
      !recoveryOnly || (!refundObservation?.first_confirmation && refundRows.every(row => row.kind === "preflight" &&
        (electrumRefund || row.endpoint === endpoint.value) && row.txid === refundCandidate?.txid && row.wtxid === refundCandidate?.wtxid));
    const target = /^[1-9][0-9]{0,3}$/.test(blocks.value) && Number(blocks.value) <= 1008;
    const preflight = refundRows.find(row => row.kind === "preflight" && row.attempt_id === refundPreflight.value);
    const pool = refundObservation?.mempool;
    const retryReady = ready && !!refundAttempt.value && refundObservation?.latest.state === "unknown" &&
      !refundObservation.first_confirmation && !pool?.first_mismatch && pool?.latest.status === "not_reported" &&
      pool.latest.attempt_id === refundAttempt.value &&
      (replacement ? !paused && ownReview && matches && latestLeaf?.attempt_id === refundAttempt.value :
        !recoveryOnly || (refundObservation !== refundImportedObservation &&
          !refundImportedObservation?.first_confirmation && !refundImportedObservation?.mempool?.first_mismatch &&
          !refundRows.some(row => row.kind === "broadcast" && row.retry_of === refundAttempt.value &&
            !(row.outcome?.state === "rejected" && row.outcome.reason === "policy"))));
    button("refund-list").disabled = busy || locked;
    refundTrade.disabled = busy || locked || refundTrades.length === 0;
    refundMode.disabled = !ready;
    element("refund-increment-group").hidden = !replacement;
    element("refund-lineage").hidden = !replacement;
    element("refund-attempt-label").textContent = replacement ? "Refund replacement attempt pending reconciliation" : "Refund broadcast attempt pending reconciliation";
    const noun = replacement ? "Signet Refund Replacement" : "Signet Refund";
    for (const [action, label] of [["read", "Read"], ["sign", "Sign"], ["preflight", "Preflight"], ["broadcast", "Broadcast"]])
      button("refund-" + action).textContent = label + " " + noun + (action === "read" ? " Record" : "");
    button("refund-reconcile").textContent = "Reconcile " + noun + (recoveryOnly ? " (restored copy)" : "");
    button("refund-retry-preflight").textContent = "Preflight " + noun + " Retry";
    button("refund-retry-broadcast").textContent = "Broadcast " + noun + " Retry";
    for (const input of Object.values(refundInputs)) input.disabled = !ready;
    refundPreflight.disabled = !ready || refundPreflight.options.length < 2;
    for (const field of [endpoint, blocks, refundPreflight]) {
      field.hidden = electrumRefund;
      for (const label of Array.from(field.labels ?? [])) label.hidden = electrumRefund;
    }
    refundAttempt.disabled = !ready || refundAttempt.options.length < 2;
    button("refund-read").disabled = !ready;
    button("refund-sign").disabled = !location || recoveryOnly || ![fee, cap, minimum].every(input => refundAmount.test(input.value)) ||
      (replacement && (paused || !refundAmount.test(increment.value) || !endpoint.value || !endpoint.validity.valid));
    button("refund-preflight").hidden = electrumRefund;
    button("refund-preflight").disabled = electrumRefund || !location || !canDispatch || refundCandidate?.fee_sat !== fee.value ||
      !endpoint.value || !endpoint.validity.valid || !target;
    button("refund-broadcast").disabled = !location || !canDispatch || (electrumRefund
      ? !endpoint.value || refundCandidate?.fee_sat !== fee.value || refundRows.some(row => row.kind === "broadcast" &&
        !(row.outcome?.state === "rejected" && row.outcome.reason === "policy"))
      : !preflight || !!preflight.retry_of || preflight.fee_sat !== fee.value || preflight.endpoint !== endpoint.value);
    button("refund-reconcile").disabled = !ready;
    button("refund-retry-preflight").hidden = electrumRefund;
    button("refund-retry-preflight").disabled = electrumRefund || !retryReady || !target;
    button("refund-retry-broadcast").hidden = electrumRefund;
    button("refund-retry-broadcast").disabled = electrumRefund || !retryReady || !preflight?.retry_of || preflight.retry_of !== refundAttempt.value;
    element("refund-manual-group").hidden = !replacement;
    manualChoice.disabled = !ready || !replacement || !paused;
    for (const input of Object.values(manualInputs)) input.disabled = !ready || !replacement || !paused || !manualChoice.checked;
    const policyValid = /^[1-9][0-9]{0,9}$/.test(manualInputs.confirmations.value) && BigInt(manualInputs.confirmations.value) <= 0xffffffffn &&
      /^(?:0|[1-9][0-9]{0,77})$/.test(manualInputs.work.value) && BigInt(manualInputs.work.value) <= (1n << 256n) - 1n &&
      /^[1-9][0-9]?$/.test(manualInputs.age.value) && Number(manualInputs.age.value) <= 30;
    const manualReady = ready && replacement && paused && manualChoice.checked && policyValid && ownReview && matches &&
      refundObservation?.latest.state === "unknown" && pool?.latest.status === "not_reported" &&
      pool.latest.attempt_id === refundAttempt.value && latestLeaf?.attempt_id === refundAttempt.value &&
      [refundObservation, refundImportedObservation].every(view => !view?.first_confirmation || !!view.first_confirmation_reorg);
    const approvedPolicy = preflight?.manual_recovery?.review.policy;
    button("refund-manual-preflight").disabled = !manualReady || !target;
    button("refund-manual-broadcast").disabled = !manualReady || !preflight?.manual_recovery ||
      preflight.retry_of !== refundAttempt.value || preflight.endpoint !== endpoint.value || preflight.fee_sat !== fee.value ||
      approvedPolicy?.min_confirmations !== manualInputs.confirmations.value || approvedPolicy?.min_chainwork_delta !== manualInputs.work.value ||
      approvedPolicy?.max_observation_age_seconds !== manualInputs.age.value;
    const trade = redeemTrades.find(({id}) => id === redeemTrade.value);
    const participant = trade?.role === "Participant";
    const electrumRedeem = !!demo || Object.values(PUBLIC_SIGNET_ELECTRUM).some(source => source === redeemInputs.endpoint.value);
    const redeemReady = !busy && !locked && !!trade;
    const writable = redeemReady && !recoveryOnly;
    const redeemFee = redeemInputs.fee.value;
    const canSign = [redeemInputs.fee, redeemInputs.cap, redeemInputs.minimum].every(input => refundAmount.test(input.value)) &&
      BigInt(redeemFee) <= BigInt(redeemInputs.cap.value);
    const selected = redeemRows.find(row => row.attempt_id === redeemPreflight.value);
    const continuation = participant ? redeemContinuation() : undefined;
    const dispatchReady = !redeemBroadcast || !electrumRedeem && !!continuation;
    const selectedContinuation = selected && "kind" in selected ? selected.continuation_of : undefined;
    const preflightDeadline = selected ? Number(redeemPreflightDeadline(selected)) : 0;
    button("redeem-list").disabled = busy || locked;
    redeemTrade.disabled = busy || locked || redeemTrades.length === 0;
    for (const input of Object.values(redeemInputs)) input.disabled = !writable;
    element("redeem-policy-controls").hidden = participant || recoveryOnly;
    redeemPolicy.disabled = participant || !writable;
    button("redeem-reveal").hidden = participant || recoveryOnly;
    element("redeem-role-note").textContent = !trade ? "" : recoveryOnly
      ? trade.role + " • Recoverable copy only, independently checked for conversion. "
      : participant
      ? demo ? "Verify the preimage window A revealed on Bitcoin Core to assemble the BTC1 redemption. The Bitcoin Core redemption can have zero confirmations."
        : "Participant. Observe the confirmed cost of the second leg and assemble the first leg for exchange. "
      : "Initiator. Independently authorized to expose the border and assemble the second leg for exchange. ";
    const operationName = participant ? "Signet Follow-up Exchange" : "Signet First Exchange";
    for (const [action, label] of [["sign", "Sign"], ["preflight", "Preflight"], ["broadcast", "Broadcast"], ["reconcile", "Reconcile"]])
      button("redeem-" + action).textContent = label + " " + operationName;
    if (continuation && !electrumRedeem) {
      button("redeem-preflight").textContent = "Continue preflight Signet Follow-up Exchange";
      button("redeem-broadcast").textContent = "Continue broadcast Signet Follow-up Exchange";
    }
    if (recoveryOnly) button("redeem-reconcile").textContent = "Reconcile " + operationName + " (restored copy)";
    button("redeem-assemble").textContent = participant ? "Verify the second leg and assemble the redemption" : "Authorized conversion of assembly";
    redeemPreflight.disabled = !writable || redeemPreflight.options.length < 2;
    for (const field of [redeemInputs.endpoint, redeemInputs.blocks, redeemPreflight]) {
      field.hidden = electrumRedeem;
      for (const label of Array.from(field.labels ?? [])) label.hidden = electrumRedeem;
    }
    redeemAttempt.disabled = !redeemReady || redeemAttempt.options.length < 2;
    button("redeem-read").disabled = !redeemReady;
    button("redeem-sign").disabled = !writable || !canSign || !!redeemBoundary || !!redeemCandidate;
    button("redeem-reveal").disabled = participant || !writable || !!redeemBoundary || redeemSigned?.fee_sat !== redeemFee || !redeemPolicy.value.trim();
    updateRedeemAssemble();
    button("redeem-preflight").hidden = electrumRedeem;
    button("redeem-preflight").disabled = electrumRedeem || !writable || !redeemCandidate || !dispatchReady || !redeemInputs.endpoint.value ||
      !redeemInputs.endpoint.validity.valid || !/^[1-9][0-9]{0,3}$/.test(redeemInputs.blocks.value) || Number(redeemInputs.blocks.value) > 1008;
    button("redeem-broadcast").disabled = !writable || !redeemCandidate || !dispatchReady || !redeemInputs.endpoint.value || !electrumRedeem &&
      (selected?.status !== "allowed" || selectedContinuation !== continuation || selected.scope.endpoint !== redeemInputs.endpoint.value ||
        preflightDeadline <= Math.floor(Date.now() / 1000));
    button("redeem-reconcile").disabled = !redeemReady || !redeemCandidate;
  }

  function clearScan(message = ""): void {
    for (const chain of chains) {
      element(chain + "-scan").textContent = "";
      element(chain + "-outputs").replaceChildren();
    }
    scanStatus.textContent = message;
  }

  async function list(preferred?: string): Promise<void> {
    const version = ++listVersion;
    try {
      const ids = await BrowserSignetWallet.list();
      if (version !== listVersion) return;
      const selected = preferred ?? select.value;
      select.replaceChildren(new Option("Select Local Signet Wallet", ""),
        ...ids.map(id => new Option("Wallet " + id.slice(0, 12), id)));
      if (ids.includes(selected)) select.value = selected;
      else if (ids.length === 1) select.value = ids[0];
    } catch {
      if (version === listVersion && !wallet && !active) status.textContent = "Unable to read the local Signet wallet list. ";
    }
    buttons();
  }

  async function run(
    output: HTMLElement, pending: string, failure: string, task: (signal: AbortSignal) => Promise<void>,
    kind?: "scan" | "refund" | "redeem" | "market" | "funding" | "terminal" | "cancel" | "receipt" | "demo",
    focus?: {trigger: HTMLButtonElement; failureField: HTMLElement},
  ): Promise<void> {
    if (active) return;
    const trigger = focus && document.activeElement === focus.trigger ? focus.trigger : undefined;
    const controller = new AbortController();
    let failed = false;
    active = {controller, kind};
    output.textContent = pending;
    buttons();
    try {
      await task(controller.signal);
    } catch (error) {
      failed = true;
      if (!controller.signal.aborted) {
        if (kind === "refund" && refundMode.value === "replacement") showRefund(null, [], null);
        const reason = error instanceof Error ? error.message : kind === "redeem" && demo && typeof error === "string" ? error : "";
        output.textContent = reason && (kind === "scan" || kind === "funding" || kind === "redeem" && demo)
          ? (kind === "scan" ? "Scan not completed. " : failure + " Reason:") + reason : failure;
        if (!demo) output.textContent += staleTipHint(error);
      }
    } finally {
      active = undefined;
      buttons();
      if (focusUnlockAfterAction) {
        focusUnlockAfterAction = false;
        unlock.focus();
      } else if (focus && trigger && !controller.signal.aborted && panel.open &&
          (document.activeElement === document.body || document.activeElement === trigger)) {
        (failed ? focus.failureField : output).focus();
      }
    }
  }

  function takeKey(input: HTMLInputElement): Uint8Array {
    const value = input.value;
    input.value = "";
    input.type = "password";
    if (!hexKey.test(value)) throw Error("invalid Signet key");
    const key = new Uint8Array(32);
    for (let index = 0; index < key.length; index++) {
      const high = value.charCodeAt(index * 2), low = value.charCodeAt(index * 2 + 1);
      key[index] = ((high <= 57 ? high - 48 : high - 87) << 4) |
        (low <= 57 ? low - 48 : low - 87);
    }
    return key;
  }

  async function open(mode: "create" | "open" | "restore" | "restore-recovery"): Promise<void> {
    const isRecovery = mode === "restore-recovery";
    const fromFile = mode === "restore" || isRecovery;
    const selected = select.value, source = (isRecovery ? recoveryFile : file).files?.[0];
    const failure = isRecovery ? "Could not recover Signet swap records. Check the file, key and local wallet list. " :
      mode === "restore" ? "Could not restore Signet wallet. Check the backup, key and local wallet list. " :
      mode === "create" ? "Could not create Signet wallet. " : "Could not unlock Signet wallet. Check the selected wallet and unlock key. ";
    await run(status, "Locally processing Signet wallet...", failure, async signal => {
      let unlockKey: Uint8Array | undefined, backupKey: Uint8Array | undefined;
      let candidate: BrowserSignetWallet | undefined;
      try {
        unlockKey = takeKey(unlock);
        if (fromFile) backupKey = takeKey(backup);
        retained.checked = false;
        file.value = "";
        recoveryFile.value = "";
        if (fromFile && (!source || source.size === 0 || source.size > (isRecovery ? maxSignetRecoveryFileBytes : maxBackupBytes)))
          throw Error("invalid Signet backup size");
        const verifier = await loadVerifier();
        if (signal.aborted) return;
        if (fromFile) {
          const text = await source!.text();
          if (signal.aborted) return;
          const packet: unknown = JSON.parse(text);
          candidate = isRecovery
            ? await BrowserSignetWallet.restoreRecoveryBackup(packet, backupKey!, unlockKey, verifier, signal)
            : await BrowserSignetWallet.restore(packet, backupKey!, unlockKey, verifier);
        } else if (mode === "create") {
          candidate = await BrowserSignetWallet.create(unlockKey, verifier);
        } else {
          candidate = await BrowserSignetWallet.open(selected, unlockKey, verifier);
        }
        const identity = await candidate.getPublic();
        if (signal.aborted) return;
        wallet = candidate;
        candidate = undefined;
        for (const chain of chains) element(chain + "-address").textContent = identity[chain].address;
        status.textContent = isRecovery ? "Signet transaction log restored. This recovery copy can read records and check on-chain status. " :
          wallet.recoveryOnly ? "Signet wallet unlocked. This recovery copy can read records and check on-chain status. " : mode === "restore" ?
          "Signet wallet recovered and unlocked. " : "Signet wallet unlocked. ";
        clearScan();
      } finally {
        unlockKey?.fill(0);
        backupKey?.fill(0);
        candidate?.close();
        if (mode !== "open") await list(wallet?.id);
      }
    }, undefined, {trigger: button(mode), failureField: unlock});
  }

  async function exportBackup(recovery: boolean): Promise<void> {
    const current = wallet;
    if (!current) return;
    const label = recovery ? "Signet Transaction Recovery Package" : "Signet Encrypt Backup";
    await run(status, `Generating ${label}…`, `Cannot Generate ${label}.`, async signal => {
      const key = takeKey(backup);
      retained.checked = false;
      try {
        const packet = recovery ? await current.exportRecoveryBackup(key) : await current.exportBackup(key);
        if (signal.aborted) return;
        const url = URL.createObjectURL(new Blob([JSON.stringify(packet)], {type: "application/json"}));
        const link = document.createElement("a");
        link.href = url;
        link.download = `purity-${publicNetwork}-${recovery ? "recovery" : "wallet"}-` + packet.id + ".json";
        try { link.click(); }
        finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
        status.textContent = `Browser requested to download ${label}. Confirm that the file was saved. `;
      } finally {
        key.fill(0);
      }
    }, undefined, {trigger: button(recovery ? "export-recovery" : "export"), failureField: backup});
  }

  async function scan(): Promise<void> {
    const current = wallet;
    if (!current) return;
    const heights = {bitcoin: starts.bitcoin.value, purity: starts.purity.value};
    clearScan();
    await run(scanStatus, demo ? "Querying confirmed balances..." : "Querying double-chain transaction records...",
      "Scan not completed. Check the stored Signet source, starting altitude and chain point prescription. ", async signal => {
      const identity = await current.getPublic();
      if (signal.aborted) return;
      if (demo) {
        const controller = new AbortController(), scope = AbortSignal.any([signal, controller.signal]);
        try {
          const results = await Promise.all(chains.map(chain =>
            readElectrumWalletOutputs(chain, identity[chain].script_pubkey, identity[chain].activation_block_hash, scope)));
          scope.throwIfAborted();
          for (const [index, chain] of chains.entries()) {
            const {amount_sat, height, outputs} = results[index];
            element(chain + "-scan").textContent = `${amount_sat} smallest units · ${outputs.length} confirmed outputs · height ${height}`;
          }
          scanStatus.textContent = "The balance is from Electrum. The input will be checked separately at the expense. ";
        } finally {controller.abort();}
        return;
      }
      const result = await withReaders(signal, (readers, readSignal) => observeSignetWallet(identity, readers, heights, readSignal));
      if (signal.aborted) return;
      for (const chain of chains) {
        const found = result[chain];
        const spent = found.matches.filter(match => match.chain_status === "spent").length;
        element(chain + "-scan").textContent =
          `Height ${found.start_height}–${found.tip_height} · Matching outputs: ${found.matches.length} · Confirmed spends: ${spent}`;
        const items = found.matches.map(match => {
          const item = document.createElement("li");
          const state = match.chain_status === "spent" ? "Confirmed spend" : "No confirmed spend observed in the scanned range";
          item.textContent = `${match.txid}:${match.vout} · ${match.amount_sat} smallest units · ${state}`;
          return item;
        });
        element(chain + "-outputs").replaceChildren(...items);
      }
      scanStatus.textContent = "Double-chain read-only scan complete. UTXO Unknown status with mempool. ";
    }, "scan");
  }

  function showRefund(
    candidate: SignetWalletRefundCandidate | SignetWalletRefundReplacement | null, rows: readonly SignetRefundSubmission[],
    observed: SignetRefundReconciliation | null, preferredPreflight = refundPreflight.value, observationLabel = "",
    imported: SignetRefundReconciliation | null = null, replacements: readonly SignetWalletRefundReplacement[] = [],
  ): void {
    refundCandidate = candidate;
    refundRows = rows;
    refundObservation = observed;
    refundImportedObservation = imported;
    const lastAttempt = refundAttempt.value;
    const recovery = wallet?.recoveryOnly === true;
    const replacement = refundMode.value === "replacement";
    const statusNames = {unknown: "Result unknown", allowed: "Preflight passed", accepted: "Node reported receipt", rejected: "Node rejected"} as const;
    refundPreflight.replaceChildren(new Option("Select a successful preflight", ""),
      ...rows.filter(row => row.kind === "preflight" && row.status === "allowed" && (row.recovery_only === true) === recovery &&
        (!replacement || (row.fee_sat === candidate?.fee_sat && !rows.some(item => item.kind === "broadcast" && item.preflight_attempt_id === row.attempt_id)))).map(row =>
        new Option((row.manual_recovery ? "Manual preflight " : row.retry_of ? "Retry preflight " : "Preflight ") + row.attempt_id.slice(0, 12), row.attempt_id)));
    if (Array.from(refundPreflight.options).some(option => option.value === preferredPreflight)) refundPreflight.value = preferredPreflight;
    refundAttempt.replaceChildren(new Option("Check on-chain outcome only", ""),
      ...rows.filter(row => (row.kind === "broadcast" && !(row.outcome?.state === "rejected" && row.outcome.reason === "policy")) ||
        (replacement && recovery && row.kind === "preflight" && row.fee_sat === candidate?.fee_sat))
        .map(row => new Option((recovery ? row.recovery_only ? "Restored copy · " : "Imported history · " : "") +
          statusNames[row.status] + " · " + row.attempt_id.slice(0, 12), row.attempt_id)));
    if (Array.from(refundAttempt.options).some(option => option.value === lastAttempt)) refundAttempt.value = lastAttempt;
    element("refund-candidate").textContent = candidate ?
      `Suspended ${replacement ? "Refund replacement" : "Refund"} ${candidate.txid} • Net ${candidate.net_amount_sat} :: Costs ${candidate.fee_sat}` : "";
    element("refund-history").replaceChildren(...rows.map(row => {
      const item = document.createElement("li");
      const origin = recovery ? row.recovery_only ? "Restored copy · " : "Imported history · " : "";
      item.textContent = `${origin}${row.kind === "preflight" ? "Preflight" : "Broadcast"} · ${statusNames[row.status]} · ${row.attempt_id} · ${row.endpoint}`;
      if (row.manual_recovery) {
        const {context, review} = row.manual_recovery;
        item.textContent += ` :: Manual risk determination ${context} :: Parent broadcast ${review.retry_of} :: Confirmation ${review.policy.min_confirmations} • Minimum cumulative chain work ${review.policy.min_chainwork_delta} • Limitation period ${review.policy.max_observation_age_seconds} sec`;
      }
      return item;
    }));
    element("refund-lineage").replaceChildren(...replacements.map(row => {
      const item = document.createElement("li");
      item.textContent = `Replace ${row.txid} • Net ${row.net_amount_sat} :: Costs ${row.fee_sat} • Forward ${row.predecessor.kind === "ordinary" ? "Ordinary refund" : "Replace"} ${row.predecessor.txid}`;
      return item;
    }));
    element("refund-pause").textContent = replacement && (observed?.first_confirmation || imported?.first_confirmation ||
      observed?.mempool?.first_mismatch || imported?.mempool?.first_mismatch)
      ? "This record contains a known confirmation, reorganization or witness mismatch, so regular signing and sending paused. Keep the original records and recovery package. This manual follow-up can only be reviewed through a dedicated portal without clearing the original pause. " : "";
    const states = {
      unknown: "Current path unrefunded", funding_not_observed: "Current path not funded",
      funding_witness_mismatch: "The original funding witness doesn’t match.", other_spend: "The original contribution was spent on other transactions",
      refund_witness_mismatch: "Refund fee are not matched by witness.", refund_confirmed: "Current verified path observes refund confirmation",
    } as const;
    const pool = observed?.mempool?.latest;
    const pools = {match: "Original node reported the exact refund", mismatch: "Original node reported a witness mismatch",
      not_reported: "Original node has not reported the refund", unavailable: "Original node query not available"} as const;
    element("refund-observation").textContent = observed ?
      `${observationLabel}Height ${observed.latest.tip_height} · ${states[observed.latest.state]}` +
      (pool ? " • Latest node observation: " + pools[pool.status] : "") +
      (observed.first_confirmation_reorg ? " • Refund recognition blocks have been observed to exit the current path" : "") : "";
  }

  async function loadRefundTrades(tradeId?: string): Promise<void> {
    const current = wallet;
    if (!current) return;
    await run(refundStatus, "Reading local Signet refund transactions...", "Could not read local Signet refund transaction. ", async signal => {
      const [watches, signed] = await Promise.all([current.listSwapWatches(), current.listSignedFunding()]);
      signal.throwIfAborted();
      refundTrades = watches.flatMap(({ownership}) => {
        const {trade_id: id, local_leg: leg} = ownership;
        if (demo && id !== (tradeId ?? refundTrade.value)) return [];
        const {chain} = ownership[leg];
        return signed.some(({template}) => template.trade_id === id && template.leg === leg && template.chain === chain) ? [{id, chain}] : [];
      });
      const previous = tradeId ?? refundTrade.value;
      refundTrade.replaceChildren(new Option("Select original swap", ""),
        ...refundTrades.map(({id, chain}) => new Option(chainNames[chain] + " · " + id, id)));
      if (refundTrades.some(({id}) => id === previous)) refundTrade.value = previous;
      showRefund(null, [], null);
      refundStatus.textContent = refundTrades.length ? "Please select the original exchange for which this wallet has been signed. " : "Currently there are no signed funds for the Signet exchange. ";
    }, "refund");
  }

  async function refundAction(operation: "read" | "sign" | "preflight" | "broadcast" | "reconcile" | "retry-preflight" | "retry-broadcast" | "manual-preflight" | "manual-broadcast"): Promise<void> {
    const current = wallet, trade = refundTrades.find(({id}) => id === refundTrade.value);
    if (!current || !trade) return;
    const {id, chain} = trade;
    const path = refundMode.value, replacement = path === "replacement";
    const height = refundInputs.height.value, fee_sat = refundInputs.fee.value, blocks = refundInputs.blocks.value;
    const fees = {fee_sat, local_fee_cap: refundInputs.cap.value, local_min_net_amount: refundInputs.minimum.value};
    const endpoint = refundInputs.endpoint.value, preflightId = refundPreflight.value, attemptId = refundAttempt.value;
    const electrum = !replacement && endpoint === PUBLIC_SIGNET_ELECTRUM[chain];
    const manualPolicy = {min_confirmations: manualInputs.confirmations.value, min_chainwork_delta: manualInputs.work.value,
      max_observation_age_seconds: manualInputs.age.value};
    const selected = refundRows.find(row => row.kind === "preflight" && row.attempt_id === preflightId);
    const trigger = button("refund-" + operation), startedFocused = document.activeElement === trigger;
    let declined = false;
    await run(refundStatus, "Processing Signet refunds...", "Refund not completed. Please read local attempts to record and check the current chain status. ", async signal => {
      let preferred = preflightId;
      let message = "Read local refund records. ";
      let refused = false;
      if (operation !== "read") {
        const result = await withReaders(signal, async (readers, readSignal) => {
          const reader = readers[chain];
          if (replacement) switch (operation) {
            case "manual-preflight": return current.recoveryOnly
              ? current.preflightRecoveredRefundReplacementManualRetry(id, reader, attemptId, blocks, manualPolicy, approveSignetRefundManualRecovery, approveSignetRefundReplacement, readSignal)
              : current.preflightSwapRefundReplacementManualRetry(id, reader, attemptId, blocks, manualPolicy, approveSignetRefundManualRecovery, approveSignetRefundReplacement, readSignal);
            case "manual-broadcast": return current.recoveryOnly
              ? current.broadcastRecoveredRefundReplacementManualRetry(id, reader, attemptId, preflightId, manualPolicy, approveSignetRefundManualRecovery, approveSignetRefundReplacement, readSignal)
              : current.broadcastSwapRefundReplacementManualRetry(id, reader, attemptId, preflightId, manualPolicy, approveSignetRefundManualRecovery, approveSignetRefundReplacement, readSignal);
            case "sign": return current.stageSwapRefundReplacement(id, reader, height, fees, endpoint, refundInputs.increment.value, approveSignetRefundReplacement, readSignal);
            case "preflight": return current.recoveryOnly
              ? current.preflightRecoveredRefundReplacement(id, reader, height, fee_sat, endpoint, blocks, approveSignetRefundReplacement, readSignal)
              : current.preflightSwapRefundReplacement(id, reader, height, fee_sat, endpoint, blocks, approveSignetRefundReplacement, readSignal);
            case "broadcast":
              if (!selected) throw Error("missing replacement preflight");
              return current.recoveryOnly
                ? current.broadcastRecoveredRefundReplacement(id, reader, height, selected.fee_sat, selected.endpoint, preflightId, approveSignetRefundReplacement, readSignal)
                : current.broadcastSwapRefundReplacement(id, reader, height, selected.fee_sat, selected.endpoint, preflightId, approveSignetRefundReplacement, readSignal);
            case "reconcile": return current.recoveryOnly
              ? current.reviewRecoveredRefundReplacement(id, reader, readSignal, attemptId || undefined)
              : current.reconcileSwapRefundReplacement(id, reader, readSignal, attemptId || undefined);
            case "retry-preflight": return current.recoveryOnly
              ? current.preflightRecoveredRefundReplacementRetry(id, reader, attemptId, blocks, approveSignetRefundReplacement, readSignal)
              : current.preflightSwapRefundReplacementRetry(id, reader, attemptId, blocks, approveSignetRefundReplacement, readSignal);
            case "retry-broadcast": return current.recoveryOnly
              ? current.broadcastRecoveredRefundReplacementRetry(id, reader, attemptId, preflightId, approveSignetRefundReplacement, readSignal)
              : current.broadcastSwapRefundReplacementRetry(id, reader, attemptId, preflightId, approveSignetRefundReplacement, readSignal);
          }
          switch (operation) {
            case "manual-preflight": case "manual-broadcast": throw Error("manual recovery requires replacement mode");
            case "sign": return current.stageSwapRefund(id, reader, height, fees, approveSignetRefund, readSignal);
            case "preflight": return current.recoveryOnly
              ? current.preflightRecoveredRefund(id, reader, height, fee_sat, endpoint, blocks, approveSignetRefund, readSignal)
              : current.preflightSwapRefund(id, reader, height, fee_sat, endpoint, blocks, approveSignetRefund, readSignal);
            case "broadcast":
              if (electrum) return current.recoveryOnly
                ? current.broadcastRecoveredRefund(id, reader, height, fee_sat, endpoint, null, approveSignetRefund, readSignal)
                : current.broadcastSwapRefund(id, reader, height, fee_sat, endpoint, null, approveSignetRefund, readSignal);
              if (!selected) throw Error("missing refund preflight");
              return current.recoveryOnly
                ? current.broadcastRecoveredRefund(id, reader, height, selected.fee_sat, selected.endpoint, preflightId, approveSignetRefund, readSignal)
                : current.broadcastSwapRefund(id, reader, height, selected.fee_sat, selected.endpoint, preflightId, approveSignetRefund, readSignal);
            case "reconcile": return current.recoveryOnly ? current.reviewRecoveredRefund(id, reader, readSignal, attemptId || undefined)
              : current.reconcileSwapRefund(id, reader, readSignal, attemptId || undefined);
            case "retry-preflight": return current.recoveryOnly
              ? current.preflightRecoveredRefundRetry(id, reader, attemptId, blocks, approveSignetRefund, readSignal)
              : current.preflightSwapRefundRetry(id, reader, attemptId, blocks, approveSignetRefund, readSignal);
            case "retry-broadcast": return current.recoveryOnly
              ? current.broadcastRecoveredRefundRetry(id, reader, attemptId, preflightId, approveSignetRefund, readSignal)
              : current.broadcastSwapRefundRetry(id, reader, attemptId, preflightId, approveSignetRefund, readSignal);
          }
        });
        signal.throwIfAborted();
        if (result === null) {
          message = "Declined or cancelled this approval. ";
          refused = true;
        }
        else if ("kind" in result) {
          if (result.kind === "preflight" && result.status === "allowed") preferred = result.attempt_id;
          message = result.status === "allowed" ? "Preflight passed. Broadcast needs separate approval. " :
            result.status === "unknown" ? (result.kind === "broadcast" ? "Sending outcome unknown. Please check first. " : "Preflight outcome unknown. Please check first. ") :
              result.status === "accepted" ? "Node reported receipt. Please check the results on the chain. " : "Node rejects this refund operation. ";
        } else message = operation === "sign" ? "Refund candidate encrypted pending. " :
          current.recoveryOnly ? "Restored copy chain observation updated. " : "Refund observation updated. ";
      }
      if (replacement) {
        const [lineage, rows, original, recovered, recoveryRows] = await Promise.all([
          current.getSwapRefundReplacements(id), current.getSwapRefundReplacementSubmissions(id), current.getSwapRefundReplacementReconciliation(id),
          current.recoveryOnly ? current.getRecoveredRefundReplacementReview(id) : null,
          current.recoveryOnly ? current.getRecoveredRefundReplacementSubmissions(id) : [],
        ]);
        signal.throwIfAborted();
        showRefund(lineage.at(-1) ?? null, [...rows, ...recoveryRows], recovered ?? original, preferred,
          current.recoveryOnly ? recovered ? "Post-recovery chain observation · " : "Imported historical observation · " : "", current.recoveryOnly ? original : null, lineage);
      } else {
        const [candidate, rows, original, recovered, recoveryRows] = await Promise.all([
          refundAmount.test(fee_sat) ? current.getSwapRefundCandidate(id, fee_sat) : null,
          current.getSwapRefundSubmissions(id), current.getSwapRefundReconciliation(id),
          current.recoveryOnly ? current.getRecoveredRefundReview(id) : null,
          current.recoveryOnly ? current.getRecoveredRefundSubmissions(id) : [],
        ]);
        signal.throwIfAborted();
        const observationLabel = current.recoveryOnly ? recovered ? "Post-recovery chain observation · " : "Imported historical observation · " : "";
        showRefund(candidate, [...rows, ...recoveryRows], recovered ?? original, preferred, observationLabel,
          current.recoveryOnly ? original : null);
      }
      if (operation === "read") {
        const unknown = refundRows.filter(row => row.status === "unknown");
        if (unknown.length)
          message = "Attempted to " + (unknown.some(row => row.kind === "broadcast") ? "broadcast the refund" : "disclose the refund") +
            "; the result is unknown. Please check the results on the chain. No automatic re-issuing. " + message;
      }
      refundStatus.textContent = message;
      declined = refused;
    }, "refund");
    if (declined && startedFocused && wallet === current && refundTrade.value === id && refundMode.value === path && !trigger.disabled &&
        trigger.isConnected && (document.activeElement === document.body || document.activeElement === trigger))
      trigger.focus();
  }

  function showRedeem(
    observation: SignetFirstRedeemReconciliation | SignetParticipantRedeemReconciliation | null, preferred = "",
    recovered: typeof observation = null,
  ): void {
    redeemObservation = observation;
    const poolChoice = redeemAttempt.value;
    redeemPreflight.replaceChildren(new Option("Select a successful preflight", ""), ...redeemRows.filter(row => row.status === "allowed")
      .map(row => new Option(row.scope.endpoint + " · " + row.attempt_id, row.attempt_id)));
    if (Array.from(redeemPreflight.options).some(option => option.value === preferred)) redeemPreflight.value = preferred;
    const entries = [...redeemRows, ...redeemBroadcastHistory];
    redeemAttempt.replaceChildren(new Option("Check on-chain outcome only", ""), ...entries.map(row =>
      new Option(("continuation_of" in row && row.continuation_of ? "Continued " : "") +
        ("preflight_attempt_id" in row ? "Broadcast" : "Preflight") + " · " + row.attempt_id, row.attempt_id)));
    if (entries.some(row => row.attempt_id === poolChoice)) redeemAttempt.value = poolChoice;
    element("redeem-candidate").textContent = redeemCandidate ? "Encrypted assembly. " + redeemCandidate.txid +
      ("observed_spend" in redeemCandidate ? (redeemCandidate.observed_spend.height === null ? " • Assembly from Bitcoin Core Memory Pool original" : " • The height of the blocks seen in the second leg " + redeemCandidate.observed_spend.height) : "") :
      redeemBoundary ? "Exposure boundary saved" : redeemSigned ? "Staged the signature without the preimage · " + redeemSigned.txid : "";
    const statuses = {allowed: "Preflight passed", accepted: "Node reported receipt", rejected: "Node rejected", unknown: "Result unknown"} as const;
    element("redeem-history").replaceChildren(...entries.map(row => {
      const item = document.createElement("li");
      item.textContent = ("continuation_of" in row && row.continuation_of ? "Continued " : "") +
        ("preflight_attempt_id" in row ? "Broadcast" : "Preflight") + " · " + statuses[row.status] + " · " + row.attempt_id;
      return item;
    }));
    const chain = {funding_not_observed: "Current path not funded", funding_witness_mismatch: "The original funding witness doesn’t match.",
      no_confirmed_spend: "No confirmed cost of current path", other_spend: "The original contribution was spent on other transactions",
      redeem_witness_mismatch: "It’s not a match for the exchange witness.", redeem_confirmed: "Current verified path observed exchange confirmation"} as const;
    const pool = {match: "Original node reported the exact redeem", mismatch: "Original node reported a witness mismatch",
      not_reported: "Original node has not reported the redeem", unavailable: "Original node query not available"} as const;
    const legLabel = redeemTrades.find(({id}) => id === redeemTrade.value)?.role === "Participant" ? "First leg" : "Second leg";
    const describe = (record: typeof observation, prefix = "") => record ? prefix + legLabel + " · Height " + record.latest.tip_height + " · " +
      chain[record.latest.state] + (record.mempool ? " • Latest node observation: " + pool[record.mempool.status] : "") +
      (record.first_confirmation_reorg ? " • Exchange confirmed blocks have been observed out of the current path" : "") : "";
    element("redeem-observation").textContent = describe(observation, wallet?.recoveryOnly ? "Imported historical observation · " : "");
    element("redeem-recovery-observation").textContent = describe(recovered, "Post-recovery chain observation · ");
  }

  function clearRedeem(): void {
    redeemSigned = redeemBoundary = redeemCandidate = redeemBroadcast = null;
    redeemRows = [];
    redeemBroadcastHistory = [];
    for (const [name, input] of Object.entries(redeemInputs)) input.value = name === "blocks" ? "6" : "";
    showRedeem(null);
    redeemStatus.textContent = "";
  }

  async function loadRedeemTrades(tradeId?: string): Promise<void> {
    const current = wallet;
    if (!current) return;
    await run(redeemStatus, "Reading Signet Exchange...", "Could not read Signet exchange. ", async signal => {
      const watches = await current.listSwapWatches();
      signal.throwIfAborted();
      const selected = tradeId ?? redeemTrade.value;
      redeemTrades = watches.filter(row => !demo || row.ownership.trade_id === selected).map(({ownership}) => ({id: ownership.trade_id, role: ownership.role,
        chain: ownership[ownership.role === "Participant" ? "first" : "second"].chain}));
      redeemTrade.replaceChildren(new Option("Select original swap", ""), ...redeemTrades.map(({id, chain, role}) =>
        new Option(role + " · " + chainNames[chain] + " · " + id, id)));
      if ((tradeId || demo) && redeemTrades.some(row => row.id === selected)) redeemTrade.value = selected;
      clearRedeem();
      redeemStatus.textContent = redeemTrades.length ? "Please select the original exchange. " : "The current wallet has no registered Signet exchange. ";
    }, "redeem");
  }

  const redeemOperations = ["read", "sign", "reveal", "assemble", "preflight", "broadcast", "reconcile"] as const;
  async function redeemAction(operation: typeof redeemOperations[number]): Promise<void> {
    const current = wallet, trade = redeemTrades.find(({id}) => id === redeemTrade.value);
    if (!current || !trade || (current.recoveryOnly && operation !== "read" && operation !== "reconcile")) return;
    const {id, chain} = trade;
    const participant = trade.role === "Participant";
    if (participant && operation === "reveal") return;
    const {fee, cap, minimum, endpoint, blocks} = redeemInputs;
    const fees = {fee_sat: fee.value, local_fee_cap: cap.value, local_min_net_amount: minimum.value};
    const url = endpoint.value, target = blocks.value, policy = redeemPolicy.value;
    const electrum = url === PUBLIC_SIGNET_ELECTRUM[chain];
    const attempt = redeemAttempt.value;
    const continuation = participant && !electrum ? redeemContinuation() : undefined;
    let preferred = redeemPreflight.value;
    const trigger = button("redeem-" + operation), startedFocused = document.activeElement === trigger;
    let declined = false;
    await run(redeemStatus, "Processing Signet Exchange...", "Exchange operation not completed. Please read local records and check the current chain status. ", async signal => {
      let message = "Local exchange records read. ";
      let refused = false;
      if (operation === "assemble") {
        if (participant) await withReaders(signal, (readers, readSignal) =>
          current.stageSwapParticipantRedeem(id, readers, fees.fee_sat, readSignal));
        else await current.stageSwapFirstRedeem(id, signal);
        message = "Exchange transactions are encrypted and assembled. ";
      } else if (operation !== "read") {
        const result = await withReaders(signal, async (readers, readSignal) => {
          switch (operation) {
            case "sign": return current.stageSwapRedeemSignature(id, readers[chain], fees, approveSignetRedeem, readSignal);
            case "reveal": {
              const parsed = JSON.parse(policy);
              if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.second_fee_budget !== fees.fee_sat)
                throw Error("invalid Signet reveal policy");
              return current.commitSwapRevealBoundary(id, readers, fees.fee_sat, parsed, approveSignetRedeem, readSignal);
            }
            case "preflight": return participant
              ? continuation ? current.preflightSwapParticipantRedeemContinuation(id, readers[chain], url, continuation, target, approveSignetRedeem, readSignal)
                : current.preflightSwapParticipantRedeem(id, readers[chain], url, target, approveSignetRedeem, readSignal)
              : current.preflightSwapFirstRedeem(id, readers, url, target, approveSignetRedeem, readSignal);
            case "broadcast": return participant
              ? continuation ? current.broadcastSwapParticipantRedeemContinuation(id, readers[chain], url, continuation, preferred, approveSignetRedeem, readSignal)
                : current.broadcastSwapParticipantRedeem(id, readers[chain], url, electrum ? null : preferred, approveSignetRedeem, readSignal)
              : current.broadcastSwapFirstRedeem(id, readers, url, electrum ? null : preferred, approveSignetRedeem, readSignal);
            case "reconcile":
              if (current.recoveryOnly) return participant
                ? current.reviewRecoveredParticipantRedeem(id, readers[chain], readSignal, attempt || undefined)
                : current.reviewRecoveredFirstRedeem(id, readers[chain], readSignal, attempt || undefined);
              return participant ? current.reconcileSwapParticipantRedeem(id, readers[chain], readSignal, attempt || undefined)
                : current.reconcileSwapFirstRedeem(id, readers[chain], readSignal, attempt || undefined);
          }
        });
        signal.throwIfAborted();
        if (result === null) {
          message = "Declined or cancelled this approval. ";
          refused = true;
        }
        else if ("status" in result) {
          if (result.status === "allowed") preferred = result.attempt_id;
          message = result.status === "allowed" ? "Preflight passed. Broadcast needs separate approval. " :
            result.status === "accepted" ? "Node reported receipt. Please check the results on the chain. " :
              result.status === "rejected" ? "Node rejects this submission. " : "The results are unknown. Please check first. ";
        } else message = operation === "sign" ? "Staged the signature without the preimage." :
          operation === "reveal" ? "Exposure boundary saved. " : current.recoveryOnly ? "Recovered exchange observation for copies updated. " : "Exchange observation updated. ";
      }
      const [signed, boundary, candidate, preflights, broadcast, observation, recovered] = await Promise.all([
        refundAmount.test(fees.fee_sat) ? current.getSwapRedeemSignature(id, fees.fee_sat) : null,
        participant ? null : current.getSwapRevealBoundary(id),
        participant ? current.getSwapParticipantRedeem(id) : current.getSwapFirstRedeem(id),
        participant ? current.getSwapParticipantRedeemPreflights(id) : current.getSwapFirstRedeemPreflights(id),
        participant ? current.getSwapParticipantRedeemBroadcast(id) : current.getSwapFirstRedeemBroadcast(id),
        participant ? current.getSwapParticipantRedeemReconciliation(id) : current.getSwapFirstRedeemReconciliation(id),
        !current.recoveryOnly ? null : participant
          ? current.getRecoveredParticipantRedeemReview(id) : current.getRecoveredFirstRedeemReview(id),
      ]);
      signal.throwIfAborted();
      redeemSigned = signed;
      redeemBoundary = boundary;
      redeemCandidate = candidate;
      redeemRows = preflights;
      redeemBroadcast = broadcast;
      redeemBroadcastHistory = broadcast && "kind" in broadcast && broadcast.continuation_of
        ? await current.getSwapParticipantRedeemBroadcasts(id) : broadcast ? [broadcast] : [];
      signal.throwIfAborted();
      showRedeem(observation, preferred, recovered);
      if (operation === "read") {
        const history = [
          redeemRows.some(row => row.status === "unknown") ? "Attempted to disclose the exchange; the result is unknown. " : "",
          redeemBroadcast?.status === "unknown" ? "We tried to broadcast the exchange. The results were unknown. " : "",
          redeemBroadcast?.status === "accepted" ? "Node reported receiving exchange. " : "",
        ].join("");
        if (history) message = history + "Please check the results on the chain. No automatic re-issuing. " + message;
      }
      redeemStatus.textContent = message;
      declined = refused;
    }, "redeem");
    if (declined && startedFocused && wallet === current && redeemTrade.value === id && !trigger.disabled &&
        trigger.isConnected && (document.activeElement === document.body || document.activeElement === trigger))
      trigger.focus();
  }

  function lock(focus: boolean): void {
    focusUnlockAfterAction = focus && !!active;
    active?.controller.abort();
    wallet?.close();
    wallet = undefined;
    for (const field of [unlock, backup]) {
      field.value = "";
      field.type = "password";
    }
    file.value = "";
    recoveryFile.value = "";
    retained.checked = false;
    for (const chain of chains) element(chain + "-address").textContent = "";
    clearScan();
    refundTrades = [];
    refundMode.value = "ordinary";
    clearManualRefund();
    refundTrade.replaceChildren(new Option("Select original swap", ""));
    for (const [name, input] of Object.entries(refundInputs)) input.value = name === "blocks" ? "6" : "";
    showRefund(null, [], null);
    refundStatus.textContent = "";
    redeemTrades = [];
    redeemTrade.replaceChildren(new Option("Select original swap", ""));
    clearRedeem();
    status.textContent = "Signet Wallet Locked. ";
    buttons();
    if (focus && !unlock.disabled) unlock.focus();
  }

  function generate(input: HTMLInputElement): void {
    const value = crypto.getRandomValues(new Uint8Array(32));
    try {
      input.value = Array.from(value, byte => byte.toString(16).padStart(2, "0")).join("");
      input.type = "text";
    } finally {
      value.fill(0);
    }
    retained.checked = false;
    status.textContent = "Keys have been generated in this device. Please keep it in private and confirm that it continues. ";
    input.focus();
    buttons();
  }

  button("generate-key").onclick = () => generate(unlock);
  button("generate-backup").onclick = () => generate(backup);
  button("create").onclick = () => void open("create");
  button("open").onclick = () => void open("open");
  button("restore").onclick = () => void open("restore");
  button("restore-recovery").onclick = () => void open("restore-recovery");
  button("export").onclick = () => void exportBackup(false);
  button("export-recovery").onclick = () => void exportBackup(true);
  button("scan").onclick = () => void scan();
  button("lock").onclick = () => lock(true);
  button("refund-list").onclick = () => void loadRefundTrades();
  for (const operation of ["read", "sign", "preflight", "broadcast", "reconcile", "retry-preflight", "retry-broadcast", "manual-preflight", "manual-broadcast"] as const)
    button("refund-" + operation).onclick = () => void refundAction(operation);
  refundMode.onchange = () => {
    if (active?.kind === "refund") active.controller.abort();
    clearManualRefund(); showRefund(null, [], null); refundStatus.textContent = "The path has been switched. Read the record again. "; buttons();
  };
  refundTrade.onchange = () => {
    if (active?.kind === "refund") active.controller.abort();
    clearManualRefund(); showRefund(null, [], null); refundStatus.textContent = ""; buttons();
  };
  const refundEdit = () => {
    if (active?.kind === "refund") { active.controller.abort(); refundStatus.textContent = "Refund terms have been modified and this operation cancelled. "; }
    buttons();
  };
  refundAttempt.onchange = refundEdit;
  refundPreflight.onchange = refundEdit;
  manualChoice.addEventListener("change", refundEdit);
  for (const input of [...Object.values(refundInputs), ...Object.values(manualInputs)]) input.addEventListener("input", refundEdit);
  button("redeem-list").onclick = () => void loadRedeemTrades();
  for (const operation of redeemOperations) button("redeem-" + operation).onclick = () => void redeemAction(operation);
  redeemTrade.onchange = () => { clearRedeem(); buttons(); };
  redeemAttempt.onchange = buttons;
  redeemPreflight.onchange = buttons;
  for (const input of Object.values(redeemInputs)) input.addEventListener("input", buttons);
  button("stop").onclick = () => {
    if (active?.kind !== "scan") return;
    active.controller.abort();
    clearScan("Signet Wallet Scanning stopped. ");
    buttons();
  };
  for (const key of [unlock, backup]) key.addEventListener("input", () => { retained.checked = false; buttons(); });
  for (const input of [file, recoveryFile, select, retained]) input.addEventListener("change", buttons);
  for (const chain of chains) starts[chain].addEventListener("input", () => { clearScan(); buttons(); });
  const connections = document.getElementById("signet-observation-settings")!;
  for (const event of ["input", "submit"]) connections.addEventListener(event, () => {
    if (active?.kind) active.controller.abort();
    clearScan();
    if (refundMode.value === "replacement") { clearManualRefund(); showRefund(null, [], null); }
    if (active?.kind === "refund") refundStatus.textContent = "Signet source modified, refund cancelled. ";
    if (active?.kind === "redeem") redeemStatus.textContent = "Signet source modified, conversion cancelled. ";
    buttons();
  });
  const market = mountSignetMarketUI({wallet: () => wallet, busy: () => !!active, demo,
    rememberDemoOrder: order => {
      if (!demo || demo.role !== "maker") return;
      demo.order = order;
      history.replaceState(null, "", "#order=" + order);
    },
    cancel: () => { if (active?.kind === "market") active.controller.abort(); }, loadVerifier, withReaders,
    run: (output, pending, failure, task) => run(output, pending, failure, task, "market")});
  const readyUI = mountSignetReadyUI({wallet: () => wallet, busy: () => !!active, demo: !!demo,
    cancel: () => { if (active?.kind === "market") active.controller.abort(); }, withReaders,
    run: (output, pending, failure, task) => run(output, pending, failure, task, "market")});
  const fundingUI = mountSignetFundingUI({wallet: () => wallet, busy: () => !!active, demo: !!demo,
    cancel: () => { if (active?.kind === "funding") active.controller.abort(); }, withReaders,
    run: (output, pending, failure, task) => run(output, pending, failure, task, "funding")});
  const terminalUI = mountSignetTerminalUI({wallet: () => wallet, busy: () => !!active,
    cancel: () => { if (active?.kind === "terminal") active.controller.abort(); },
    run: (output, pending, failure, task) => run(output, pending, failure, task, "terminal")});
  const cancelUI = mountSignetCancelUI({wallet: () => wallet, busy: () => !!active,
    cancel: () => { if (active?.kind === "cancel") active.controller.abort(); }, withReaders,
    run: (output, pending, failure, task) => run(output, pending, failure, task, "cancel")});
  const receiptUI = mountSignetReceiptUI({wallet: () => wallet, busy: () => !!active,
    cancel: () => { if (active?.kind === "receipt") active.controller.abort(); }, withReaders,
    run: (output, pending, failure, task) => run(output, pending, failure, task, "receipt")});
  const panel = element("panel") as HTMLDetailsElement;
  if (demo) {
    const panels = {
      wallet: element("setup"), market: document.getElementById("signet-market-panel")!,
      ready: document.getElementById("signet-ready-panel")!, funding: document.getElementById("signet-funding-panel")!,
      redeem: document.getElementById("signet-wallet-redeem-heading")!.parentElement!,
      refund: document.getElementById("signet-wallet-refund-heading")!.parentElement!,
    };
    const walletHeading = document.createElement("h2");
    walletHeading.textContent = "Signet Wallet";
    arrangeDemoPanel(panels.wallet, walletHeading, "signet-wallet-", ["select", "key", "retained"],
      ["generate-key", "create", "open", "lock"], ["status"]);
    const addresses = element("bitcoin-address").closest("dl")!;
    panels.wallet.querySelector(".demo-advanced")!.before(addresses, element("scan-controls"));
    element("scan-range").hidden = true;
    button("scan").textContent = "Query confirmed balances";
    button("stop").textContent = "Stop querying";
    arrangeDemoPanel(panels.market, document.getElementById("signet-market-heading")!, "signet-market-", [],
      demo.role === "maker"
        ? ["order-sign", "send", "receive", "accept-sign"]
        : ["discover", "take-sign", "send", "receive", "bind"],
      ["sources", "selection", "status", "inbox"]);
    arrangeDemoPanel(panels.ready, document.getElementById("signet-ready-heading")!, "signet-ready-",
      [], ["resume-watch"], ["status"]);
    arrangeDemoPanel(panels.funding, document.getElementById("signet-funding-heading")!, "signet-funding-",
      [], ["prepare", "broadcast", "notice-sign", "notice-send", "notice-receive"],
      ["automatic-help", "status", "overview", "peer-transaction"]);
    arrangeDemoPanel(panels.redeem, element("redeem-heading"), "signet-wallet-redeem-",
      ["preflight-id"], ["sign", "reveal", "assemble", "preflight", "broadcast", "reconcile"], ["role-note", "status", "candidate"]);
    arrangeDemoPanel(panels.refund, element("refund-heading"), "signet-wallet-refund-",
      ["preflight-id"], ["read", "sign", "preflight", "broadcast", "reconcile"], ["status", "candidate"]);
    for (const child of Array.from(panel.children))
      if (child.tagName !== "SUMMARY") (child as HTMLElement).hidden = child !== panels.wallet;
    demoUI = mountSignetDemo(demo, {
      wallet: () => wallet, busy: () => !!active, withReaders, relay: market.relay,
      cancel: () => active?.controller.abort(),
      run: (output, pending, failure, task) => run(output, pending, failure, task, "demo"),
      setParticipantRedeemTrade: tradeId => {
        if (demoRedeemTrade === tradeId) return;
        demoRedeemTrade = tradeId;
        updateRedeemAssemble();
      },
      show: name => {
        panel.hidden = name === "progress";
        if (!panel.hidden) panel.open = true;
        for (const [key, section] of Object.entries(panels)) section.hidden = key !== name;
      },
      open: (name, selection, trade, height) => {
        if (name === "market") market.openDemoOrder(selection);
        if (!trade || name === "wallet" || name === "market") return;
        const own = trade.watch.ownership, id = own.trade_id, local = own[own.local_leg].chain;
        if (name === "ready") readyUI.selectDemoTrade(id, market.relay(), trade.readyExpiry);
        if (name === "funding") fundingUI.selectDemoTrade(id, {
          fee_sat: demoOffer.fee, local_fee_cap: demoOffer.feeCap, local_cpfp_reserve: demoOffer.reserve,
          min_input_depth: demoOffer.inputConfirmations, intended_min_depth: "100", opposite_min_depth: "2",
          max_own_amount: demoOffer[local], min_root_depth: "100", min_first_confirmations: String(trade.fundingConfirmations[0]),
          min_first_chainwork_delta: demoOffer.work, max_fee_sat: demoOffer.feeCap, max_tip_age_seconds: "30",
          min_refund_headroom_seconds: "1800", endpoint: PUBLIC_SIGNET_ELECTRUM[local], blocks: demoOffer.blocks,
          lifetime: "3600", relay: market.relay(), peerHeight: height,
        });
        if (name === "redeem") void (async () => {
          const original = wallet;
          if (redeemTrade.value !== id) await loadRedeemTrades(id);
          if (wallet !== original || redeemTrade.value !== id) return;
          const receive = own[own.local_leg === "first" ? "second" : "first"].chain;
          redeemInputs.fee.value ||= demoOffer.fee;
          redeemInputs.cap.value ||= demoOffer.feeCap;
          redeemInputs.minimum.value ||= String(BigInt(demoOffer[receive]) - BigInt(demoOffer.feeCap));
          redeemInputs.endpoint.value = PUBLIC_SIGNET_ELECTRUM[receive];
          redeemInputs.endpoint.readOnly = true;
          const risk = {min_chainwork_delta: demoOffer.work, mtp_advance: "1800",
            mtp_lag: "7200", confirmation_budget: "900", observation_budget: "300", reorg_margin: "600",
            fee_bump_margin: "300", max_age: "30", require_mempool: false, require_replacement: false};
          redeemPolicy.value ||= JSON.stringify({
            first: {...risk, min_confirmations: String(trade.fundingConfirmations[0])},
            second: {...risk, min_confirmations: String(trade.fundingConfirmations[1])}, latest_reveal: trade.terms.deadlines.latest_reveal_utc,
            max_clock_uncertainty: trade.terms.risk.clock_uncertainty_seconds, max_first_amount: demoOffer.purity,
            max_second_amount: demoOffer.bitcoin, first_fee_budget: demoOffer.fee, second_fee_budget: redeemInputs.fee.value});
          if (!redeemCandidate && !redeemSigned) await redeemAction("read");
          buttons();
        })();
        if (name === "refund") void (async () => {
          const original = wallet;
          if (!original) return;
          if (refundTrade.value !== id) await loadRefundTrades(id);
          if (wallet !== original || refundTrade.value !== id) return;
          refundInputs.endpoint.value = PUBLIC_SIGNET_ELECTRUM[local];
          refundInputs.endpoint.readOnly = true;
          refundInputs.fee.value ||= demoOffer.fee;
          refundInputs.cap.value ||= demoOffer.feeCap;
          refundInputs.minimum.value ||= String(BigInt(demoOffer[local]) - BigInt(demoOffer.feeCap));
          refundInputs.height.value ||= trade.localFundingHeight;
          buttons();
        })();
      },
    });
  }
  panel.addEventListener("toggle", () => { if (panel.open) void list(); });
  window.addEventListener("pagehide", () => lock(false));
  buttons();
}

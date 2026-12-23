import { canonicalJson } from "./canonical.js";
import { forkHeight, mainnet, publicNetwork, type PublicNetwork } from "./public-network.js";
import { signetDemoWalletsActive } from "./signet-demo-state.js";
import type { ChainScriptMatch, SwapRevealAssessment } from "./chain-backend.js";
import type { PublicCoinHint } from "./signet-auto-isolation.js";
import { maxSignetAncestryBlocks, maxSignetAncestrySpends } from "./signet-funding-locators.js";
import { broadcastElectrumTransaction, ElectrumIndexedReadUnavailableError, PUBLIC_SIGNET_ELECTRUM, SignetTipMovedError, readElectrumIndexedTransaction, readElectrumFeeRate, readElectrumNearbyAncestor,
  readElectrumHeaderPage, readElectrumPositions, readElectrumPurityAncestor, readElectrumPurityAncestryWalk, readElectrumRawTransaction, readElectrumScriptHistory, readElectrumContractMempool,
  readElectrumSpendTime, readElectrumTip, readElectrumTransactionPosition, readElectrumWalletOutputs,
  readElectrumWindow, type MerkleProof, type SignetIndexedPosition } from "./signet-electrum.js";

type SignetChain = "bitcoin" | "purity";

type NativeTip = Readonly<{
  network: PublicNetwork;
  chain: SignetChain;
  checkpoint_height: string;
  height: string;
  tip_hash: string;
  mtp: string;
  segment_work: string;
}>;

export type BrowserSignetSnapshot = NativeTip & Readonly<{
  activation_block_hash: string;
  observed_at_utc: string;
  sources: readonly string[];
  funds_authorized: false;
}>;

export type BrowserSignetTransaction = Readonly<{
  network: PublicNetwork;
  chain: SignetChain;
  height: string;
  block_hash: string;
  tip_hash: string;
  tip_height: string;
  txid: string;
  wtxid: string;
  tx_hex: string;
  funds_authorized: false;
}>;

export type SignetScriptSpend = NonNullable<ChainScriptMatch["spend"]> & Readonly<{wtxid: string}>;
export type SignetScriptMatch = Omit<ChainScriptMatch, "spend"> & Readonly<{wtxid: string; spend: SignetScriptSpend | null}>;

export type BrowserSignetScriptDiscovery = Readonly<{
  network: PublicNetwork;
  chain: SignetChain;
  script_pubkey: string;
  start_height: string;
  tip_height: string;
  tip_hash: string;
  matches: readonly SignetScriptMatch[];
  mempool_status: "unknown";
  utxo_status: "unknown";
  funds_authorized: false;
}>;

export type BrowserSignetOutpoint = Readonly<{
  network: PublicNetwork;
  chain: SignetChain;
  tip_hash: string;
  tip_height: string;
  output: SignetScriptMatch;
  utxo_status: "unknown";
  mempool_status: "unknown";
  funds_authorized: false;
}>;

type SignetUtxoHint = Readonly<{amount_sat: string; script_pubkey: string; confirmations: string; coinbase: boolean}>;
export type SignetOutpointHint = Readonly<{
  endpoint: string;
  txid: string;
  vout: string;
  tip_hash: string;
  tip_height: string;
  chain_utxo: SignetUtxoHint | null;
  mempool_utxo: SignetUtxoHint | null;
  spending_txid: string | null;
  funds_authorized: false;
  broadcast_authorized: false;
} & (
  {source: "signet_core_outpoint_hint"; mempool_sequence: string} |
  {source: "signet_public_outpoint_hint"; mempool_sequence: null}
)>;

export type SignetSignedFundingRequest = Readonly<{
  raw: string; txid: string; wtxid: string; vsize: string; fee_sat: string;
}>;
export type SignetFundingPreflightRequest = SignetSignedFundingRequest & Readonly<{blocks: string}>;
export type SignetSignedRefundRequest = SignetSignedFundingRequest & Readonly<{refund_locktime: string}>;

export type SignetFundingBroadcastScope = Readonly<Omit<SignetSignedFundingRequest, "raw"> & {
  endpoint: string; chain: SignetChain; tip_hash: string; tip_height: string;
}>;
export type SignetFundingDisclosure = SignetFundingBroadcastScope & Readonly<{blocks: string}>;
export type SignetRefundBroadcastScope = SignetFundingBroadcastScope & Readonly<{refund_locktime: string}>;
export type SignetRefundDisclosure = SignetRefundBroadcastScope & Readonly<{blocks: string}>;

const submissionSources = {
  funding_cancel: {preflight: "signet_core_funding_cancel_policy_hint", broadcast: "signet_core_funding_cancel_submission"},
  funding: {preflight: "signet_core_policy_hint", broadcast: "signet_core_funding_submission"},
  refund: {preflight: "signet_core_refund_policy_hint", broadcast: "signet_core_refund_submission"},
  redeem: {preflight: "signet_core_redeem_policy_hint", broadcast: "signet_core_redeem_submission"},
} as const;
type SubmissionKind = keyof typeof submissionSources;
type SubmissionSource<K extends SubmissionKind, O extends "preflight" | "broadcast"> = typeof submissionSources[K][O] |
  `signet_public_${K}_${O extends "preflight" ? "policy_hint" : "submission"}`;
type BroadcastOutcome<K extends SubmissionKind> = Readonly<Omit<SignetFundingBroadcastScope, "chain"> & {
  source: SubmissionSource<K, "broadcast"> | `signet_electrum_${K}_submission`; funds_authorized: false; broadcast_authorized: false;
} & (
  {state: "accepted" | "unknown"} |
  {state: "rejected"; reason: "policy"} |
  {state: "rejected"; reason: "node"; code: number}
)>;

type PreflightHint<K extends SubmissionKind> = Readonly<{
  source: SubmissionSource<K, "preflight">; endpoint: string; txid: string; wtxid: string; vsize: string; fee_sat: string;
  tip_hash: string; tip_height: string; requested_blocks: string;
  estimate: Readonly<{blocks: string; sat_per_kvb: string}> | null;
  mempool_acceptance: "allowed" | "rejected"; funds_authorized: false; broadcast_authorized: false;
}>;
export type SignetFundingBroadcastOutcome = BroadcastOutcome<"funding">;
export type SignetFundingPreflightHint = PreflightHint<"funding">;
export type SignetFundingCancelBroadcastOutcome = BroadcastOutcome<"funding_cancel">;
export type SignetFundingCancelPreflightHint = PreflightHint<"funding_cancel">;
export type SignetRefundBroadcastOutcome = BroadcastOutcome<"refund">;
export type SignetRefundPreflightHint = PreflightHint<"refund">;
export type SignetRedeemBroadcastOutcome = BroadcastOutcome<"redeem">;
export type SignetRedeemPreflightHint = PreflightHint<"redeem">;
type SignetMempoolHint<K extends SubmissionKind> = Readonly<{
  endpoint: string; txid: string; wtxid: string | null;
  tip_hash: string; tip_height: string;
  funds_authorized: false; broadcast_authorized: false;
} & (
  {source: `signet_core_${K}_mempool_hint`; mempool_sequence: string} |
  {source: `signet_public_${K}_mempool_hint`; mempool_sequence: null}
)>;
export type SignetFundingMempoolHint = SignetMempoolHint<"funding">;
export type SignetFundingCancelMempoolHint = SignetMempoolHint<"funding_cancel">;
export type SignetRefundMempoolHint = SignetMempoolHint<"refund">;
export type SignetRedeemMempoolHint = SignetMempoolHint<"redeem">;
type PackageKind = "refund" | "funding" | "funding_cancel";
type SignetPackageHint<K extends PackageKind> = Readonly<{
  source: `signet_core_${K}_package_hint`; endpoint: string; txid: string; wtxid: string;
  tip_hash: string; tip_height: string; node_version: string; rbf: "always" | "unknown"; mempool_sequence: string;
  base_fee_sat: string; base_vsize: string; package_fee_sat: string; package_vsize: string; package_count: string;
  modified_package_fee_sat: string; replacement_fee_floor_sat: string;
  funds_authorized: false; broadcast_authorized: false; secret_exposure_authorized: false;
}>;
export type SignetRefundPackageHint = SignetPackageHint<"refund">;
export type SignetFundingPackageHint = SignetPackageHint<"funding">;
export type SignetFundingCancelPackageHint = SignetPackageHint<"funding_cancel">;

export type SignetIsolationLocator = Readonly<{
  root_height: string;
  root_vout: string;
  outpoint_txid: string;
  outpoint_vout: string;
  ancestry: readonly Readonly<{height: string; txid: string; next_vout: string}>[];
}>;

export type SignetIsolationPolicy = Readonly<{intended_min_depth: string; opposite_min_depth: string}>;

export type SignetIsolationProof = Readonly<{
  format: "purity-signet-input-isolation-v1";
  network: PublicNetwork;
  intended_chain: SignetChain;
  opposite_chain: SignetChain;
  intended_tip: string;
  opposite_tip: string;
  root_height: string;
  intended_root_block: string;
  opposite_root_block: string;
  root_txid: string;
  opposite_coinbase_txid: string;
  outpoint_txid: string;
  outpoint_vout: string;
  creation_height: string;
  creation_block: string;
  amount_sat: string;
  script_pubkey: string;
  utxo_status: "unknown";
  mempool_status: "unknown";
  funds_authorized: false;
}>;

export type SignetNativeInputIsolation = {
  [Symbol.dispose](): void;
  finish(now: string): string;
  free(): void;
};
export type SignetFundingIsolationReviewHandle = {
  [Symbol.dispose](): void;
  request_id(): string;
  add_input(proof: SignetNativeInputIsolation | null | undefined, now: string): void;
  finish(now: string): string;
  free(): void;
};
export type SignetFundingIsolationReviewConstructor = {
  new (request: string, now: string): SignetFundingIsolationReviewHandle;
  prototype: SignetFundingIsolationReviewHandle;
};
type IsolationTip = Readonly<{tip_hash: string; height: string; segment_work: string; mtp: string}>;
export type SignetNativeInputIsolationSummary = Readonly<{
  format: "purity-signet-native-input-isolation-v1"; network: PublicNetwork; request_id: string;
  proof: SignetIsolationProof;
  policy: Readonly<SignetIsolationPolicy & {intended_max_age_seconds: string; opposite_max_age_seconds: string}>;
  tips: Readonly<{intended: IsolationTip; opposite: IsolationTip}>;
  observed_at_utc: string; checked_at_utc: string; expires_at_utc: string;
  source_authenticated: false; history_completeness_proved: false; signing_authorized: false;
  funds_authorized: false; broadcast_authorized: false; secret_exposure_authorized: false;
  recovery_reactivated: false; inventory_release_authorized: false; receipt_authorized: false;
}>;
type IsolationMaterial = {
  path: SignetPath; otherPath: SignetPath; request: string; now: string;
  rootHeight: string; outpoint: string; index: string; creationHeight: string;
};
type IndexedTransaction = Awaited<ReturnType<typeof readElectrumIndexedTransaction>>;
type IndexedIsolationTransaction = Omit<IndexedTransaction, "block_hash">;
type ElectrumOutpointContents = {amount_sat: string; script_pubkey: string; coinbase: boolean; inputs: {txid: string; vout: string}[]};
type CachedIsolation = {
  opposite: BrowserSignetReader;
  intendedTipHash: string; oppositeTipHash: string;
  positions: SignetIndexedPosition[]; creation: SignetIndexedPosition; oppositeRoot: SignetIndexedPosition;
  intendedCoinbase: IndexedIsolationTransaction; oppositeCoinbase: IndexedIsolationTransaction;
  ancestry: (IndexedIsolationTransaction & {height: string; next_vout: string})[];
  hexLength: number;
};
type ConfirmedScriptHistory = {
  transactions: (Omit<Awaited<ReturnType<typeof readElectrumScriptHistory>>[number], "height"> & {height: string})[];
  discovery: BrowserSignetScriptDiscovery;
};
const maxIsolationHexLength = 32_000_000;

export type BrowserSignetConfig = Readonly<{
  endpoints?: readonly string[];
  chain: SignetChain;
  max_tip_age_seconds: string;
  timeout_ms?: number;
  electrum?: boolean;
  demo_evidence_cache?: boolean;
  demo_trust_electrum?: boolean;
}>;

type SignetScan = {
  load_electrum_history?(observations: string): void;
  finish(now: string): string;
  free(): void;
  confirmed_spend?(txid: string, vout: string, wtxid: string, raw: string, now: string): SignetConfirmedSpendProof;
};

export type SignetConfirmedSpendProof = {
  [Symbol.dispose](): void;
  finish(now: string): string;
  review_contract(context: string, actor: string, binding: string, now: string): string;
  review_history(request: string, now: string): SignetHistoryProof;
  free(): void;
};
export type SignetHistoryProof = {
  [Symbol.dispose](): void;
  add_path(path: SignetPath): void;
  add_indexed_spender(hash: string, raw: string): void;
  finish(now: string): string;
  free(): void;
};
export type SignetConfirmedSpendSummary = Readonly<{
  format: "purity-signet-confirmed-spend-v1"; network: PublicNetwork; chain: SignetChain;
  script_pubkey: string; start_height: string; funding_txid: string; funding_wtxid: string; funding_vout: string;
  amount_sat: string; creation_height: string; creation_block_hash: string; funding_confirmations: string;
  spend_txid: string; spend_wtxid: string; spend_height: string; spend_block_hash: string; spend_confirmations: string;
  spend_chainwork_delta: string; parent_mtp: string; tip_hash: string; tip_height: string; tip_chainwork: string;
  observed_at_utc: string; checked_at_utc: string; expires_at_utc: string; spend_semantics: "unchecked";
  funds_authorized: false; broadcast_authorized: false; secret_exposure_authorized: false;
  recovery_reactivated: false; inventory_release_authorized: false; receipt_authorized: false;
}>;

type SignetPath = {
  tip?(): string;
  work_from(height: string): string;
  parent_mtp?(height: string): string;
  verified_block_hash(height: string): string;
  verify_inclusion?(height: string, raw: string, merkle?: string): string;
  add_electrum_positions?(positions: string): void;
  add_electrum_block_time?(height: string, blockHash: string, parentMtp: string, blockMtp: string): void;
  verify_input_isolation(opposite: SignetPath, now: string, request: string): string;
  review_input_isolation?(opposite: SignetPath, observed: string, now: string, request: string): SignetNativeInputIsolation;
  start_script_scan(script: string, height: string, maxAge: string, observedAt?: string): SignetScan;
  fork(): SignetPath;
  review_history?(txid: string, vout: string, request: string, observed: string, now: string, age: string): SignetHistoryProof;
  free(): void;
};

export type SignetVerifier = {
  BrowserSignetHeaderPath: {prototype: SignetPath;
    from_electrum_headers?(chain: string, headers: string): SignetPath;
    from_electrum_window?(chain: string, height: string, headers: string): SignetPath;
    from_mainnet_window?(chain: string, height: string, headers: string): SignetPath};
  mainnet_header_height?(chain: string): string;
  add_mainnet_headers?(chain: string, start: string, headers: string): void;
  mainnet_header_window?(chain: string, height: string, count: number): string;
  BrowserSignetFundingIsolationReview?: SignetFundingIsolationReviewConstructor;
  signet_funding_mempool_wtxid?(raw: string, txid: string): string;
  inspect_electrum_script_history?(script: string, start: string, tip: string, transactions: string): string;
  inspect_electrum_coinbase_height?(raw: string): number | undefined;
  inspect_electrum_spend_output?(raw: string, vout: string, previousTxid: string, previousVout: string): string;
  inspect_electrum_outpoint?(raw: string, txid: string, vout: string): string;
  assess_signet_swap_reveal?(context: string, request: string, first: SignetScan, second: SignetScan): string;
};
export type SignetRevealAssessment = SwapRevealAssessment & Readonly<{
  format: "purity-signet-reveal-review-v1";
  network: PublicNetwork;
}>;
type Candidate = {path: SignetPath; tip: NativeTip; headers: string; positions: Map<string, string>};
type Read = {signal: AbortSignal; check(): void};

const CHECKPOINT = BigInt(forkHeight - 1);
const MAX_HEIGHT = CHECKPOINT + 20000n;
const MAX_EVIDENCE_BYTES = 64 * 1024 * 1024;
const electrumHeaderEvidence = "purity-signet-electrum-header-evidence-v1";
const electrumWindowEvidence = "purity-signet-electrum-window-evidence-v1";
const signetWindowDepth = 11n;
const maxHeaderPage = 2016;
// A retained mainnet window must reach a block that is still on the chain after a reorganization.
const mainnetWindow = 144;
// Windows start on a multiple of the stored header chunk, so that windows at later tips share chunks.
const mainnetWindowStep = 64;
const windowHex = mainnet ? new RegExp(`^(?:[0-9a-f]{160}){1,${mainnetWindow}}$`) : /^[0-9a-f]{1920}$/;
const maxElectrumPositions = 1024;
const evidenceAuthority = Object.freeze({source_authenticated: false, funds_authorized: false, broadcast_authorized: false,
  secret_exposure_authorized: false, recovery_reactivated: false, inventory_release_authorized: false, receipt_authorized: false} as const);
const authorityFields = Object.keys(evidenceAuthority).sort().join();

function orderedPositions(positions: ReadonlyMap<string, string>): SignetIndexedPosition[] {
  return [...positions].sort(([a], [b]) => Number(a) - Number(b)).map(([height, block_hash]) => ({height, block_hash}));
}

function windowPath(verifier: SignetVerifier, chain: string, height: string, headers: string): SignetPath | undefined {
  const Constructor = verifier.BrowserSignetHeaderPath;
  return mainnet ? Constructor.from_mainnet_window?.(chain, height, headers) : Constructor.from_electrum_window?.(chain, height, headers);
}

/** Brings the verifier's authenticated headers to the service tip and returns the window that ends there. */
async function syncMainnetHeaders(chain: SignetChain, verifier: SignetVerifier, signal: AbortSignal, fetcher: typeof fetch) {
  const {mainnet_header_height: known, add_mainnet_headers: add, mainnet_header_window: window} = verifier;
  if (!known || !add || !window) throw Error("mainnet header verifier is unavailable");
  const from = (blocks: number) => Math.max(forkHeight, Number(known(chain)) + 1 - blocks);
  // The overlap reaches the last shared block after a reorganization.
  let start = from(mainnetWindow), retried = false;
  for (;;) {
    const page = await readElectrumHeaderPage(chain, start, maxHeaderPage, signal, fetcher);
    try { add(chain, String(start), page.headers_hex); } catch (error) {
      if (retried || start === from(maxHeaderPage - mainnetWindow)) throw error;
      retried = true; start = from(maxHeaderPage - mainnetWindow);
      continue;
    }
    if (page.end >= page.height) {
      const oldest = Math.max(0, page.height + 1 - mainnetWindow - forkHeight);
      const first = forkHeight + Math.ceil(oldest / mainnetWindowStep) * mainnetWindowStep;
      return {activation_block_hash: page.activation_block_hash, height: String(page.height),
        tip_hash: page.tip_hash, headers_hex: window(chain, String(page.height), page.height + 1 - first)};
    }
    start = page.end + 1;
  }
}

/** Retained mainnet evidence opens only against authenticated headers, which a page load discards. */
export async function authenticateRetainedHeaders(raw: string, verifier: SignetVerifier, signal: AbortSignal): Promise<void> {
  const {tip, headers_hex} = JSON.parse(raw).header;
  if (Number(verifier.mainnet_header_height?.(tip.chain)) < Number(tip.height) - headers_hex.length / 160)
    await syncMainnetHeaders(tip.chain, verifier, signal, fetch);
}

function proveInclusion(path: SignetPath, height: string, row: Readonly<{txid: string; tx_hex: string; merkle?: MerkleProof}>): void {
  if (mainnet && path.verify_inclusion?.(height, row.tx_hex, JSON.stringify(row.merkle)) !== row.txid)
    throw Error("Electrum transaction is not in the authenticated block");
}

function addElectrumPositions(candidate: Candidate, rows: readonly SignetIndexedPosition[]): void {
  const added = new Map<string, string>();
  for (const {height, block_hash} of rows) {
    const at = uint(height);
    if (at <= CHECKPOINT || at > uint(candidate.tip.height)) throw Error("Signet block position outside the selected tip");
    if (mainnet || at === CHECKPOINT + 1n || uint(candidate.tip.height) - at <= signetWindowDepth) {
      if (candidate.path.verified_block_hash(height) !== block_hash) throw Error("Electrum block position differs from the selected tip");
      continue;
    }
    const previous = added.get(height) ?? candidate.positions.get(height);
    if (previous === undefined) added.set(height, block_hash);
    else if (previous !== block_hash) throw Error("conflicting Electrum block position at the selected tip");
  }
  if (!added.size) return;
  if (!candidate.path.add_electrum_positions || candidate.positions.size + added.size > maxElectrumPositions)
    throw Error("Electrum block positions exceed the selected snapshot capacity");
  candidate.path.add_electrum_positions(canonicalJson(orderedPositions(added)));
  for (const [height, block] of added) candidate.positions.set(height, block);
}

function evidence(raw: string, format: string, names: string): Record<string, unknown> {
  if (typeof raw !== "string" || raw.length > MAX_EVIDENCE_BYTES || new TextEncoder().encode(raw).length > MAX_EVIDENCE_BYTES)
    throw Error("Signet evidence exceeds its byte budget");
  const parsed = JSON.parse(raw), value = fields(parsed, (names + "," + authorityFields).split(",").sort().join());
  if (value.format !== format || canonicalJson(parsed) !== raw || Object.keys(evidenceAuthority).some(k => value[k] !== false))
    throw Error("invalid or noncanonical Signet evidence");
  return value;
}

function electrumDiscovery(path: SignetPath, tip: NativeTip, script: string, start: string, rows: readonly unknown[],
  project: NonNullable<SignetVerifier["inspect_electrum_script_history"]>, candidate?: Candidate,
): BrowserSignetScriptDiscovery {
  const indexed = candidate ? JSON.parse(project(script, start, tip.height, JSON.stringify(rows))) as SignetScriptMatch[] : undefined;
  const positions: SignetIndexedPosition[] = [];
  for (const value of rows) {
    const row = fields(value, mainnet ? "block_hash,height,merkle,tx_hex,txid" : "block_hash,height,tx_hex,txid");
    if (uint(row.height) < uint(start) || uint(row.height) > uint(tip.height))
      throw Error("Electrum history block differs from the selected Signet snapshot");
    positions.push({height: String(row.height), block_hash: hash(row.block_hash)});
  }
  if (candidate) addElectrumPositions(candidate, positions);
  for (const {height, block_hash} of positions) if (block_hash !== path.verified_block_hash(height))
    throw Error("Electrum history block differs from the selected Signet snapshot");
  for (const row of rows as (Parameters<typeof proveInclusion>[2] & {height: string})[]) proveInclusion(path, row.height, row);
  const matches: SignetScriptMatch[] = indexed ?? JSON.parse(project(script, start, tip.height, JSON.stringify(rows)));
  for (const match of matches) {Object.freeze(match.spend); Object.freeze(match);}
  return Object.freeze({network: publicNetwork, chain: tip.chain, script_pubkey: script,
    start_height: start, tip_height: tip.height, tip_hash: tip.tip_hash, matches: Object.freeze(matches),
    mempool_status: "unknown", utxo_status: "unknown", funds_authorized: false});
}

export type SignetHeaderEvidenceInspection = Readonly<typeof evidenceAuthority & {
  format: "purity-signet-header-evidence-inspection-v1"; tip: NativeTip; observed_at_utc: string; expires_at_utc: string;
}>;
export type SignetScriptEvidenceInspection = Readonly<typeof evidenceAuthority & {
  format: "purity-signet-script-evidence-inspection-v1"; header: SignetHeaderEvidenceInspection;
  script_pubkey: string; start_height: string; discovery: BrowserSignetScriptDiscovery; start_block_hash: string;
}>;
export type SignetEvidenceRetention = (canonicalEvidence: string, signal: AbortSignal) => void | Promise<void>;

function withEvidencePath<T>(raw: string, verifier: SignetVerifier, consume: (path: SignetPath, inspection: SignetHeaderEvidenceInspection) => T): T {
  if (typeof raw !== "string" || raw.length > MAX_EVIDENCE_BYTES) throw Error("Signet evidence exceeds its byte budget");
  const parsed = JSON.parse(raw), format = parsed?.format;
  const window = format === electrumWindowEvidence;
  if (!window && format !== electrumHeaderEvidence) throw Error("Signet chain review accepts only retained Electrum evidence");
  const hasPositions = window && Object.hasOwn(parsed, "positions");
  const value = evidence(raw, format, `format,headers_hex,max_tip_age_seconds,observed_at_utc,tip${hasPositions ? ",positions" : ""}`);
  const tip = fields(value.tip, "chain,checkpoint_height,height,mtp,network,segment_work,tip_hash");
  if (tip.network !== publicNetwork || !["bitcoin", "purity"].includes(String(tip.chain)) ||
      uint(tip.checkpoint_height) !== CHECKPOINT || uint(tip.height) <= CHECKPOINT || uint(tip.height) > (window ? 0xffffffffn : MAX_HEIGHT) ||
      typeof value.headers_hex !== "string" || (window ? !windowHex.test(value.headers_hex) : value.headers_hex.length !== (Number(tip.height) - Number(CHECKPOINT)) * 160))
    throw Error("invalid Signet header evidence identity");
  const observed = uint(value.observed_at_utc), age = uint(value.max_tip_age_seconds), mtp = uint(tip.mtp);
  const expiry = mtp + age;
  if (age === 0n || observed < mtp || observed > expiry || observed + age > 0xffffffffffffffffn || expiry > 0xffffffffffffffffn)
    throw Error("invalid Signet evidence observation window");
  const Constructor = verifier.BrowserSignetHeaderPath;
  const path = window ? windowPath(verifier, String(tip.chain), String(tip.height), value.headers_hex) :
    Constructor.from_electrum_headers?.(String(tip.chain), value.headers_hex);
  if (!path) throw Error("Electrum header decoder is unavailable");
  try {
    if (hasPositions) {
      if (!path.add_electrum_positions || !Array.isArray(value.positions) || !value.positions.length || value.positions.length > maxElectrumPositions)
        throw Error("invalid retained Electrum block positions");
      path.add_electrum_positions(canonicalJson(value.positions));
    }
    if (!path.tip || canonicalJson(JSON.parse(path.tip())) !== canonicalJson(tip)) throw Error("Signet evidence tip differs from the recorded Electrum snapshot");
    const inspection = Object.freeze({...evidenceAuthority, format: "purity-signet-header-evidence-inspection-v1" as const,
      tip: Object.freeze({...tip}) as NativeTip, observed_at_utc: observed.toString(), expires_at_utc: expiry.toString()});
    return consume(path, inspection);
  } finally { path.free(); }
}

export function inspectSignetHeaderEvidence(raw: string, verifier: SignetVerifier): SignetHeaderEvidenceInspection {
  return withEvidencePath(raw, verifier, (_path, inspection) => inspection);
}

export function inspectSignetScriptEvidence(raw: string, verifier: SignetVerifier): SignetScriptEvidenceInspection {
  if (typeof raw !== "string" || raw.length > MAX_EVIDENCE_BYTES) throw Error("Signet evidence exceeds its byte budget");
  if (JSON.parse(raw)?.format !== "purity-signet-electrum-script-evidence-v1")
    throw Error("Signet chain review accepts only retained Electrum evidence");
  const value = evidence(raw, "purity-signet-electrum-script-evidence-v1", "discovery,format,header,script_pubkey,start_block_hash,start_height,transactions");
  if (!Array.isArray(value.transactions) || value.transactions.length > 256 || typeof value.script_pubkey !== "string" ||
      !/^(?:[0-9a-f]{2})+$/.test(value.script_pubkey) || !verifier.inspect_electrum_script_history ||
      ![electrumHeaderEvidence, electrumWindowEvidence].includes((value.header as {format: string} | null)?.format ?? ""))
    throw Error("invalid retained Electrum script history");
  return withEvidencePath(canonicalJson(value.header), verifier, (path, header) => {
    const start = uint(value.start_height).toString(), script = value.script_pubkey as string;
    if (uint(start) <= CHECKPOINT || uint(start) > uint(header.tip.height) || value.start_block_hash !== path.verified_block_hash(start))
      throw Error("invalid retained Electrum history start");
    const discovery = electrumDiscovery(path, header.tip, script, start, value.transactions as unknown[], verifier.inspect_electrum_script_history!);
    if (canonicalJson(discovery) !== canonicalJson(value.discovery)) throw Error("Electrum script history summary differs");
    return Object.freeze({...evidenceAuthority, format: "purity-signet-script-evidence-inspection-v1" as const, header,
      script_pubkey: script, start_height: start, start_block_hash: hash(value.start_block_hash), discovery});
  });
}

export type SignetHistoryEvidence = Readonly<{
  observations: readonly Readonly<{evidence_json: string; observed_at_utc: string}>[];
  prior_reorg_depth: string; observation_fault: boolean; unanchored_spend_count: string;
}>;
export type SignetHistorySummary = Readonly<typeof evidenceAuthority & {
  format: "purity-signet-history-review-v1"; network: PublicNetwork; chain: SignetChain;
  funding_txid: string; funding_vout: string; request_id: string; tip_hash: string; tip_height: string; tip_segment_work: string;
  prior_tip_count: string; timeline_count: string; anchor_count: string; path_count: string; block_count: string;
  path_reorg_depth: string; prior_reorg_depth: string; conservative_reorg_depth: string;
  observation_fault: boolean; unanchored_spend_count: string; observed_at_utc: string; checked_at_utc: string; expires_at_utc: string;
  anchors: readonly Readonly<{spending_txid: string; spending_wtxid: string; spending_block: string; spending_height: string;
    tip: Readonly<{tip_hash: string; tip_height: string; segment_work: string; observed_at_utc: string}>; orphaned_from_current: boolean}>[];
  declared_proofs_complete: true; history_completeness_proved: false;
}>;

export function reviewSignetEvidenceHistory(
  currentRaw: string, point: Readonly<{txid: string; vout: string}>, history: SignetHistoryEvidence,
  verifier: SignetVerifier, now: string,
): SignetHistorySummary {
  const review = openSignetEvidenceHistory(currentRaw, point, history, verifier, now);
  try { return review.summary; } finally { review.proof.free(); }
}

export async function withSignetEvidenceHistory<T>(
  currentRaw: string, point: Readonly<{txid: string; vout: string}>, history: SignetHistoryEvidence,
  verifier: SignetVerifier, now: () => string,
  consume: (proof: SignetHistoryProof, summary: SignetHistorySummary, signal: AbortSignal) => T | Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const lifetime = new AbortController(), stop = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
  const started = performance.now(), timer = setTimeout(() => lifetime.abort(), 30_000);
  let last: bigint | undefined, deadline: bigint | undefined;
  let review: ReturnType<typeof openSignetEvidenceHistory> | undefined;
  const clock = () => {
    if (stop.aborted || performance.now() - started >= 30_000) throw Error("Signet history cancelled or timed out");
    const at = uint(now());
    if (last !== undefined && at < last || deadline !== undefined && at >= deadline)
      throw Error("Signet history clock moved backwards or timed out");
    if (deadline === undefined) {
      deadline = at + 30n;
      if (deadline > 0xffffffffffffffffn) throw Error("Signet history deadline overflow");
    }
    last = at; return at.toString();
  };
  try {
    review = openSignetEvidenceHistory(currentRaw, point, history, verifier, clock());
    const borrowed = review;
    const result = await waitForRequest(Promise.resolve().then(() => {
      borrowed.proof.finish(clock());
      return consume(borrowed.proof, borrowed.summary, stop);
    }), stop);
    borrowed.proof.finish(clock());
    return result;
  } finally {
    clearTimeout(timer); lifetime.abort(); review?.proof.free();
  }
}

function openSignetEvidenceHistory(
  currentRaw: string, point: Readonly<{txid: string; vout: string}>, history: SignetHistoryEvidence,
  verifier: SignetVerifier, now: string,
): {proof: SignetHistoryProof; summary: SignetHistorySummary} {
  const input = fields(point, "txid,vout"), txid = hash(input.txid), index = vout(input.vout);
  const h = fields(history, "observation_fault,observations,prior_reorg_depth,unanchored_spend_count");
  if (!Array.isArray(h.observations) || h.observations.length > 256 ||
      typeof h.observation_fault !== "boolean" || uint(h.prior_reorg_depth) > 0xffffffffn || uint(h.unanchored_spend_count) > 0xffffffffn)
    throw Error("incomplete Signet history evidence");
  const cache = new Map<string, {value: {header: {format: string; max_tip_age_seconds: string; headers_hex?: string; positions?: readonly SignetIndexedPosition[]};
    transactions?: {txid: string; height: string; block_hash: string; tx_hex: string}[]}; inspection: SignetScriptEvidenceInspection}>();
  let budget = 0;
  const checked = (raw: string) => {
    let item = cache.get(raw);
    if (!item) {
      if (typeof raw !== "string" || raw.length > MAX_EVIDENCE_BYTES || (budget += new TextEncoder().encode(raw).length) > MAX_EVIDENCE_BYTES)
        throw Error("Signet history evidence exceeds its byte budget");
      item = {value: JSON.parse(raw), inspection: inspectSignetScriptEvidence(raw, verifier)}; cache.set(raw, item);
    }
    return item;
  };
  const current = checked(currentRaw), currentTip = current.inspection.header.tip;
  const observations = [...h.observations, {evidence_json: currentRaw, observed_at_utc: current.inspection.header.observed_at_utc}];
  const paths = new Map<string, {tip: NativeTip; header: string; coverage: number}>();
  for (const observation of observations) {
    const item = checked(fields(observation, "evidence_json,observed_at_utc").evidence_json as string);
    const {tip} = item.inspection.header;
    let header = canonicalJson(item.value.header);
    const coverage = item.value.header.format === electrumWindowEvidence ? 0 : 1;
    const prior = paths.get(tip.tip_hash);
    if (prior) {
      const priorWork = BigInt("0x" + prior.tip.segment_work), newWork = BigInt("0x" + tip.segment_work);
      const sameWorkKind = (prior.coverage === 0) === (coverage === 0);
      const exactWork = prior.coverage > 0 ? priorWork : newWork, minimumWork = prior.coverage === 0 ? priorWork : newWork;
      if (prior.tip.height !== tip.height || prior.tip.mtp !== tip.mtp || (sameWorkKind ? priorWork !== newWork : exactWork < minimumWork))
        throw Error("inconsistent Signet evidence at the same tip");
      if (prior.coverage === 0 && coverage === 0) {
        const older = JSON.parse(prior.header), latest = item.value.header;
        if (older.headers_hex !== latest.headers_hex) throw Error("inconsistent Electrum window at the same tip");
        const points = new Map<string, string>();
        for (const {height, block_hash} of [...(older.positions ?? []), ...(latest.positions ?? [])] as SignetIndexedPosition[]) {
          if (points.has(height) && points.get(height) !== block_hash) throw Error("conflicting retained Electrum block position");
          points.set(height, block_hash);
        }
        if (points.size > maxElectrumPositions) throw Error("retained Electrum block positions exceed their limit");
        if (points.size) header = canonicalJson({...latest, positions: orderedPositions(points)});
      }
    }
    if (!prior || prior.coverage <= coverage) paths.set(tip.tip_hash, {tip, header, coverage});
  }
  const prior = new Map<string, {tip_hash: string; tip_height: string; segment_work: string; observed_at_utc: string}>();
  const timeline: {tip_hash: string; tip_height: string; segment_work: string; observed_at_utc: string}[] = [];
  const indexedSpenders = new Map<string, string>();
  const anchors: {spending_txid: string; spending_block: string; spending_height: string; tip: typeof timeline[number]}[] = [];
  const witnesses: string[] = [], anchorIds = new Set<string>();
  let last = 0n;
  for (const observation of observations) {
    const o = fields(observation, "evidence_json,observed_at_utc"), at = uint(o.observed_at_utc);
    const item = checked(o.evidence_json as string), old = item.inspection, tip = old.header.tip;
    if (tip.chain !== currentTip.chain || old.script_pubkey !== current.inspection.script_pubkey || old.start_height !== current.inspection.start_height ||
        at < last || at < uint(old.header.observed_at_utc) || at > uint(current.inspection.header.observed_at_utc))
      throw Error("Signet history evidence context or observation order mismatch");
    last = at;
    const meta = {tip_hash: tip.tip_hash, tip_height: tip.height, segment_work: paths.get(tip.tip_hash)!.tip.segment_work, observed_at_utc: at.toString()};
    const key = canonicalJson(meta);
    if (!prior.has(key)) prior.set(key, meta);
    if (!timeline.length || canonicalJson(timeline.at(-1)) !== key) timeline.push(meta);
    if (prior.size > 256 || timeline.length > 256) throw Error("Signet history timeline limit reached");
    const match = old.discovery.matches.find(m => m.txid === txid && m.vout === index);
    if (!match?.spend) continue;
    const spend = match.spend;
    const anchor = {spending_txid: spend.txid, spending_block: spend.block_hash, spending_height: spend.height, tip: meta};
    const id = canonicalJson(anchor);
    if (anchorIds.has(id)) continue;
    anchorIds.add(id); anchors.push(anchor); witnesses.push(spend.wtxid);
    const raw = item.value.transactions?.find(row => row.txid === spend.txid && row.height === spend.height && row.block_hash === spend.block_hash)?.tx_hex;
    if (typeof raw !== "string" || indexedSpenders.has(spend.block_hash) && indexedSpenders.get(spend.block_hash) !== raw)
      throw Error("missing or conflicting indexed Signet spender");
    indexedSpenders.set(spend.block_hash, raw);
  }
  const request = {prior_tips: [...prior.values()], timeline, anchors, prior_reorg_depth: h.prior_reorg_depth,
    observation_fault: h.observation_fault, unanchored_spend_count: h.unanchored_spend_count};
  return withEvidencePath(canonicalJson(current.value.header), verifier, (path, header) => {
    if (!path.review_history) throw Error("Signet Native history capability unavailable");
    const review = path.review_history(txid, index, canonicalJson(request), header.observed_at_utc,
      uint(now).toString(), String(current.value.header.max_tip_age_seconds));
    try {
      for (const {header} of paths.values()) withEvidencePath(header, verifier, old => review.add_path(old));
      for (const [id, raw] of indexedSpenders) {
        if (!review.add_indexed_spender) throw Error("Electrum history capability unavailable");
        review.add_indexed_spender(id, raw);
      }
      const anchorBlockCount = indexedSpenders.size;
      const names = "anchor_count,anchors,block_count,broadcast_authorized,chain,checked_at_utc,conservative_reorg_depth,declared_proofs_complete,expires_at_utc,format,funding_txid,funding_vout,funds_authorized,history_completeness_proved,inventory_release_authorized,network,observation_fault,observed_at_utc,path_count,path_reorg_depth,prior_reorg_depth,prior_tip_count,receipt_authorized,recovery_reactivated,request_id,secret_exposure_authorized,source_authenticated,timeline_count,tip_hash,tip_height,tip_segment_work,unanchored_spend_count";
      const summary = fields(JSON.parse(review.finish(now)), names);
      if (summary.format !== "purity-signet-history-review-v1" || summary.network !== publicNetwork || summary.chain !== currentTip.chain ||
          summary.funding_txid !== txid || summary.funding_vout !== index || summary.tip_hash !== currentTip.tip_hash ||
          summary.tip_height !== currentTip.height || summary.tip_segment_work !== currentTip.segment_work ||
          summary.observed_at_utc !== header.observed_at_utc || summary.checked_at_utc !== now || summary.expires_at_utc !== header.expires_at_utc ||
          summary.prior_tip_count !== String(prior.size) || summary.timeline_count !== String(timeline.length) || summary.path_count !== String(paths.size) ||
          summary.anchor_count !== String(anchors.length) || summary.block_count !== String(anchorBlockCount) || summary.declared_proofs_complete !== true ||
          summary.history_completeness_proved !== false || summary.prior_reorg_depth !== h.prior_reorg_depth || summary.observation_fault !== h.observation_fault ||
          summary.unanchored_spend_count !== h.unanchored_spend_count || Object.keys(evidenceAuthority).some(k => summary[k] !== false) ||
          !Array.isArray(summary.anchors) || summary.anchors.length !== anchors.length)
        throw Error("Signet history evidence summary binding mismatch");
      hash(summary.request_id);
      const depth = uint(summary.path_reorg_depth), floor = uint(summary.conservative_reorg_depth);
      if (depth > 0xffffffffn || floor > 0xffffffffn || floor < depth || floor < uint(h.prior_reorg_depth) ||
          (h.observation_fault || uint(h.unanchored_spend_count) > 0n || anchorBlockCount > 1) && floor < 1n)
        throw Error("Signet history evidence risk floor mismatch");
      for (const [i, a] of summary.anchors.entries()) {
        fields(a, "orphaned_from_current,spending_block,spending_height,spending_txid,spending_wtxid,tip");
        fields(a.tip, "observed_at_utc,segment_work,tip_hash,tip_height");
        const expected = anchors[i], orphaned = uint(expected.spending_height) > uint(currentTip.height) || path.verified_block_hash(expected.spending_height) !== expected.spending_block;
        if (a.spending_txid !== expected.spending_txid || a.spending_block !== expected.spending_block || a.spending_height !== expected.spending_height ||
            a.spending_wtxid !== witnesses[i] || a.orphaned_from_current !== orphaned || canonicalJson(a.tip) !== canonicalJson(expected.tip))
          throw Error("Signet history evidence anchor binding mismatch");
        Object.freeze(a.tip); Object.freeze(a);
      }
      Object.freeze(summary.anchors); return {proof: review, summary: Object.freeze(summary) as SignetHistorySummary};
    } catch (error) { review.free(); throw error; }
  });
}

function fields(value: unknown, names: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== names) throw Error("invalid Signet object");
  return value as Record<string, unknown>;
}

function uint(value: unknown): bigint {
  if (typeof value !== "string" || value.length > 20 || !/^(0|[1-9][0-9]*)$/.test(value))
    throw Error("invalid Signet integer");
  const result = BigInt(value);
  if (result > 0xffffffffffffffffn) throw Error("Signet integer overflow");
  return result;
}

function hash(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw Error("invalid Signet hash");
  return value;
}

export function validateSignetRefundPackageHint(
  value: unknown, snapshot: Pick<BrowserSignetSnapshot, "tip_hash" | "height">, endpoint: string, txid: string,
): SignetRefundPackageHint {
  return validateSignetPackageHint("refund", value, snapshot, endpoint, txid);
}

export function validateSignetFundingPackageHint(
  value: unknown, snapshot: Pick<BrowserSignetSnapshot, "tip_hash" | "height">, endpoint: string, txid: string,
): SignetFundingPackageHint {
  return validateSignetPackageHint("funding", value, snapshot, endpoint, txid);
}

export function validateSignetFundingCancelPackageHint(
  value: unknown, snapshot: Pick<BrowserSignetSnapshot, "tip_hash" | "height">, endpoint: string, txid: string,
): SignetFundingCancelPackageHint {
  return validateSignetPackageHint("funding_cancel", value, snapshot, endpoint, txid);
}

function validateSignetPackageHint<K extends PackageKind>(
  kind: K, value: unknown, snapshot: Pick<BrowserSignetSnapshot, "tip_hash" | "height">, endpoint: string, txid: string,
): SignetPackageHint<K> {
  hash(txid); hash(snapshot.tip_hash);
  if (uint(snapshot.height) === 0n || uint(snapshot.height) > 0xffffffffn) throw Error(`Signet ${kind} package hint binding mismatch`);
  const hint = fields(value,
  "base_fee_sat,base_vsize,broadcast_authorized,funds_authorized,mempool_sequence,modified_package_fee_sat,node_version,package_count,package_fee_sat,package_vsize,rbf,replacement_fee_floor_sat,secret_exposure_authorized,source,tip_hash,tip_height,txid,wtxid");
  const money = 2_100_000_000_000_000n;
  const base = uint(hint.base_fee_sat), size = uint(hint.base_vsize), total = uint(hint.package_fee_sat);
  const totalSize = uint(hint.package_vsize), count = uint(hint.package_count), version = uint(hint.node_version);
  if (typeof hint.modified_package_fee_sat !== "string" || hint.modified_package_fee_sat.length > 17 ||
      !/^(0|-?[1-9][0-9]*)$/.test(hint.modified_package_fee_sat)) throw Error(`Signet ${kind} package hint binding mismatch`);
  const modified = BigInt(hint.modified_package_fee_sat), floor = total > modified ? total : modified;
  if (hint.source !== `signet_core_${kind}_package_hint` || hint.txid !== txid ||
      hint.tip_hash !== snapshot.tip_hash || hint.tip_height !== snapshot.height ||
      hint.funds_authorized !== false || hint.broadcast_authorized !== false || hint.secret_exposure_authorized !== false ||
      (hint.rbf !== "always" && hint.rbf !== "unknown") || version === 0n || version > 0xffffffffn ||
      uint(hint.mempool_sequence) === 0n || base === 0n || base > money || total < base || total > money ||
      modified < -money || modified > money || uint(hint.replacement_fee_floor_sat) !== floor ||
      count === 0n || count > 256n || size === 0n || size > 1_000_000n ||
      totalSize < size + count - 1n || totalSize > count * 1_000_000n ||
      (count === 1n && (total !== base || totalSize !== size))) throw Error(`Signet ${kind} package hint binding mismatch`);
  hash(hint.wtxid);
  return Object.freeze({...hint, endpoint}) as SignetPackageHint<K>;
}

function vout(value: unknown): string {
  const result = uint(value);
  if (result > 0xffffffffn) throw Error("Signet output index overflow");
  return result.toString();
}


function waitForRequest<T>(pending: Promise<T>, signal: AbortSignal, discard?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(Error("Signet request cancelled or timed out"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    pending.then(value => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) discard?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

export function parseSignetEndpoints(input: unknown): string[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 4)
    throw Error("configure one to four Signet sources");
  const endpoints = input.map(raw => {
    if (typeof raw !== "string" || raw.length > 2048 || /[\u0000-\u0020\u007f]/.test(raw))
      throw Error("invalid Signet endpoint");
    const url = new URL(raw);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash ||
        !(url.protocol === "https:" || (local && url.protocol === "http:")))
      throw Error("invalid Signet endpoint");
    return url.href;
  });
  if (new Set(endpoints).size !== endpoints.length) throw Error("duplicate Signet endpoint");
  return endpoints;
}

export { SignetTipMovedError } from "./signet-electrum.js";

export class BrowserSignetReader {
  readonly #demoTrustElectrum: boolean;
  readonly #chain: SignetChain;
  readonly #age: bigint;
  readonly #timeout: number;
  readonly #wasm: SignetVerifier;
  readonly #inputNative?: Readonly<{
    Review: SignetFundingIsolationReviewConstructor;
    add: SignetFundingIsolationReviewHandle["add_input"];
    id: SignetFundingIsolationReviewHandle["request_id"];
    factory: NonNullable<SignetPath["review_input_isolation"]>;
  }>;
  readonly #fetch: typeof fetch;
  readonly #clock: () => string;
  readonly #demoCache?: {isolation: Map<string, CachedIsolation>;
    ancestryTransactions: Map<string, {height: string; tipHash: string; transaction: IndexedTransaction}>;
    outpointContents: Map<string, ElectrumOutpointContents>};
  #best?: Candidate;
  #snapshot?: BrowserSignetSnapshot;
  #inflight?: AbortController;
  #closed = false;

  constructor(
    config: BrowserSignetConfig,
    verifier: SignetVerifier,
    fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
    clock = () => String(Math.floor(Date.now() / 1000)),
  ) {
    if (config.chain !== "bitcoin" && config.chain !== "purity") throw Error("unsupported Signet chain");
    if (config.electrum === false || (config.endpoints !== undefined &&
        (!Array.isArray(config.endpoints) || config.endpoints.length > 1 ||
          config.endpoints.some(endpoint => endpoint !== PUBLIC_SIGNET_ELECTRUM[config.chain]))))
      throw Error("Signet requires the selected Electrum service");
    this.#age = uint(config.max_tip_age_seconds);
    this.#timeout = config.timeout_ms ?? 120000;
    if (this.#age === 0n || !Number.isSafeInteger(this.#timeout) || this.#timeout < 1 || this.#timeout > 120000)
      throw Error("invalid Signet observation policy");
    this.#chain = config.chain;
    if (config.demo_trust_electrum === true && !signetDemoWalletsActive())
      throw Error("Signet demo trust requires the demo wallet namespace");
    this.#demoTrustElectrum = config.demo_trust_electrum === true;
    this.#wasm = verifier;
    const Review = verifier.BrowserSignetFundingIsolationReview, factory = verifier.BrowserSignetHeaderPath.prototype.review_input_isolation;
    if (Review && typeof Review.prototype.add_input === "function" && typeof Review.prototype.request_id === "function" && typeof factory === "function")
      this.#inputNative = Object.freeze({Review, add: Review.prototype.add_input, id: Review.prototype.request_id, factory});
    this.#fetch = fetcher;
    this.#clock = clock;
    if (config.demo_evidence_cache === true) this.#demoCache = {isolation: new Map(),
      ancestryTransactions: new Map(), outpointContents: new Map()};
  }

  close(): void {
    this.#closed = true;
    this.#inflight?.abort();
    this.#best?.path.free();
    this.#demoCache?.isolation.clear();
    this.#demoCache?.ancestryTransactions.clear();
    this.#demoCache?.outpointContents.clear();
    this.#best = undefined;
    this.#snapshot = undefined;
  }

  get electrumEndpoint(): string {
    return PUBLIC_SIGNET_ELECTRUM[this.#chain];
  }

  get demoTrustElectrum(): boolean { return this.#demoTrustElectrum; }

  async #read<T>(action: (read: Read) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.#closed || this.#inflight) throw Error("Signet reader unavailable");
    const controller = new AbortController();
    this.#inflight = controller;
    const deadline = performance.now() + this.#timeout;
    const timer = setTimeout(() => controller.abort(), this.#timeout);
    const readSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const read: Read = {
      signal: readSignal,
      check() {
        if (readSignal.aborted || performance.now() >= deadline) throw Error("Signet read cancelled or timed out");
      },
    };
    try {
      return await action(read);
    } finally {
      clearTimeout(timer);
      controller.abort();
      this.#inflight = undefined;
    }
  }

  #fresh(tip: NativeTip, observed: string): void {
    const now = uint(observed), mtp = uint(tip.mtp);
    if (mtp > now || now - mtp > this.#age) throw Error("stale Signet tip");
  }

  async getVerifiedSnapshot(signal?: AbortSignal, pinned?: BrowserSignetSnapshot): Promise<BrowserSignetSnapshot> {
    return this.#read(async read => {
      if (!pinned) return this.#select(read);
      this.#currentPath(pinned);
      await this.#checkTip(pinned, read);
      const observed = this.#clock();
      if (uint(observed) < uint(pinned.observed_at_utc)) throw Error("Signet snapshot clock moved backwards");
      this.#fresh(pinned, observed);
      read.check();
      const snapshot = Object.freeze({...pinned, observed_at_utc: observed});
      this.#snapshot = snapshot;
      return snapshot;
    }, signal);
  }

  async getIndexedSnapshot(signal?: AbortSignal): Promise<BrowserSignetSnapshot> {
    return this.getVerifiedSnapshot(signal);
  }

  async getWatchSnapshot(startHeight: string, signal?: AbortSignal, previous?: string | readonly string[]): Promise<BrowserSignetSnapshot> {
    const heights = [...new Set([startHeight, ...(typeof previous === "string" ? [previous] : previous ?? [])])].map(uint);
    if (heights.length > maxElectrumPositions || heights.some(height => height <= CHECKPOINT || height > 0xffffffffn))
      throw Error("invalid Signet watch height");
    return this.#read(read => this.#select(read, heights), signal);
  }

  #evidenceClock(snapshot: BrowserSignetSnapshot): () => string {
    let last = uint(snapshot.observed_at_utc);
    return () => {
      this.#currentPath(snapshot);
      const at = uint(this.#clock());
      if (at < last) throw Error("Signet evidence clock moved backwards");
      last = at; this.#fresh(snapshot, at.toString()); return at.toString();
    };
  }

  #headerEvidence(snapshot: BrowserSignetSnapshot, observed: string): string {
    this.#currentPath(snapshot);
    const {network, chain, checkpoint_height, height, tip_hash, mtp, segment_work} = snapshot;
    const {headers, positions} = this.#best!;
    return canonicalJson({...evidenceAuthority, tip: {network, chain, checkpoint_height, height, tip_hash, mtp, segment_work},
      observed_at_utc: observed, max_tip_age_seconds: this.#age.toString(),
      format: electrumWindowEvidence, headers_hex: headers,
      ...(positions.size ? {positions: orderedPositions(positions)} : {})});
  }

  async captureHeaderEvidence(snapshot: BrowserSignetSnapshot, signal?: AbortSignal, retain?: SignetEvidenceRetention): Promise<string> {
    return this.#read(async read => {
      const clock = this.#evidenceClock(snapshot); clock();
      await this.#checkTip(snapshot, read);
      const raw = this.#headerEvidence(snapshot, clock());
      inspectSignetHeaderEvidence(raw, this.#wasm);
      if (retain) await waitForRequest(Promise.resolve().then(() => { read.check(); return retain(raw, read.signal); }), read.signal);
      clock(); await this.#checkTip(snapshot, read); clock();
      return raw;
    }, signal);
  }

  async captureScriptEvidence(snapshot: BrowserSignetSnapshot, script: string, startHeight: string, signal?: AbortSignal,
    retain?: SignetEvidenceRetention, bindSnapshotTime = false): Promise<string> {
    return this.#read(async read => {
      const clock = this.#evidenceClock(snapshot); clock();
      const {transactions, discovery} = await this.#readElectrumScript(snapshot, script, startHeight, read);
      const startBlock = hash(this.#pathForHeight(snapshot, startHeight).verified_block_hash(startHeight));
      const at = clock(), raw = canonicalJson({...evidenceAuthority, format: "purity-signet-electrum-script-evidence-v1",
        header: JSON.parse(this.#headerEvidence(snapshot, bindSnapshotTime ? snapshot.observed_at_utc : at)), script_pubkey: script, start_height: startHeight,
        start_block_hash: startBlock, transactions, discovery});
      if (retain) await waitForRequest(Promise.resolve().then(() => {read.check(); return retain(raw, read.signal);}), read.signal);
      clock(); await this.#checkTip(snapshot, read); clock();
      return raw;
    }, signal);
  }

  async #select(read: Read, requiredPositions: readonly bigint[] = []): Promise<BrowserSignetSnapshot> {
    const prior = this.#best;
    let knownWindow;
    if (this.#demoTrustElectrum && prior && this.#snapshot) {
      const current = await waitForRequest(readElectrumTip(this.#chain, this.#snapshot, read.signal, this.#fetch), read.signal);
      if (current.activation_block_hash !== this.#snapshot.activation_block_hash ||
          current.tip_hash === prior.tip.tip_hash && current.height !== prior.tip.height)
        throw Error("Electrum tip identity mismatch");
      if (current.tip_hash === prior.tip.tip_hash) knownWindow = {...current, headers_hex: prior.headers};
    }
    const {activation_block_hash, height, tip_hash, headers_hex} = knownWindow ?? await waitForRequest(
      mainnet ? syncMainnetHeaders(this.#chain, this.#wasm, read.signal, this.#fetch) :
        readElectrumWindow(this.#chain, read.signal, this.#fetch), read.signal,
    ).catch(error => {read.check(); throw error;});
    const path = windowPath(this.#wasm, this.#chain, height, headers_hex);
    if (!path) throw Error("Electrum header decoder is unavailable");
    let committed = false;
    try {
      const tip: NativeTip = JSON.parse(path.tip?.() ?? "");
      if (tip.network !== publicNetwork || tip.chain !== this.#chain || tip.checkpoint_height !== String(CHECKPOINT) ||
          tip.height !== height || tip.tip_hash !== tip_hash || path.verified_block_hash(String(CHECKPOINT + 1n)) !== activation_block_hash)
        throw Error("Electrum window identity mismatch");
      const candidate = {path, tip, headers: headers_hex, positions: new Map<string, string>()};
      if (prior?.tip.tip_hash === tip_hash) {
        if (prior.headers !== candidate.headers || prior.tip.height !== height) throw Error("Electrum window changed at the same tip");
        addElectrumPositions(candidate, orderedPositions(prior.positions));
      }
      const missing = mainnet ? [] : requiredPositions.filter(at => at > CHECKPOINT + 1n &&
        uint(height) - at > signetWindowDepth && !candidate.positions.has(String(at))).map(Number).sort((a, b) => a - b);
      for (let start = 0; start < missing.length; start += 32) {
        addElectrumPositions(candidate, await waitForRequest(readElectrumPositions(this.#chain,
          {height, tip_hash, activation_block_hash}, missing.slice(start, start + 32), read.signal, this.#fetch), read.signal));
      }
      const observed = this.#clock();
      this.#fresh(tip, observed);
      read.check();
      prior?.path.free();
      this.#best = candidate;
      committed = true;
      const snapshot = Object.freeze({...tip, activation_block_hash, observed_at_utc: observed,
        sources: Object.freeze([PUBLIC_SIGNET_ELECTRUM[this.#chain]]), funds_authorized: false as const});
      this.#snapshot = snapshot;
      return snapshot;
    } finally {if (!committed) path.free();}
  }

  assertCurrentSnapshot(snapshot: BrowserSignetSnapshot): void {
    this.#currentPath(snapshot);
  }

  getVerifiedWorkFrom(snapshot: BrowserSignetSnapshot, height: string): string {
    return hash(this.#pathForHeight(snapshot, height).work_from(height));
  }

  getVerifiedParentMtp(snapshot: BrowserSignetSnapshot, height: string): string {
    const path = this.#pathForHeight(snapshot, height);
    if (!path.parent_mtp) throw Error("Signet parent MTP verifier unavailable");
    return uint(path.parent_mtp(height)).toString();
  }

  getVerifiedBlockHash(snapshot: BrowserSignetSnapshot, height: string): string {
    return hash(this.#pathForHeight(snapshot, height).verified_block_hash(height));
  }

  async recheckVerifiedTip(snapshot: BrowserSignetSnapshot, signal?: AbortSignal): Promise<void> {
    this.#currentPath(snapshot);
    await this.#read(read => this.#checkTip(snapshot, read), signal);
  }

  async #checkTip(snapshot: BrowserSignetSnapshot, read: Read): Promise<void> {
    const tip = await waitForRequest(
      readElectrumTip(this.#chain, snapshot, read.signal, this.#fetch), read.signal,
    ).catch(error => {read.check(); throw error;});
    if (tip.tip_hash !== snapshot.tip_hash || tip.height !== snapshot.height || tip.activation_block_hash !== snapshot.activation_block_hash)
      throw new SignetTipMovedError();
    this.#currentPath(snapshot);
  }

  #currentPath(snapshot: BrowserSignetSnapshot): SignetPath {
    const best = this.#best;
    if (!best || snapshot !== this.#snapshot) throw Error("current Signet snapshot required");
    this.#fresh(snapshot, this.#clock());
    return best.path;
  }

  #pathForHeight(snapshot: BrowserSignetSnapshot, height: string): SignetPath {
    const path = this.#currentPath(snapshot);
    const at = uint(height);
    if (at <= CHECKPOINT || at > uint(snapshot.height)) throw Error("Signet block height outside verified path");
    return path;
  }

  #bindElectrumPosition(snapshot: BrowserSignetSnapshot, position: SignetIndexedPosition): void {
    const path = this.#pathForHeight(snapshot, position.height), candidate = this.#best!;
    addElectrumPositions(candidate, [position]);
    if (path.verified_block_hash(position.height) !== position.block_hash)
      throw Error("Electrum block position differs from the selected Signet tip");
  }

  async getPublicWalletCoins(snapshot: BrowserSignetSnapshot, wallet: {address: string; script_pubkey: string}, signal?: AbortSignal) {
    this.assertCurrentSnapshot(snapshot);
    return this.#read(read => this.#walletCoinsAtTip(snapshot, wallet.script_pubkey, read), signal);
  }

  async #walletCoinsAtTip(snapshot: BrowserSignetSnapshot, script: string, read: Read) {
    const result = await readElectrumWalletOutputs(this.#chain, script, snapshot.activation_block_hash, read.signal, this.#fetch, true);
    read.check();
    this.assertCurrentSnapshot(snapshot);
    if (result.tip_hash !== snapshot.tip_hash) throw new SignetTipMovedError("Electrum wallet tip moved");
    if (String(result.height) !== snapshot.height) throw Error("Electrum wallet height differs from the selected Signet tip");
    return result.outputs.filter(coin => BigInt(coin.height) > CHECKPOINT).map(coin => ({
      txid: coin.txid, vout: String(coin.vout), height: String(coin.height), amount_sat: String(coin.amount_sat),
      block_hash: hash(coin.block_hash),
    }));
  }

  async #electrumOutpoint(snapshot: BrowserSignetSnapshot, txid: string, index: string, read: Read,
    checkAvailability: boolean, walletScript?: string) {
    const cache = checkAvailability ? this.#demoCache?.outpointContents : undefined;
    const key = `${txid}:${index}`;
    let output = cache?.get(key), tx_hex: string | undefined;
    let walletCoins: readonly PublicCoinHint[] | undefined;
    if (!output) {
      const inspect = this.#wasm.inspect_electrum_outpoint;
      if (!inspect) throw Error("Electrum outpoint decoder unavailable");
      const [raw, coins] = await Promise.all([
        readElectrumRawTransaction(this.#chain, txid, snapshot, read.signal, this.#fetch),
        walletScript === undefined ? undefined : this.#walletCoinsAtTip(snapshot, walletScript, read),
      ]);
      walletCoins = coins;
      read.check();
      output = JSON.parse(inspect(raw, txid, index)) as ElectrumOutpointContents;
      tx_hex = raw;
      if (cache) {
        if (cache.size >= 128) cache.delete(cache.keys().next().value!);
        cache.set(key, {...output, inputs: []});
      }
      if ((mainnet || this.#demoCache) && !checkAvailability && output.coinbase) {
        const heightHint = this.#wasm.inspect_electrum_coinbase_height?.(raw);
        if (heightHint !== undefined) {
          if (BigInt(heightHint) <= CHECKPOINT) return null;
          const height = String(heightHint);
          const indexed = await this.#fetchIndexedTransaction(snapshot, height, read);
          if (indexed.txid !== txid || indexed.tx_hex !== raw) throw Error("Electrum coinbase identity mismatch");
          this.#bindElectrumPosition(snapshot, {height, block_hash: indexed.block_hash});
          return {...output, height, block_hash: indexed.block_hash, mempool: false, available: false};
        }
      }
    }
    if (walletScript !== undefined && output.script_pubkey !== walletScript)
      throw Error("Electrum outpoint script differs from the wallet script");
    const demoWallet = checkAvailability && this.#demoTrustElectrum && /^0014[0-9a-f]{40}$/.test(output.script_pubkey);
    if (demoWallet) {
      const coins = walletCoins ?? await this.#walletCoinsAtTip(snapshot, output.script_pubkey, read);
      const coin = coins.find(coin => coin.txid === txid && coin.vout === index);
      if (coin) {
        if (coin.amount_sat !== output.amount_sat) throw Error("Electrum wallet output amount differs from the transaction");
        this.#bindElectrumPosition(snapshot, coin);
        return {...output, height: coin.height, block_hash: coin.block_hash, mempool: false, available: true};
      }
    }
    const position = await readElectrumTransactionPosition(this.#chain, output.script_pubkey, txid, snapshot,
      read.signal, this.#fetch, checkAvailability && !demoWallet ? index : undefined);
    this.#currentPath(snapshot);
    if (position.height === null || uint(position.height) <= CHECKPOINT) return null;
    this.#bindElectrumPosition(snapshot, {height: position.height, block_hash: position.block_hash});
    if (tx_hex) proveInclusion(this.#currentPath(snapshot), position.height, {txid, tx_hex, merkle: position.merkle});
    return {...position, ...output, available: !demoWallet && position.available};
  }

  async getPublicAncestryHint(snapshot: BrowserSignetSnapshot, txid: string, signal?: AbortSignal, index = "0",
    heightHint?: string, parentLookup = false) {
    this.assertCurrentSnapshot(snapshot);
    const point = hash(txid), outputIndex = vout(index);
    return this.#read(async read => {
      const cache = this.#demoCache?.ancestryTransactions;
      const useHeight = cache && this.#chain === "bitcoin" && heightHint !== undefined;
      const remember = (height: string, transaction: IndexedTransaction) => {
        if (!cache || transaction.tx_hex.length > 131_072) return;
        cache.delete(transaction.txid);
        if (cache.size >= 128) cache.delete(cache.keys().next().value!);
        cache.set(transaction.txid, {height, tipHash: snapshot.tip_hash, transaction});
      };
      const useIndexed = (height: string, indexed: IndexedTransaction) => {
        const inspect = this.#wasm.inspect_electrum_outpoint;
        if (!inspect) throw Error("Electrum outpoint decoder unavailable");
        const {coinbase, inputs}: {coinbase: boolean; inputs: {txid: string; vout: string}[]} =
          JSON.parse(inspect(indexed.tx_hex, point, outputIndex));
        if (coinbase !== (indexed.position === "0")) throw Error("Electrum ancestor position does not match the transaction");
        const position = {height, block_hash: indexed.block_hash};
        this.#bindElectrumPosition(snapshot, position);
        remember(height, indexed);
        return {...position, coinbase, inputs};
      };
      const missingIndexedTransaction = (error: unknown) => {
        read.check(); this.#currentPath(snapshot);
        if (error instanceof ElectrumIndexedReadUnavailableError && error.path === "transaction") return null;
        throw error;
      };
      if (cache && this.#chain === "purity") {
        const saved = cache.get(point);
        if (saved?.tipHash === snapshot.tip_hash)
          return uint(saved.height) <= CHECKPOINT ? null : useIndexed(saved.height, saved.transaction);
        const unavailable = (error: unknown) => {
          read.check(); this.#currentPath(snapshot);
          if (error instanceof ElectrumIndexedReadUnavailableError &&
              (error.path === "ancestry-walk" || error.path === "ancestry")) return null;
          throw error;
        };
        const walk = await readElectrumPurityAncestryWalk(point, snapshot, read.signal, this.#fetch).catch(unavailable);
        const indexed = walk?.[0] ?? await readElectrumPurityAncestor(point, snapshot, read.signal, this.#fetch).catch(unavailable);
        for (const {height, ...transaction} of walk?.slice(1) ?? []) remember(height, transaction);
        if (indexed) {
          const {height, ...transaction} = indexed;
          return uint(height) <= CHECKPOINT ? null : useIndexed(height, transaction);
        }
      }
      if (useHeight) {
        const indexed = await this.#fetchIndexedTransaction(snapshot, heightHint, read, point, true).catch(missingIndexedTransaction);
        if (indexed) return useIndexed(heightHint, indexed);
        if (parentLookup && uint(heightHint) > CHECKPOINT + 1n) {
          const nearby = await readElectrumNearbyAncestor(point, heightHint, snapshot, read.signal, this.#fetch).catch(missingIndexedTransaction);
          if (nearby) return useIndexed(nearby.height, nearby);
        }
      }
      const proof = await this.#electrumOutpoint(snapshot, point, outputIndex, read, false).catch(async error => {
        read.check(); this.#currentPath(snapshot);
        if (!cache && !mainnet || !(error instanceof ElectrumIndexedReadUnavailableError) || error.path !== "position") throw error;
        if (useHeight && !parentLookup && uint(heightHint) > CHECKPOINT + 1n) {
          const nearby = await readElectrumNearbyAncestor(point, heightHint, snapshot, read.signal, this.#fetch).catch(missingIndexedTransaction);
          if (nearby) return useIndexed(nearby.height, nearby);
        }
        return "unavailable" as const;
      });
      if (proof === "unavailable") return proof;
      if (!proof) return null;
      const {height, block_hash, coinbase, inputs} = proof;
      return {height, block_hash, coinbase, inputs};
    }, signal);
  }

  async getPublicIsolationFeeRate(snapshot: BrowserSignetSnapshot, signal?: AbortSignal): Promise<bigint> {
    this.assertCurrentSnapshot(snapshot);
    const result = await this.#read(read => readElectrumFeeRate(this.#chain, snapshot, read.signal, this.#fetch), signal);
    this.assertCurrentSnapshot(snapshot);
    return result;
  }

  async getConfirmedOutpoint(
    snapshot: BrowserSignetSnapshot, script: string, creationHeight: string,
    txid: string, index: string, signal?: AbortSignal,
  ): Promise<BrowserSignetOutpoint> {
    const expectedTxid = hash(txid), expectedIndex = vout(index);
    const scan = await this.discoverConfirmedScript(snapshot, script, creationHeight, signal);
    signal?.throwIfAborted();
    this.#currentPath(snapshot);
    const matches = scan.matches.filter(match => match.txid === expectedTxid && match.vout === expectedIndex);
    const [output] = matches;
    if (matches.length !== 1 || output.creation_height !== creationHeight || output.script_pubkey !== script)
      throw Error("Signet outpoint not found at the supplied creation height");
    return Object.freeze({
      network: scan.network, chain: scan.chain, tip_hash: scan.tip_hash, tip_height: scan.tip_height, output,
      utxo_status: scan.utxo_status, mempool_status: scan.mempool_status, funds_authorized: false,
    });
  }

  async getDemoMempoolSpend(snapshot: BrowserSignetSnapshot, script: string, txid: string, index: string, signal?: AbortSignal) {
    const witnessId = this.#wasm.signet_funding_mempool_wtxid, inspect = this.#wasm.inspect_electrum_spend_output;
    if (!this.#demoTrustElectrum || !witnessId || !inspect) throw Error("Signet demo mempool reader unavailable");
    const previous = hash(txid), output = vout(index);
    this.assertCurrentSnapshot(snapshot);
    return this.#read(async read => {
      const rows = await readElectrumContractMempool(this.#chain, script, snapshot, read.signal, this.#fetch);
      let match: {txid: string; wtxid: string; tx_hex: string} | null = null;
      for (const row of rows) {
        const wtxid = hash(witnessId(row.tx_hex, row.txid));
        // The same script can also receive unrelated payments.
        try {inspect(row.tx_hex, "0", previous, output);} catch {continue;}
        if (match) throw Error("Electrum returned conflicting contract spends");
        match = {...row, wtxid};
      }
      read.check();
      this.assertCurrentSnapshot(snapshot);
      return match;
    }, signal);
  }

  async getIndexedTransactionPosition(snapshot: BrowserSignetSnapshot, script: string, txid: string, signal?: AbortSignal, index?: string) {
    this.#currentPath(snapshot);
    hash(txid);
    if (index !== undefined) vout(index);
    return this.#read(async read => {
      const position = await waitForRequest(
        readElectrumTransactionPosition(this.#chain, script, txid, snapshot, read.signal, this.#fetch, index), read.signal,
      ).catch(error => {read.check(); throw error;});
      this.#currentPath(snapshot);
      if (position.height !== null) {
        this.#bindElectrumPosition(snapshot, {height: position.height, block_hash: position.block_hash});
        if (mainnet) proveInclusion(this.#currentPath(snapshot), position.height, {txid, merkle: position.merkle,
          tx_hex: await readElectrumRawTransaction(this.#chain, txid, snapshot, read.signal, this.#fetch)});
      }
      return position;
    }, signal);
  }

  async getOutpointStatusHints(
    snapshot: BrowserSignetSnapshot, txid: string, index: string, signal?: AbortSignal, walletScript?: string,
  ): Promise<readonly SignetOutpointHint[]> {
    this.#currentPath(snapshot);
    const outpoint = hash(txid), outputIndex = vout(index);
    const tipHeight = uint(snapshot.height);
    return this.#read(async read => {
      const proof = await this.#electrumOutpoint(snapshot, outpoint, outputIndex, read, true, this.#demoTrustElectrum ? walletScript : undefined);
      if (!proof) throw Error("Electrum outpoint is not confirmed");
      const available = proof.available ? Object.freeze({amount_sat: proof.amount_sat, script_pubkey: proof.script_pubkey,
        coinbase: proof.coinbase, confirmations: String(tipHeight - uint(proof.height) + 1n)}) : null;
      return Object.freeze([Object.freeze({source: "signet_public_outpoint_hint", endpoint: PUBLIC_SIGNET_ELECTRUM[this.#chain],
        txid: outpoint, vout: outputIndex, tip_hash: snapshot.tip_hash, tip_height: snapshot.height, mempool_sequence: null,
        chain_utxo: available, mempool_utxo: available, spending_txid: null, funds_authorized: false, broadcast_authorized: false,
      }) satisfies SignetOutpointHint]);
    }, signal);
  }

  async getFundingMempoolHint(
    snapshot: BrowserSignetSnapshot, endpoint: string, txid: string, signal?: AbortSignal,
  ): Promise<SignetFundingMempoolHint> {
    return this.#getMempoolHint("funding", snapshot, endpoint, txid, signal);
  }

  async getFundingCancelMempoolHint(
    snapshot: BrowserSignetSnapshot, endpoint: string, txid: string, signal?: AbortSignal,
  ): Promise<SignetFundingCancelMempoolHint> {
    return this.#getMempoolHint("funding_cancel", snapshot, endpoint, txid, signal);
  }

  async getRefundMempoolHint(
    snapshot: BrowserSignetSnapshot, endpoint: string, txid: string, signal?: AbortSignal,
  ): Promise<SignetRefundMempoolHint> {
    return this.#getMempoolHint("refund", snapshot, endpoint, txid, signal);
  }

  async getRefundPackageHint(
    _snapshot: BrowserSignetSnapshot, _endpoint: string, _txid: string, _signal?: AbortSignal,
  ): Promise<SignetRefundPackageHint> {
    throw Error("Electrum does not report Signet mempool package policy");
  }

  async getFundingPackageHint(
    _snapshot: BrowserSignetSnapshot, _endpoint: string, _txid: string, _signal?: AbortSignal,
  ): Promise<SignetFundingPackageHint> {
    throw Error("Electrum does not report Signet mempool package policy");
  }

  async getFundingCancelPackageHint(
    _snapshot: BrowserSignetSnapshot, _endpoint: string, _txid: string, _signal?: AbortSignal,
  ): Promise<SignetFundingCancelPackageHint> {
    throw Error("Electrum does not report Signet mempool package policy");
  }

  async getRedeemMempoolHint(
    snapshot: BrowserSignetSnapshot, endpoint: string, txid: string, signal?: AbortSignal,
  ): Promise<SignetRedeemMempoolHint> {
    return this.#getMempoolHint("redeem", snapshot, endpoint, txid, signal);
  }

  async #getMempoolHint<K extends SubmissionKind>(
    kind: K, snapshot: BrowserSignetSnapshot, endpoint: string, txid: string, signal?: AbortSignal,
  ): Promise<SignetMempoolHint<K>> {
    this.#currentPath(snapshot);
    const decode = this.#wasm.signet_funding_mempool_wtxid;
    if (!decode || !snapshot.sources.includes(endpoint)) throw Error(`Signet ${kind} mempool hint requires a verified source`);
    hash(txid);
    const maxHexLength = kind === "funding" || kind === "funding_cancel" ? 800000 : 2000;
    return this.#read(async read => {
      const inspect = this.#wasm.inspect_electrum_outpoint;
      if (!inspect) throw Error("Electrum transaction decoder is unavailable");
      const raw = await readElectrumRawTransaction(this.#chain, txid, snapshot, read.signal, this.#fetch);
      if (raw.length > maxHexLength) throw Error("Electrum transaction exceeds its size limit");
      const {script_pubkey} = JSON.parse(inspect(raw, txid, "0"));
      const position = await readElectrumTransactionPosition(this.#chain, script_pubkey, txid, snapshot, read.signal, this.#fetch);
      this.#currentPath(snapshot);
      return Object.freeze({source: `signet_public_${kind}_mempool_hint` as const, endpoint, txid,
        wtxid: position.mempool ? hash(decode(raw, txid)) : null,
        tip_hash: snapshot.tip_hash, tip_height: snapshot.height, mempool_sequence: null,
        funds_authorized: false as const, broadcast_authorized: false as const});
    }, signal);
  }

  async preflightFunding(
    _snapshot: BrowserSignetSnapshot, _endpoint: string, _request: SignetFundingPreflightRequest,
    _beforeDisclosure: (scope: SignetFundingDisclosure) => void | Promise<void>, _signal?: AbortSignal, _assertUploadLive?: () => void,
  ): Promise<SignetFundingPreflightHint> {
    throw Error("Signet uses local transaction review before Electrum broadcast");
  }

  async preflightFundingCancel(
    _snapshot: BrowserSignetSnapshot, _endpoint: string, _request: SignetFundingPreflightRequest,
    _beforeDisclosure: (scope: SignetFundingDisclosure) => void | Promise<void>, _signal?: AbortSignal,
  ): Promise<SignetFundingCancelPreflightHint> {
    throw Error("Signet uses local transaction review before Electrum broadcast");
  }

  async preflightRefund(
    _snapshot: BrowserSignetSnapshot, _endpoint: string, _request: SignetSignedRefundRequest & Readonly<{blocks: string}>,
    _beforeDisclosure: (scope: SignetRefundDisclosure) => void | Promise<void>, _signal?: AbortSignal, _assertUploadLive?: () => void,
  ): Promise<SignetRefundPreflightHint> {
    throw Error("Signet uses local transaction review before Electrum broadcast");
  }

  async preflightRedeem(
    _snapshot: BrowserSignetSnapshot, _endpoint: string, _request: SignetFundingPreflightRequest,
    _beforeDisclosure: (scope: SignetFundingDisclosure) => void | Promise<void>, _signal?: AbortSignal, _assertUploadLive?: () => void,
  ): Promise<SignetRedeemPreflightHint> {
    throw Error("Signet uses local transaction review before Electrum broadcast");
  }

  async broadcastFunding(
    snapshot: BrowserSignetSnapshot, endpoint: string, request: SignetSignedFundingRequest,
    beforeBroadcast: (scope: SignetFundingBroadcastScope) => void | Promise<void>, signal?: AbortSignal, assertUploadLive?: () => void,
  ): Promise<SignetFundingBroadcastOutcome> {
    return this.#broadcastSubmission("funding", snapshot, endpoint, request, beforeBroadcast, signal, assertUploadLive);
  }

  async broadcastFundingCancel(
    snapshot: BrowserSignetSnapshot, endpoint: string, request: SignetSignedFundingRequest,
    beforeBroadcast: (scope: SignetFundingBroadcastScope) => void | Promise<void>, signal?: AbortSignal, assertUploadLive?: () => void,
  ): Promise<SignetFundingCancelBroadcastOutcome> {
    return this.#broadcastSubmission("funding_cancel", snapshot, endpoint, request, beforeBroadcast, signal, assertUploadLive);
  }

  async broadcastRefund(
    snapshot: BrowserSignetSnapshot, endpoint: string, request: SignetSignedRefundRequest,
    beforeBroadcast: (scope: SignetRefundBroadcastScope) => void | Promise<void>, signal?: AbortSignal, assertUploadLive?: () => void,
  ): Promise<SignetRefundBroadcastOutcome> {
    if (typeof beforeBroadcast !== "function") throw Error("Signet refund publication callback required");
    const {refund_locktime} = request;
    return this.#broadcastSubmission("refund", snapshot, endpoint, {...request, refund_locktime},
      scope => beforeBroadcast(Object.freeze({...scope, refund_locktime})), signal, assertUploadLive);
  }

  async broadcastRedeem(
    snapshot: BrowserSignetSnapshot, endpoint: string, request: SignetSignedFundingRequest,
    beforeBroadcast: (scope: SignetFundingBroadcastScope) => void | Promise<void>, signal?: AbortSignal, assertUploadLive?: () => void,
  ): Promise<SignetRedeemBroadcastOutcome> {
    return this.#broadcastSubmission("redeem", snapshot, endpoint, request, beforeBroadcast, signal, assertUploadLive);
  }

  async #broadcastSubmission<K extends SubmissionKind>(
    kind: K, snapshot: BrowserSignetSnapshot, endpoint: string,
    request: SignetSignedFundingRequest & Partial<Pick<SignetSignedRefundRequest, "refund_locktime">>,
    beforeBroadcast: (scope: SignetFundingBroadcastScope) => void | Promise<void>, signal?: AbortSignal, assertUploadLive?: () => void,
  ): Promise<BroadcastOutcome<K>> {
    this.#currentPath(snapshot);
    if (endpoint !== this.electrumEndpoint || !snapshot.sources.includes(endpoint) ||
        typeof beforeBroadcast !== "function" || typeof assertUploadLive !== "function")
      throw Error(`Signet ${kind} requires the selected Electrum service and a current approval guard`);
    const {raw, txid, wtxid, vsize, fee_sat, refund_locktime} = request;
    if (typeof raw !== "string" || raw.length > (kind === "funding" || kind === "funding_cancel" ? 800000 : 2000) || !/^(?:[0-9a-f]{2})+$/.test(raw) ||
        uint(vsize) === 0n || uint(vsize) > 400000n || uint(fee_sat) === 0n || uint(fee_sat) > 2_100_000_000_000_000n ||
        hash(txid) === hash(wtxid)) throw Error(`invalid Signet signed ${kind} request`);
    const {tip_hash, height: tip_height} = snapshot;
    return this.#read(async read => {
      if (kind === "refund") {
        const locktime = uint(refund_locktime);
        const bytes = Uint8Array.from(raw.slice(-8).match(/../g)!, pair => Number.parseInt(pair, 16));
        if (bytes.length < 4 || locktime < 500_000_000n || locktime > 0xffffffffn ||
            locktime !== BigInt(new DataView(bytes.buffer).getUint32(0, true)) || uint(snapshot.mtp) <= locktime)
          throw Error("Signet refund locktime or verified MTP mismatch");
      }
      let witnessId: string | undefined;
      try { witnessId = this.#wasm.signet_funding_mempool_wtxid?.(raw, txid); }
      catch { throw Error(`Signet ${kind} transaction identity mismatch`); }
      if (witnessId !== wtxid) throw Error(`Signet ${kind} transaction identity mismatch`);
      const scope = Object.freeze({endpoint, chain: this.#chain, tip_hash, tip_height, txid, wtxid, vsize, fee_sat});
      await waitForRequest(Promise.resolve().then(() => {
        read.check();
        return beforeBroadcast(scope);
      }), read.signal);
      this.#currentPath(snapshot);
      assertUploadLive();
      read.check();
      const state = await broadcastElectrumTransaction(this.#chain, snapshot, txid, raw, read.signal, this.#fetch);
      return Object.freeze({source: `signet_electrum_${kind}_submission` as const, endpoint, txid, wtxid, vsize, fee_sat,
        tip_hash, tip_height, state, funds_authorized: false as const, broadcast_authorized: false as const});
    }, signal);
  }

  async getVerifiedTransaction(
    snapshot: BrowserSignetSnapshot, height: string, txid: string, wtxid: string, signal?: AbortSignal,
  ): Promise<BrowserSignetTransaction> {
    const expectedTxid = hash(txid), expectedWtxid = hash(wtxid);
    return this.#read(async read => {
      const decode = this.#wasm.signet_funding_mempool_wtxid;
      if (!decode) throw Error("Signet transaction witness decoder is unavailable");
      const {block_hash, tx_hex} = await this.#fetchIndexedTransaction(snapshot, height, read, expectedTxid);
      if (decode(tx_hex, expectedTxid) !== expectedWtxid) throw Error("Electrum transaction witness mismatch");
      this.#bindElectrumPosition(snapshot, {height, block_hash});
      read.check();
      return Object.freeze({
        network: publicNetwork, chain: this.#chain, height, block_hash,
        tip_hash: snapshot.tip_hash, tip_height: snapshot.height, txid: expectedTxid, wtxid: expectedWtxid,
        tx_hex, funds_authorized: false,
      });
    }, signal);
  }

  async #fetchIndexedTransaction(snapshot: BrowserSignetSnapshot, height: string, read: Read, txid?: string, reuseAncestry = false) {
    this.#pathForHeight(snapshot, height);
    const cache = reuseAncestry && txid !== undefined ? this.#demoCache?.ancestryTransactions : undefined;
    const cached = txid === undefined ? undefined : cache?.get(txid);
    if (cache && txid !== undefined && cached?.height === height) {
      const position = {height, block_hash: cached.transaction.block_hash};
      if (await this.#matchesIsolationAnchor(snapshot, position, read)) {
        this.#bindElectrumPosition(snapshot, position);
        read.check();
        return cached.transaction;
      }
      cache.delete(txid);
    }
    const row = await waitForRequest(readElectrumIndexedTransaction(this.#chain, {height, txid},
      snapshot, read.signal, this.#fetch), read.signal).catch(error => {read.check(); throw error;});
    proveInclusion(this.#pathForHeight(snapshot, height), height, row);
    return row;
  }

  async discoverConfirmedScript(
    snapshot: BrowserSignetSnapshot, script: string, startHeight: string, signal?: AbortSignal,
  ): Promise<BrowserSignetScriptDiscovery> {
    return this.#read(async read => (await this.#readElectrumScript(snapshot, script, startHeight, read)).discovery, signal);
  }

  async #readElectrumScript(snapshot: BrowserSignetSnapshot, script: string, startHeight: string, read: Read): Promise<ConfirmedScriptHistory> {
    const path = this.#pathForHeight(snapshot, startHeight), project = this.#wasm.inspect_electrum_script_history;
    if (!project) throw Error("Electrum history decoder is unavailable");
    const response = await waitForRequest(
      readElectrumScriptHistory(this.#chain, script, startHeight, snapshot, read.signal, this.#fetch),
      read.signal,
    ).catch(error => {read.check(); throw error;});
    this.#currentPath(snapshot);
    const transactions = response.map(row => ({...row, height: String(row.height)}));
    const candidate = this.#best!;
    const discovery = electrumDiscovery(path, snapshot, script, startHeight, transactions, project, candidate);
    read.check();
    return {transactions, discovery};
  }

  async withConfirmedSpend<T>(
    snapshot: BrowserSignetSnapshot, script: string, startHeight: string,
    point: Readonly<{txid: string; vout: string; wtxid: string}>,
    consume: (proof: SignetConfirmedSpendProof, summary: SignetConfirmedSpendSummary, signal: AbortSignal) => T | Promise<T>, signal?: AbortSignal,
  ): Promise<T> {
    const input = fields(structuredClone(point), "txid,vout,wtxid");
    const funding = {txid: hash(input.txid), vout: vout(input.vout), wtxid: hash(input.wtxid)};
    if (typeof consume !== "function") throw Error("Signet confirmed-spend callback required");
    let last = uint(this.#clock());
    const observed = uint(snapshot.observed_at_utc);
    return this.#read(read => this.#withScriptScan(snapshot, script, startHeight, read, async (scan, indexed) => {
      const clock = () => {
        read.check(); this.#currentPath(snapshot);
        const at = uint(this.#clock());
        if (at < observed || at < last) throw Error("Signet confirmed-spend clock moved backwards");
        last = at; this.#fresh(snapshot, at.toString()); return at.toString();
      };
      const discovery = fields(JSON.parse(scan.finish(clock())), "chain,funds_authorized,matches,mempool_status,network,script_pubkey,start_height,tip_hash,tip_height,utxo_status");
      if (discovery.network !== publicNetwork || discovery.chain !== this.#chain || discovery.script_pubkey !== script ||
          discovery.start_height !== startHeight || discovery.tip_hash !== snapshot.tip_hash || discovery.tip_height !== snapshot.height ||
          discovery.funds_authorized !== false || discovery.mempool_status !== "unknown" || discovery.utxo_status !== "unknown" ||
          !Array.isArray(discovery.matches) || discovery.matches.length > 256 || !scan.confirmed_spend)
        throw Error("invalid Signet confirmed-spend scan");
      const matches = (discovery.matches as SignetScriptMatch[]).filter(m => m.txid === funding.txid && m.vout === funding.vout);
      if (matches.length !== 1 || matches[0].is_coinbase || matches[0].wtxid !== funding.wtxid || !matches[0].spend)
        throw Error("confirmed Signet funding spend required");
      const match = matches[0], spend = match.spend!;
      const raw = indexed.find(row => row.txid === spend.txid && row.height === spend.height)?.tx_hex;
      if (!raw) throw Error("Electrum spender transaction is missing");
      const proof = scan.confirmed_spend(funding.txid, funding.vout, funding.wtxid, raw, clock());
      try {
        await this.#checkTip(snapshot, read);
        const at = clock();
        const summary = fields(JSON.parse(proof.finish(at)), "amount_sat,broadcast_authorized,chain,checked_at_utc,creation_block_hash,creation_height,expires_at_utc,format,funding_confirmations,funding_txid,funding_vout,funding_wtxid,funds_authorized,inventory_release_authorized,network,observed_at_utc,parent_mtp,receipt_authorized,recovery_reactivated,script_pubkey,secret_exposure_authorized,spend_block_hash,spend_chainwork_delta,spend_confirmations,spend_height,spend_semantics,spend_txid,spend_wtxid,start_height,tip_chainwork,tip_hash,tip_height");
        const tip = uint(snapshot.height), creation = uint(match.creation_height), height = uint(spend.height);
        if (summary.format !== "purity-signet-confirmed-spend-v1" || summary.network !== publicNetwork || summary.chain !== this.#chain ||
            summary.script_pubkey !== script || summary.start_height !== startHeight || summary.funding_txid !== funding.txid ||
            summary.funding_wtxid !== funding.wtxid || summary.funding_vout !== funding.vout || summary.amount_sat !== match.amount_sat ||
            summary.creation_height !== match.creation_height || summary.creation_block_hash !== this.getVerifiedBlockHash(snapshot, match.creation_height) ||
            summary.funding_confirmations !== String(tip - creation + 1n) || summary.spend_txid !== spend.txid || summary.spend_wtxid !== spend.wtxid ||
            summary.spend_height !== spend.height || summary.spend_block_hash !== this.getVerifiedBlockHash(snapshot, spend.height) ||
            summary.spend_confirmations !== String(tip - height + 1n) || summary.spend_chainwork_delta !== this.getVerifiedWorkFrom(snapshot, spend.height) ||
            summary.parent_mtp !== this.getVerifiedParentMtp(snapshot, spend.height) || summary.tip_hash !== snapshot.tip_hash || summary.tip_height !== snapshot.height ||
            summary.tip_chainwork !== snapshot.segment_work || summary.observed_at_utc !== snapshot.observed_at_utc || summary.checked_at_utc !== at ||
            uint(summary.expires_at_utc) < uint(at) || uint(summary.expires_at_utc) > observed + this.#age ||
            uint(summary.expires_at_utc) > uint(snapshot.mtp) + this.#age || summary.spend_semantics !== "unchecked" ||
            ["funds_authorized", "broadcast_authorized", "secret_exposure_authorized", "recovery_reactivated", "inventory_release_authorized", "receipt_authorized"].some(k => summary[k] !== false))
          throw Error("Signet confirmed-spend evidence binding mismatch");
        const result = await waitForRequest(Promise.resolve().then(() => {clock(); return consume(proof, Object.freeze(summary) as SignetConfirmedSpendSummary, read.signal);}), read.signal);
        await this.#checkTip(snapshot, read); proof.finish(clock()); return result;
      } finally { proof.free(); }
    }, funding), signal);
  }

  async #withScriptScan<T>(
    snapshot: BrowserSignetSnapshot, script: string, startHeight: string, read: Read,
    consume: (scan: SignetScan, indexed: readonly {txid: string; height: string; tx_hex: string}[]) => T | Promise<T>,
    funding?: Readonly<{txid: string; vout: string; wtxid: string}>,
  ): Promise<T> {
    read.check();
    const path = this.#pathForHeight(snapshot, startHeight);
    const indexed = await this.#readElectrumScript(snapshot, script, startHeight, read);
    const spend = funding && indexed.discovery.matches.find(match =>
      match.txid === funding.txid && match.vout === funding.vout && match.wtxid === funding.wtxid && !match.is_coinbase)?.spend;
    if (!mainnet && spend && spend.height !== snapshot.height) {
      if (!path.add_electrum_block_time) throw Error("Electrum native spend time is unavailable");
      const {parent_mtp, block_mtp} = await waitForRequest(
        readElectrumSpendTime(this.#chain, snapshot, spend, read.signal, this.#fetch), read.signal);
      read.check(); this.#currentPath(snapshot);
      path.add_electrum_block_time(spend.height, spend.block_hash, parent_mtp, block_mtp);
    }
    const scan = path.start_script_scan(script, startHeight, this.#age.toString(), snapshot.observed_at_utc);
    try {
      if (!scan.load_electrum_history) throw Error("Electrum native script observation is unavailable");
      const {transactions} = indexed;
      scan.load_electrum_history(canonicalJson(transactions));
      read.check();
      return await consume(scan, transactions);
    } finally {
      scan.free();
    }
  }

  async assessSwapReveal(
    snapshot: BrowserSignetSnapshot, second: BrowserSignetReader, secondSnapshot: BrowserSignetSnapshot,
    contextJson: string, requestJson: string, startHeights: Readonly<{first: string; second: string}>, signal?: AbortSignal,
  ): Promise<SignetRevealAssessment> {
    if (!(second instanceof BrowserSignetReader) || this.#chain === second.#chain || this.#wasm !== second.#wasm)
      throw Error("distinct Signet readers with a common verifier required");
    const assess = this.#wasm.assess_signet_swap_reveal;
    if (!assess || [contextJson, requestJson].some(raw => typeof raw !== "string" || raw.length > 131072))
      throw Error("invalid Signet reveal verifier or request");
    const heights = fields(startHeights, "first,second");
    const context = JSON.parse(contextJson), request = JSON.parse(requestJson), review = request.review;
    let lower = uint(review.utc_lower), upper = uint(review.utc_upper);
    const snapshots = [snapshot, secondSnapshot], readers = [this, second];
    const legs = (["first", "second"] as const).map((name, index) => {
      const reader = readers[index], selected = snapshots[index], height = heights[name] as string;
      reader.#pathForHeight(selected, height);
      const notice = review[name + "_notice"], terms = context.accept.payload.settlement[name];
      const {payload} = notice;
      if (payload.leg !== name || payload.vout !== "0" || payload.trade_id !== context.accept.payload.trade_id ||
          payload.agreement_id !== context.accept.payload.agreement_id) throw Error("Signet funding notice binding mismatch");
      return {name, reader, selected, height, terms, noticeId: hash(notice.event_id), txid: hash(payload.txid),
        wtxid: hash(request[name + "_funding_wtxid"]), script: "0020" + hash(payload.script_hash)};
    });
    const [a, b] = legs;
    const last = [0n, 0n];
    const clock = () => {
      for (const [i, reader] of readers.entries()) {
        const now = uint(reader.#clock());
        if (now < lower || now > upper || now < last[i]) throw Error("Signet reveal clock outside UTC window");
        last[i] = now;
      }
    };
    const evaluate = (firstScan: SignetScan, secondScan: SignetScan, scoped = contextJson, input = requestJson) => {
      const result = fields(JSON.parse(assess(scoped, input, firstScan, secondScan)),
        "accept_event_id,agreement_id,checked_at_utc,decision,expires_at_utc,fee_assumption,first,format,funds_authorized,mempool_status,network,policy,second,secret_exposure_authorized,trade_id,utc_lower,utc_upper,utxo_status");
      if (result.format !== "purity-signet-reveal-review-v1" || result.network !== publicNetwork ||
          result.decision !== "passes_declared_fixed_path_assumptions" || result.funds_authorized !== false ||
          result.secret_exposure_authorized !== false || result.mempool_status !== "unknown" || result.utxo_status !== "unknown" ||
          result.fee_assumption !== "declared-budget-only" || result.utc_lower !== review.utc_lower ||
          result.utc_upper !== review.utc_upper || result.checked_at_utc !== review.utc_upper ||
          result.accept_event_id !== hash(context.accept.event_id) || result.trade_id !== hash(context.accept.payload.trade_id) ||
          result.agreement_id !== hash(context.accept.payload.agreement_id) || canonicalJson(result.policy) !== canonicalJson(review.policy) ||
          uint(result.expires_at_utc) < upper || uint(result.expires_at_utc) >= uint(review.policy.latest_reveal))
        throw Error("Signet reveal assessment binding mismatch");
      for (const {name, reader, selected, height, terms, noticeId, txid, wtxid, script} of legs) {
        const leg = fields(result[name],
          "amount_sat,chain_profile,chainwork_delta,confirmations,declared_fee_budget,funding_block,funding_height,funding_txid,funding_vout,funding_wtxid,mtp,notice_event_id,observed_at_utc,refund_locktime,script_pubkey,tip_chainwork,tip_hash,tip_height");
        const creation = uint(leg.funding_height), tip = uint(selected.height);
        if (creation < uint(height) || creation > tip || leg.funding_block !== reader.getVerifiedBlockHash(selected, String(creation)) ||
            leg.chain_profile !== hash(terms.chain_profile) || leg.tip_hash !== selected.tip_hash || leg.tip_height !== selected.height ||
            leg.tip_chainwork !== selected.segment_work || leg.mtp !== selected.mtp || leg.observed_at_utc !== selected.observed_at_utc ||
            leg.notice_event_id !== noticeId || leg.funding_txid !== txid || leg.funding_vout !== "0" || leg.funding_wtxid !== wtxid ||
            leg.script_pubkey !== script || leg.amount_sat !== terms.amount || leg.refund_locktime !== terms.refund_locktime ||
            leg.declared_fee_budget !== review.policy[name + "_fee_budget"] || uint(leg.confirmations) !== tip - creation + 1n ||
            uint(leg.chainwork_delta) !== BigInt("0x" + reader.getVerifiedWorkFrom(selected, String(creation))))
          throw Error("Signet reveal leg binding mismatch");
        result[name] = Object.freeze(leg);
      }
      const policy = result.policy as typeof review.policy;
      Object.freeze(policy.first);
      Object.freeze(policy.second);
      Object.freeze(policy);
      return Object.freeze(result) as SignetRevealAssessment;
    };
    if (this.#demoTrustElectrum && second.#demoTrustElectrum) {
      return this.#read(firstRead => second.#read(async secondRead => {
        const reads = [firstRead, secondRead];
        const funding = await Promise.all(legs.map(async ({reader, selected, txid, script, height}, i) => {
          const read = reads[i];
          const [position, tx_hex] = await waitForRequest(Promise.all([
            readElectrumTransactionPosition(reader.#chain, script, txid, selected, read.signal, reader.#fetch, "0"),
            readElectrumRawTransaction(reader.#chain, txid, selected, read.signal, reader.#fetch),
          ]), read.signal);
          read.check();
          if (position.height === null || !position.available || uint(position.height) < uint(height))
            throw Error("Signet reveal requires both original funding outputs to be confirmed and unspent");
          reader.#bindElectrumPosition(selected, {height: position.height, block_hash: position.block_hash});
          return {height: position.height, block_hash: position.block_hash, txid, tx_hex};
        }));
        const scans: SignetScan[] = [];
        try {
          // The signed UTC uncertainty bounds the local risk check, independently of Electrum latency.
          const width = upper - lower;
          const now = uint(this.#clock());
          if (width < 0n || now < lower) throw Error("Signet reveal clock moved backwards");
          lower = now; upper = now + width;
          review.utc_lower = String(lower); review.utc_upper = String(upper);
          clock();
          for (const {reader, selected, script, height} of legs) {
            const scan = reader.#pathForHeight(selected, height).start_script_scan(script, height, reader.#age.toString(), selected.observed_at_utc);
            scans.push(scan);
            if (!scan.load_electrum_history) throw Error("Electrum native script observation is unavailable");
            scan.load_electrum_history(canonicalJson([funding[scans.length - 1]]));
          }
          const result = evaluate(scans[0], scans[1], JSON.stringify({...context, now_utc: String(now)}), JSON.stringify(request));
          for (const read of reads) read.check();
          clock();
          return result;
        } finally {
          for (const scan of scans) scan.free();
        }
      }, firstRead.signal), signal);
    }
    clock();
    return this.#read(firstRead => second.#read(secondRead =>
      this.#withScriptScan(snapshot, a.script, a.height, firstRead, firstScan =>
        second.#withScriptScan(secondSnapshot, b.script, b.height, secondRead, async secondScan => {
          const check = async () => {
            clock();
            firstRead.check();
            secondRead.check();
            try {
              await this.#checkTip(snapshot, firstRead);
              await second.#checkTip(secondSnapshot, secondRead);
            } catch (error) {
              firstRead.check();
              secondRead.check();
              throw Error("Signet reveal tip changed or could not be rechecked", {cause: error});
            }
            clock();
          };
          await check();
          const result = evaluate(firstScan, secondScan);
          await check();
          return result;
        })), firstRead.signal), signal);
  }

  async #matchesIsolationAnchor(snapshot: BrowserSignetSnapshot, anchor: SignetIndexedPosition, read: Read): Promise<boolean> {
    const path = this.#pathForHeight(snapshot, anchor.height), at = uint(anchor.height);
    if (mainnet || uint(snapshot.height) - at <= signetWindowDepth || this.#best!.positions.has(anchor.height))
      return path.verified_block_hash(anchor.height) === anchor.block_hash;
    const [position] = await waitForRequest(readElectrumPositions(this.#chain, snapshot, [Number(at)], read.signal, this.#fetch),
      read.signal).catch(error => {read.check(); throw error;});
    read.check(); this.#currentPath(snapshot);
    return position.block_hash === anchor.block_hash;
  }

  async #withIsolationMaterial<T>(
    snapshot: BrowserSignetSnapshot, opposite: BrowserSignetReader, other: BrowserSignetSnapshot,
    locator: SignetIsolationLocator, policy: SignetIsolationPolicy,
    consume: (material: IsolationMaterial, read: Read, otherRead: Read) => Promise<T>, signal?: AbortSignal,
  ): Promise<T> {
    if (this.#chain === opposite.#chain) throw Error("Signet isolation requires distinct chains");
    const root = uint(locator.root_height), rootHeight = root.toString();
    if (root <= CHECKPOINT + 1n) throw Error("Signet isolation requires a post-fork root");
    const path = this.#pathForHeight(snapshot, rootHeight);
    const otherPath = opposite.#pathForHeight(other, rootHeight);
    const rootIndex = vout(locator.root_vout), outpoint = hash(locator.outpoint_txid), index = vout(locator.outpoint_vout);
    const intendedDepth = uint(policy.intended_min_depth), oppositeDepth = uint(policy.opposite_min_depth);
    const intendedTip = uint(snapshot.height), oppositeTip = uint(other.height);
    if (intendedDepth === 0n || oppositeDepth === 0n || intendedTip - root + 1n < intendedDepth ||
        oppositeTip - root + 1n < oppositeDepth || intendedTip - root + 1n < 100n)
      throw Error("insufficient Signet root depth or maturity");
    if (!Array.isArray(locator.ancestry) || locator.ancestry.length > maxSignetAncestrySpends) throw Error("invalid Signet ancestry count");
    const groups = new Map<string, {txid: string; next_vout: string}[]>();
    let last = root;
    for (const step of locator.ancestry) {
      const height = uint(step.height);
      if (height < last || height - root < 100n || height > intendedTip) throw Error("invalid Signet ancestry height");
      const at = height.toString();
      const spends = groups.get(at) ?? [];
      spends.push({txid: hash(step.txid), next_vout: vout(step.next_vout)});
      groups.set(at, spends);
      last = height;
    }
    if (groups.size > maxSignetAncestryBlocks) throw Error("invalid Signet ancestry block count");
    const creationHeight = last.toString();
    const cache = opposite.#demoCache && this.#demoCache?.isolation;
    const key = cache ? JSON.stringify([rootHeight, rootIndex, outpoint, index, [...groups]]) : "";
    return this.#read(read => opposite.#read(async otherRead => {
      const params = {
        root_height: rootHeight, root_vout: rootIndex, outpoint_txid: outpoint, outpoint_vout: index,
        intended_min_depth: intendedDepth.toString(), opposite_min_depth: oppositeDepth.toString(),
        intended_max_age_seconds: this.#age.toString(), opposite_max_age_seconds: opposite.#age.toString(),
      };
      let material = cache?.get(key);
      if (cache && material?.opposite === opposite) {
        // The creation block commits to the intended chain's entire path back to the root.
        const anchors = await Promise.all([
          material.intendedTipHash === snapshot.tip_hash || this.#matchesIsolationAnchor(snapshot, material.creation, read),
          material.oppositeTipHash === other.tip_hash || opposite.#matchesIsolationAnchor(other, material.oppositeRoot, otherRead),
        ]);
        if (anchors.every(Boolean)) {
          addElectrumPositions(this.#best!, material.positions);
          opposite.#bindElectrumPosition(other, material.oppositeRoot);
          material = {...material, intendedTipHash: snapshot.tip_hash, oppositeTipHash: other.tip_hash};
        } else {
          cache.delete(key);
          material = undefined;
        }
      } else material = undefined;
      if (!material) {
        const decode = this.#wasm.signet_funding_mempool_wtxid;
        if (!decode) throw Error("Signet isolation transaction decoder is unavailable");
        let hexLength = 0;
        const readIndex = async (reader: BrowserSignetReader, tip: BrowserSignetSnapshot, height: string, scope: Read, txid?: string) => {
          const {block_hash, ...row} = await reader.#fetchIndexedTransaction(tip, height, scope, txid, true);
          hexLength += row.tx_hex.length;
          if (hexLength > maxIsolationHexLength) throw Error("Signet isolation exceeds byte budget");
          hash(decode(row.tx_hex, row.txid));
          const position = {height, block_hash};
          reader.#bindElectrumPosition(tip, position);
          return {row, position};
        };
        const [intended, alternate] = await Promise.all([
          readIndex(this, snapshot, rootHeight, read), readIndex(opposite, other, rootHeight, otherRead),
        ]);
        const positions = [intended.position], ancestry: CachedIsolation["ancestry"] = [];
        for (const [height, spends] of groups) {
          for (const step of spends) {
            const {row, position} = await readIndex(this, snapshot, height, read, step.txid);
            if (positions.at(-1)!.height !== height) positions.push(position);
            ancestry.push({...row, height, next_vout: step.next_vout});
          }
        }
        material = {opposite, intendedTipHash: snapshot.tip_hash, oppositeTipHash: other.tip_hash,
          positions, creation: positions.at(-1)!, oppositeRoot: alternate.position,
          intendedCoinbase: intended.row, oppositeCoinbase: alternate.row, ancestry, hexLength};
      }
      await Promise.all([this.#checkTip(snapshot, read), opposite.#checkTip(other, otherRead)]);
      read.check(); otherRead.check();
      const now = this.#clock();
      this.#fresh(snapshot, now); opposite.#fresh(other, now);
      const {intendedCoinbase, oppositeCoinbase, ancestry} = material;
      const request = JSON.stringify({...params, intended_coinbase: intendedCoinbase.tx_hex, opposite_coinbase: oppositeCoinbase.tx_hex,
        intended_merkle: intendedCoinbase.merkle, opposite_merkle: oppositeCoinbase.merkle, ancestry});
      const consumed = consume({path, otherPath, request, now, rootHeight, outpoint, index, creationHeight}, read, otherRead);
      if (!cache) return consumed;
      const result = await consumed;
      cache.delete(key);
      let retained = material.hexLength;
      for (const cached of cache.values()) retained += cached.hexLength;
      for (const [oldest, cached] of cache) {
        if (cache.size < 32 && retained <= maxIsolationHexLength) break;
        cache.delete(oldest);
        retained -= cached.hexLength;
      }
      cache.set(key, material);
      return result;
    }, read.signal), signal);
  }

  #checkedIsolationProof(raw: string, snapshot: BrowserSignetSnapshot, oppositeChain: SignetChain,
    other: BrowserSignetSnapshot, material: IsolationMaterial): SignetIsolationProof {
    const result = fields(JSON.parse(raw), "amount_sat,creation_block,creation_height,format,funds_authorized,intended_chain,intended_root_block," +
      "intended_tip,mempool_status,network,opposite_chain,opposite_coinbase_txid,opposite_root_block,opposite_tip," +
      "outpoint_txid,outpoint_vout,root_height,root_txid,script_pubkey,utxo_status");
    if (result.format !== "purity-signet-input-isolation-v1" || result.network !== publicNetwork ||
        result.intended_chain !== this.#chain || result.opposite_chain !== oppositeChain ||
        result.intended_tip !== snapshot.tip_hash || result.opposite_tip !== other.tip_hash ||
        result.root_height !== material.rootHeight || result.creation_height !== material.creationHeight ||
        result.outpoint_txid !== material.outpoint || result.outpoint_vout !== material.index || result.funds_authorized !== false ||
        result.utxo_status !== "unknown" || result.mempool_status !== "unknown" ||
        hash(result.root_txid) === hash(result.opposite_coinbase_txid) ||
        hash(result.intended_root_block) === hash(result.opposite_root_block) ||
        typeof result.script_pubkey !== "string" || !/^(?:[0-9a-f]{2})*$/.test(result.script_pubkey))
      throw Error("Signet isolation proof binding mismatch");
    hash(result.creation_block);
    uint(result.amount_sat);
    return Object.freeze(result) as SignetIsolationProof;
  }

  async verifyIsolatedInput(
    snapshot: BrowserSignetSnapshot, opposite: BrowserSignetReader, other: BrowserSignetSnapshot,
    locator: SignetIsolationLocator, policy: SignetIsolationPolicy, signal?: AbortSignal,
  ): Promise<SignetIsolationProof> {
    return this.#withIsolationMaterial(snapshot, opposite, other, locator, policy, async (m, read, otherRead) => {
      const result = this.#checkedIsolationProof(m.path.verify_input_isolation(m.otherPath, m.now, m.request), snapshot, opposite.#chain, other, m);
      read.check(); otherRead.check();
      this.#fresh(snapshot, this.#clock()); opposite.#fresh(other, this.#clock());
      return result;
    }, signal);
  }

  async withInputIsolation<T>(
    snapshot: BrowserSignetSnapshot, opposite: BrowserSignetReader, other: BrowserSignetSnapshot,
    locator: SignetIsolationLocator, policy: SignetIsolationPolicy,
    consume: (transfer: (receiver: SignetFundingIsolationReviewHandle) => void,
      summary: SignetNativeInputIsolationSummary, signal: AbortSignal) => T | Promise<T>, signal?: AbortSignal,
  ): Promise<T> {
    const native = this.#inputNative;
    if (!native || this.#wasm !== opposite.#wasm || typeof consume !== "function") throw Error("Signet Native input isolation capability unavailable");
    const controller = new AbortController(), started = performance.now(), initial = uint(this.#clock());
    const stop = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]);
    const timer = setTimeout(() => controller.abort(), 30_000);
    let last = initial, active = true;
    const clock = () => {
      stop.throwIfAborted();
      const now = uint(this.#clock());
      if (!active || now < last || now >= initial + 30n || performance.now() - started >= 30_000)
        throw Error("Signet Native input isolation expired or clock changed");
      last = now; return now.toString();
    };
    try {
      return await this.#withIsolationMaterial(snapshot, opposite, other, locator, policy, async (m, read, otherRead) => {
        let owner: SignetNativeInputIsolation | undefined;
        const observed = [uint(snapshot.observed_at_utc), uint(other.observed_at_utc)].reduce((a, b) => a > b ? a : b);
        const now = clock();
        if (uint(now) < observed) throw Error("Signet input observation is in the future");
        const request = JSON.parse(m.request), policyView = Object.freeze({intended_min_depth: request.intended_min_depth,
          opposite_min_depth: request.opposite_min_depth, intended_max_age_seconds: this.#age.toString(), opposite_max_age_seconds: opposite.#age.toString()});
        const tip = (value: BrowserSignetSnapshot): IsolationTip => Object.freeze({tip_hash: value.tip_hash, height: value.height, segment_work: value.segment_work, mtp: value.mtp});
        const tips = Object.freeze({intended: tip(snapshot), opposite: tip(other)});
        const a = uint(snapshot.mtp) + this.#age, b = uint(other.mtp) + opposite.#age, expiry = a < b ? a : b;
        if (a > 0xffffffffffffffffn || b > 0xffffffffffffffffn) throw Error("Signet input expiry overflow");
        const check = () => {
          read.check(); otherRead.check();
          const at = clock();
          this.#currentPath(snapshot); opposite.#currentPath(other);
          if (uint(at) > expiry) throw Error("Signet Native input isolation expired");
          return at;
        };
        try {
          owner = native.factory.call(m.path, m.otherPath, observed.toString(), now, m.request);
          const view = fields(JSON.parse(owner.finish(now)),
            ("checked_at_utc,expires_at_utc,format,history_completeness_proved,network,observed_at_utc,policy,proof,request_id,signing_authorized,tips," + authorityFields).split(",").sort().join());
          if (view.format !== "purity-signet-native-input-isolation-v1" || view.network !== publicNetwork ||
              view.history_completeness_proved !== false || view.signing_authorized !== false ||
              Object.keys(evidenceAuthority).some(k => view[k] !== false) ||
              view.observed_at_utc !== observed.toString() || view.checked_at_utc !== now || view.expires_at_utc !== expiry.toString() ||
              canonicalJson(view.policy) !== canonicalJson(policyView) || canonicalJson(view.tips) !== canonicalJson(tips))
            throw Error("Signet Native input metadata binding mismatch");
          hash(view.request_id);
          view.proof = this.#checkedIsolationProof(JSON.stringify(view.proof), snapshot, opposite.#chain, other, m);
          view.policy = policyView; view.tips = tips;
          const summary = Object.freeze(view) as SignetNativeInputIsolationSummary;
          const transfer = (receiver: SignetFundingIsolationReviewHandle) => {
            const at = check();
            if (!owner) throw Error("Signet input ownership already transferred");
            if (!(receiver instanceof native.Review)) throw Error("Signet input receiver must use the same Native instance");
            hash(native.id.call(receiver));
            owner.finish(at);
            // wasm-bindgen consumes the genuine input before entering add_input, including its error path.
            const moved = owner; owner = undefined;
            native.add.call(receiver, moved, at);
          };
          check();
          const scopeSignal = AbortSignal.any([read.signal, otherRead.signal]);
          const result = await waitForRequest(Promise.resolve().then(() => consume(transfer, summary, scopeSignal)), scopeSignal);
          check();
          await this.#checkTip(snapshot, read); await opposite.#checkTip(other, otherRead);
          check();
          return result;
        } finally { owner?.free(); }
      }, stop);
    } finally { active = false; clearTimeout(timer); controller.abort(); }
  }
}

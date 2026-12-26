import {forkHeight, mainnet, publicNetwork} from "./public-network.js";
export {PUBLIC_SIGNET_ELECTRUM} from "./public-network.js";

type Chain = "bitcoin" | "purity";
/** Passed to the verifier unchanged; `position` counts from zero. */
export type MerkleProof = Readonly<{position: string; branch: readonly string[];
  coinbase?: Readonly<{tx_hex: string; branch: readonly string[]}>}>;
type ConfirmedOutput = Readonly<{txid: string; vout: number; height: number; amount_sat: number; block_hash?: string | null}>;
type SignetTip = Readonly<{height: string; tip_hash: string; activation_block_hash: string}>;
type HistoryTransaction = Readonly<{txid: string; height: number; block_hash: string; tx_hex: string; merkle?: MerkleProof}>;
export type SignetIndexedPosition = Readonly<{height: string; block_hash: string}>;

export class ElectrumIndexedReadUnavailableError extends Error {
  constructor(readonly path: "position" | "transaction" | "ancestry" | "ancestry-walk") { super(`Electrum ${path} unavailable`); }
}

export class SignetTipMovedError extends Error {
  constructor(message = "Electrum tip moved") {
    super(message);
    this.name = "SignetTipMovedError";
  }
}

const hash = /^[0-9a-f]{64}$/;
const maxHeight = 0xffffffff;
const maxMoney = 2_100_000_000_000_000;
/** Anyone can pay to a public script, so only the size of the replies keeps this list short. */
export const maxScriptRows = 16384;
const integer = (value: unknown, minimum: number, maximum: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;

function assertReadTip(value: Record<string, unknown>, tip: SignetTip, message: string) {
  if (!integer(value.tip_height, forkHeight, maxHeight) || typeof value.tip_hash !== "string" || !hash.test(value.tip_hash) ||
      value.tip_hash === tip.tip_hash && value.tip_height !== Number(tip.height)) throw Error(message);
  if (value.tip_hash !== tip.tip_hash) throw new SignetTipMovedError();
}

export async function readElectrumTipHeights(signal: AbortSignal, retryTemporaryFailure = false): Promise<Readonly<Record<Chain, number>>> {
  const request: RequestInit = {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), cache: "no-store", redirect: "error",
  };
  let response = await fetch(`/electrum/${publicNetwork}/tips`, request);
  if (retryTemporaryFailure && [502, 503, 504].includes(response.status)) {
    await new Promise<void>(resolve => setTimeout(resolve, 600));
    response = await fetch(`/electrum/${publicNetwork}/tips`, request);
  }
  if (!response.ok) throw Error("Electrum tips unavailable");
  const value = await response.json();
  signal.throwIfAborted();
  if (!value || !integer(value.bitcoin, forkHeight, maxHeight) || !integer(value.purity, forkHeight, maxHeight))
    throw Error("invalid Electrum tips");
  return {bitcoin: value.bitcoin, purity: value.purity};
}

async function query(path: "outputs" | "transaction" | "coinbase" | "ancestry" | "ancestry-walk" | "raw" | "position" | "positions" | "status" | "mempool" | "history" | "spend-time" | "broadcast" | "fee" | "headers" | "window" | "header-page", body: object, signal: AbortSignal, fetcher: typeof fetch) {
  signal.throwIfAborted();
  const response = await fetcher(`/electrum/${publicNetwork}/${path}`, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), cache: "no-store", redirect: "error",
  });
  if ((path === "position" || path === "transaction") && response.status === 502 ||
      (path === "ancestry" || path === "ancestry-walk") && (response.status === 404 || response.status === 502))
    throw new ElectrumIndexedReadUnavailableError(path);
  if (!response.ok) throw Error("Electrum " + path + " unavailable");
  const value = await response.json();
  signal.throwIfAborted();
  return value;
}

export async function readElectrumWindow(chain: Chain, signal: AbortSignal, fetcher: typeof fetch) {
  const value = await query("window", {chain}, signal, fetcher);
  if (!value || value.chain !== chain || typeof value.activation_block_hash !== "string" || !hash.test(value.activation_block_hash) ||
      !integer(value.tip_height, forkHeight, maxHeight) || typeof value.tip_hash !== "string" || !hash.test(value.tip_hash) ||
      typeof value.headers_hex !== "string" || !/^[0-9a-f]{1920}$/.test(value.headers_hex))
    throw Error("invalid Electrum tip window");
  return {activation_block_hash: value.activation_block_hash as string, height: String(value.tip_height),
    tip_hash: value.tip_hash as string, headers_hex: value.headers_hex as string};
}

export async function readElectrumHeaderPage(chain: Chain, start: number, count: number, signal: AbortSignal, fetcher: typeof fetch) {
  const value = await query("header-page", {chain, start, count}, signal, fetcher);
  if (!value || value.chain !== chain || typeof value.activation_block_hash !== "string" || !hash.test(value.activation_block_hash) ||
      !integer(value.tip_height, start, maxHeight) || typeof value.tip_hash !== "string" || !hash.test(value.tip_hash) ||
      value.start !== start || typeof value.headers_hex !== "string" || !/^(?:[0-9a-f]{160})+$/.test(value.headers_hex) ||
      value.headers_hex.length > count * 160)
    throw Error("invalid Electrum header page");
  return {activation_block_hash: value.activation_block_hash as string, height: value.tip_height as number,
    tip_hash: value.tip_hash as string, headers_hex: value.headers_hex as string, end: start + value.headers_hex.length / 160 - 1};
}

/** A mainnet row without a proof is refused here; the verifier checks the proof itself. */
function merkleProof(value: unknown): {merkle?: MerkleProof} {
  if (!mainnet) return {};
  const {position, branch, coinbase} = (value ?? {}) as Record<string, unknown>;
  const nodes = (branch: unknown): branch is string[] => Array.isArray(branch) && branch.length <= 32 &&
    branch.every(node => typeof node === "string" && hash.test(node));
  if (!integer(position, 0, maxHeight) || !nodes(branch)) throw Error("Electrum row has no Merkle proof");
  if (coinbase === undefined) return {merkle: {position: String(position), branch}};
  const first = (coinbase ?? {}) as Record<string, unknown>;
  if (!transactionHex(first.tx_hex) || !nodes(first.branch)) throw Error("Electrum row has no Merkle proof");
  return {merkle: {position: String(position), branch, coinbase: {tx_hex: first.tx_hex, branch: first.branch}}};
}

export async function readElectrumPositions(chain: Chain, tip: SignetTip, heights: readonly number[], signal: AbortSignal, fetcher: typeof fetch): Promise<SignetIndexedPosition[]> {
  const height = Number(tip.height), tip_hash = tip.tip_hash;
  const value = await query("positions", {chain, height, tip_hash, heights}, signal, fetcher);
  if (!value || value.chain !== chain || value.activation_block_hash !== tip.activation_block_hash || value.tip_height !== height ||
      value.tip_hash !== tip_hash || !Array.isArray(value.positions) || value.positions.length !== heights.length)
    throw Error("Electrum block positions differ from the selected Signet tip");
  return value.positions.map((row: Record<string, unknown>, i: number) => {
    if (!row || row.height !== heights[i] || typeof row.block_hash !== "string" || !hash.test(row.block_hash))
      throw Error("invalid Electrum block position");
    return {height: String(row.height), block_hash: row.block_hash};
  });
}

export async function readElectrumSpendTime(chain: Chain, tip: SignetTip, spend: SignetIndexedPosition, signal: AbortSignal, fetcher: typeof fetch) {
  const height = Number(tip.height), tip_hash = tip.tip_hash, spend_height = Number(spend.height);
  const value = await query("spend-time", {chain, height, tip_hash, spend_height, spend_hash: spend.block_hash}, signal, fetcher);
  if (!value || value.chain !== chain || value.activation_block_hash !== tip.activation_block_hash || value.tip_height !== height ||
      value.tip_hash !== tip_hash || value.height !== spend_height || value.block_hash !== spend.block_hash ||
      !integer(value.parent_mtp, 1, maxHeight) || !integer(value.block_mtp, value.parent_mtp, maxHeight))
    throw Error("invalid Electrum spend time");
  return {parent_mtp: String(value.parent_mtp), block_mtp: String(value.block_mtp)};
}

export async function readElectrumTip(chain: Chain, snapshot: SignetTip, signal: AbortSignal, fetcher: typeof fetch) {
  const value = await query("headers", {chain, known_tip: snapshot.tip_hash, known_height: Number(snapshot.height),
    tip_only: true}, signal, fetcher);
  if (!value || value.chain !== chain || typeof value.activation_block_hash !== "string" || !hash.test(value.activation_block_hash) ||
      !integer(value.tip_height, forkHeight, maxHeight) || typeof value.tip_hash !== "string" || !hash.test(value.tip_hash))
    throw Error("invalid Electrum tip observation");
  return {height: String(value.tip_height), tip_hash: value.tip_hash as string, activation_block_hash: value.activation_block_hash as string};
}

export async function readElectrumFeeRate(chain: Chain, tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch): Promise<bigint> {
  const value = await query("fee", {chain}, signal, fetcher);
  if (!value || value.chain !== chain || value.activation_block_hash !== tip.activation_block_hash ||
      value.tip_height !== Number(tip.height) || value.tip_hash !== tip.tip_hash || !integer(value.sat_per_vbyte, 1, maxMoney))
    throw Error("invalid Electrum fee estimate");
  return BigInt(value.sat_per_vbyte);
}

export async function broadcastElectrumTransaction(
  chain: Chain, tip: SignetTip, txid: string, raw: string, signal: AbortSignal, fetcher: typeof fetch,
): Promise<"accepted" | "unknown"> {
  const height = Number(tip.height);
  try {
    const value = await query("broadcast", {chain, txid, raw, height, tip_hash: tip.tip_hash}, signal, fetcher);
    if (value?.chain === chain && value.activation_block_hash === tip.activation_block_hash &&
        value.txid === txid && value.tip_height === height && value.tip_hash === tip.tip_hash && value.state === "accepted")
      return "accepted";
  } catch { signal.throwIfAborted(); }
  return "unknown";
}

async function electrumScriptHash(script: string) {
  if (script.length === 0 || script.length > 20000 || script.length % 2 || /[^0-9a-f]/.test(script))
    throw Error("invalid Electrum script");
  const bytes = Uint8Array.from(script.match(/../g)!, byte => Number.parseInt(byte, 16));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.reverse(), byte => byte.toString(16).padStart(2, "0")).join("");
}

function transactionHex(value: unknown): value is string {
  return typeof value === "string" && value.length >= 20 && value.length <= 8_000_000 &&
    value.length % 2 === 0 && !/[^0-9a-f]/.test(value);
}

export async function readElectrumWalletOutputs(
  chain: Chain, script: string, activation: string, signal: AbortSignal, fetcher = globalThis.fetch.bind(globalThis),
  includePositions = false,
) {
  if (!/^0014[0-9a-f]{40}$/.test(script) || !hash.test(activation)) throw Error("invalid Electrum wallet identity");
  const scripthash = await electrumScriptHash(script);
  const value = await query("outputs", {chain, scripthash, ...(includePositions ? {include_positions: true} : {})}, signal, fetcher);
  if (!value || value.chain !== chain || value.activation_block_hash !== activation || value.scripthash !== scripthash ||
      typeof value.tip_hash !== "string" || !hash.test(value.tip_hash) || !integer(value.height, forkHeight, maxHeight) ||
      !Array.isArray(value.outputs)) throw Error("invalid Electrum wallet observation");
  if (value.outputs.length > maxScriptRows) throw Error("Electrum script history is too large");
  const points = new Set<string>();
  const outputs = value.outputs.map((output: Record<string, unknown>): ConfirmedOutput => {
    if (!output || typeof output.txid !== "string" || !hash.test(output.txid) || !integer(output.vout, 0, maxHeight) ||
        !integer(output.height, 1, value.height) || !integer(output.amount_sat, 1, maxMoney))
      throw Error("invalid Electrum wallet output");
    const point = `${output.txid}:${output.vout}`;
    if (points.has(point)) throw Error("duplicate Electrum wallet output");
    points.add(point);
    const block = output.block_hash;
    if (includePositions && (output.height < forkHeight ? block !== null :
        typeof block !== "string" || !hash.test(block) || (output.height === value.height && block !== value.tip_hash)))
      throw Error("invalid Electrum wallet block position");
    return Object.freeze({txid: output.txid, vout: output.vout, height: output.height, amount_sat: output.amount_sat,
      ...(includePositions ? {block_hash: block as string | null} : {})});
  });
  const amount = outputs.reduce((sum: bigint, output: ConfirmedOutput) => sum + BigInt(output.amount_sat), 0n);
  if (amount > BigInt(maxMoney)) throw Error("invalid Electrum wallet balance");
  return Object.freeze({height: value.height as number, tip_hash: value.tip_hash as string,
    outputs: Object.freeze(outputs as ConfirmedOutput[]), amount_sat: amount.toString()});
}

function indexedTransaction(value: Record<string, unknown> | null, chain: Chain, height: number, tip: SignetTip,
  txid?: string, blockHash?: string) {
  if (!value || value.chain !== chain || value.activation_block_hash !== tip.activation_block_hash ||
      typeof value.txid !== "string" || !hash.test(value.txid) ||
      (txid === undefined ? value.position !== 0 : value.txid !== txid) ||
      !integer(value.position, 0, maxHeight) || value.height !== height || typeof value.block_hash !== "string" ||
      !hash.test(value.block_hash) || blockHash !== undefined && value.block_hash !== blockHash ||
      !integer(value.tip_height, height, maxHeight) ||
      !transactionHex(value.tx_hex))
    throw Error("invalid Electrum transaction observation");
  assertReadTip(value, tip, "invalid Electrum transaction observation");
  return {txid: value.txid, tx_hex: value.tx_hex, position: String(value.position), block_hash: value.block_hash,
    ...merkleProof(value.merkle)};
}

export async function readElectrumIndexedTransaction(
  chain: Chain, point: Readonly<{height: string; txid?: string; block_hash?: string}>,
  tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch,
) {
  const height = Number(point.height);
  const value = point.txid === undefined ? await query("coinbase", {chain, height}, signal, fetcher) :
    await query("transaction", {chain, txid: point.txid, height}, signal, fetcher);
  return indexedTransaction(value, chain, height, tip, point.txid, point.block_hash);
}

export async function readElectrumNearbyAncestor(txid: string, height: string, tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch) {
  const upper = Number(height);
  const value = await query("transaction", {chain: "bitcoin", txid, height: upper, ancestor_lookback: true}, signal, fetcher);
  if (!integer(value?.height, Math.max(forkHeight, upper - 32), upper - 1)) throw Error("invalid Electrum ancestor height");
  return {height: String(value.height), ...indexedTransaction(value, "bitcoin", value.height, tip, txid)};
}

export async function readElectrumPurityAncestor(txid: string, tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch) {
  const value = await query("ancestry", {chain: "purity", txid}, signal, fetcher);
  if (!integer(value?.height, 1, maxHeight)) throw Error("invalid Electrum ancestor height");
  return {height: String(value.height), ...indexedTransaction(value, "purity", value.height, tip, txid)};
}

export async function readElectrumPurityAncestryWalk(txid: string, tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch) {
  const value = await query("ancestry-walk", {chain: "purity", txid}, signal, fetcher);
  if (value?.chain !== "purity" || value.activation_block_hash !== tip.activation_block_hash ||
      !Array.isArray(value.transactions) ||
      value.transactions.length < 1 || value.transactions.length > 16 || value.transactions[0]?.txid !== txid)
    throw Error("invalid Electrum ancestry walk");
  assertReadTip(value, tip, "invalid Electrum ancestry walk");
  const seen = new Set<string>();
  let remaining = 2 * 1024 * 1024;
  return value.transactions.map((entry: Record<string, unknown>) => {
    if (!entry || typeof entry.txid !== "string" || seen.has(entry.txid) || !integer(entry.height, 1, Number(tip.height)))
      throw Error("invalid Electrum ancestry entry");
    seen.add(entry.txid);
    const row = indexedTransaction({...entry, chain: value.chain, activation_block_hash: value.activation_block_hash,
      tip_hash: value.tip_hash, tip_height: value.tip_height}, "purity", entry.height, tip, entry.txid);
    remaining -= row.tx_hex.length;
    if (remaining < 0) throw Error("Electrum ancestry walk exceeds byte budget");
    return {height: String(entry.height), ...row};
  }) as Awaited<ReturnType<typeof readElectrumPurityAncestor>>[];
}

export async function readElectrumRawTransaction(chain: Chain, txid: string, tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch) {
  const value = await query("raw", {chain, txid}, signal, fetcher);
  if (value?.chain !== chain || value.activation_block_hash !== tip.activation_block_hash || value.txid !== txid ||
      !transactionHex(value.tx_hex))
    throw Error("invalid Electrum raw transaction");
  assertReadTip(value, tip, "invalid Electrum raw transaction");
  return value.tx_hex;
}

export async function readElectrumTransactionPosition(
  chain: Chain, script: string, txid: string, tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch, vout?: string,
) {
  const scripthash = await electrumScriptHash(script);
  const target = {chain, txid, scripthash};
  const value = vout === undefined ? await query("position", target, signal, fetcher) :
    await query("status", {...target, vout:Number(vout)}, signal, fetcher);
  if (value?.chain !== chain || value.activation_block_hash !== tip.activation_block_hash || value.txid !== txid ||
      value.scripthash !== scripthash || typeof value.mempool !== "boolean" ||
      (vout !== undefined && (typeof value.available !== "boolean" || value.vout !== Number(vout))) ||
      (value.height === null ? value.block_hash !== null || (value.available === true && (!value.mempool || vout === undefined)) :
        value.mempool || !integer(value.height, 1, value.tip_height) || typeof value.block_hash !== "string" || !hash.test(value.block_hash)))
    throw Error("invalid Electrum transaction position");
  assertReadTip(value, tip, "invalid Electrum transaction position");
  return value.height === null ? {height:null, block_hash:null, mempool:value.mempool as boolean, available:value.available === true} :
    {height:String(value.height), block_hash:value.block_hash as string, mempool:false, available:value.available === true,
      ...merkleProof(value.merkle)};
}

export async function readElectrumContractMempool(
  chain: Chain, script: string, tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch,
): Promise<ReadonlyArray<{txid: string; tx_hex: string}>> {
  if (!/^0020[0-9a-f]{64}$/.test(script)) throw Error("invalid Signet contract script");
  const scripthash = await electrumScriptHash(script);
  const value = await query("mempool", {chain, scripthash}, signal, fetcher);
  if (value?.chain !== chain || value.activation_block_hash !== tip.activation_block_hash || value.scripthash !== scripthash ||
      !Array.isArray(value.transactions) || value.transactions.length > 32) throw Error("invalid Electrum contract mempool");
  assertReadTip(value, tip, "invalid Electrum mempool tip");
  let remaining = 7_900_000;
  const seen = new Set<string>();
  return value.transactions.map((row: Record<string, unknown>) => {
    if (!row || typeof row.txid !== "string" || !hash.test(row.txid) || seen.has(row.txid) || !transactionHex(row.tx_hex))
      throw Error("invalid Electrum mempool transaction");
    seen.add(row.txid);
    remaining -= row.tx_hex.length;
    if (remaining < 0) throw Error("Electrum mempool exceeds transaction byte budget");
    return {txid: row.txid, tx_hex: row.tx_hex};
  });
}

export async function readElectrumScriptHistory(
  chain: Chain, script: string, start: string, tip: SignetTip, signal: AbortSignal, fetcher: typeof fetch,
): Promise<HistoryTransaction[]> {
  const scripthash = await electrumScriptHash(script), height = Number(start), tipHeight = Number(tip.height);
  const value = await query("history", {chain, scripthash, height}, signal, fetcher);
  if (!value || value.chain !== chain || value.activation_block_hash !== tip.activation_block_hash ||
      value.scripthash !== scripthash || value.height !== height || value.tip_hash !== tip.tip_hash || value.tip_height !== tipHeight ||
      !Array.isArray(value.transactions)) throw Error("invalid Electrum history observation");
  if (value.transactions.length > maxScriptRows) throw Error("Electrum script history is too large");
  let length = 0;
  return value.transactions.map((entry: Record<string, unknown>) => {
    if (!entry || !integer(entry.height, height, tipHeight) || typeof entry.txid !== "string" || !hash.test(entry.txid) ||
        typeof entry.block_hash !== "string" || !hash.test(entry.block_hash) || !transactionHex(entry.tx_hex))
      throw Error("invalid Electrum history entry");
    length += entry.tx_hex.length;
    if (length > 7_900_000) throw Error("Electrum history exceeds transaction byte budget");
    return {height: entry.height, txid: entry.txid, block_hash: entry.block_hash, tx_hex: entry.tx_hex, ...merkleProof(entry.merkle)};
  });
}

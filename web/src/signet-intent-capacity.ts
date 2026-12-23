export type SignetIntentCapacity = Readonly<{
  format: "purity-signet-intent-capacity-v1"; wallet_id: string; nonce: string; claim_slot: string;
  prepared_digest: string; status: "reserved" | "completed"; reserved_bytes: string; reserve: string;
  funds_authorized: false; signing_authorized: false; broadcast_authorized: false;
}>;
const limit = 8 * 1024 * 1024;
const hash = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s) && s !== "0".repeat(64);
const invalid = () => Error("invalid Signet intent completion capacity");
export function reserveSignetIntentCapacity(wallet: string, nonce: string, claim: string, digest: string, inputBytes: number): SignetIntentCapacity {
  // Covers escaped event/context copies and both versions of the maker ledger.
  const size = inputBytes * 8 + 16384;
  if (!Number.isSafeInteger(inputBytes) || inputBytes <= 0 || size > limit) throw invalid();
  return validateSignetIntentCapacity(wallet, nonce, {format: "purity-signet-intent-capacity-v1", wallet_id: wallet, nonce,
    claim_slot: claim, prepared_digest: digest, status: "reserved", reserved_bytes: String(size), reserve: "0".repeat(size),
    funds_authorized: false, signing_authorized: false, broadcast_authorized: false});
}
export function validateSignetIntentCapacity(wallet: string, nonce: string, row: SignetIntentCapacity): SignetIntentCapacity {
  if (!row || Object.keys(row).sort().join() !== "broadcast_authorized,claim_slot,format,funds_authorized,nonce,prepared_digest,reserve,reserved_bytes,signing_authorized,status,wallet_id" ||
      row.format !== "purity-signet-intent-capacity-v1" || row.wallet_id !== wallet || row.nonce !== nonce ||
      ![wallet, nonce, row.prepared_digest].every(hash) ||
      !["maker-order", "signet-take", "signet-accept", "signet-control", "signet-reject"].some(p => row.claim_slot === p + "/" + wallet + "/" + nonce) ||
      typeof row.reserved_bytes !== "string" || !/^[1-9][0-9]{0,7}$/.test(row.reserved_bytes) ||
      Number(row.reserved_bytes) > limit || typeof row.reserve !== "string" ||
      row.funds_authorized !== false || row.signing_authorized !== false || row.broadcast_authorized !== false) throw invalid();
  if (row.status === "reserved" ? row.reserve.length !== Number(row.reserved_bytes) || /[^0]/.test(row.reserve) :
      row.status !== "completed" || row.reserve !== "") throw invalid();
  return Object.freeze(row);
}
type SizedRow = readonly [string, {ciphertext: ArrayBuffer}];
export function consumeSignetIntentCapacity(row: SignetIntentCapacity, before: readonly SizedRow[], after: readonly SizedRow[]): SignetIntentCapacity {
  validateSignetIntentCapacity(row.wallet_id, row.nonce, row);
  const capacitySlot = "intent-capacity/" + row.wallet_id + "/" + row.nonce, previous = new Map(before);
  if (row.status !== "reserved" || previous.size !== before.length || new Set(after.map(([slot]) => slot)).size !== after.length ||
      !after.some(([slot]) => slot === capacitySlot) || !after.some(([slot]) => slot === row.claim_slot) ||
      after.some(([slot]) => !previous.has(slot)) ||
      after.reduce((sum, [slot, value]) => sum + value.ciphertext.byteLength - previous.get(slot)!.ciphertext.byteLength, 0) > 0)
    throw Error("Signet completion exceeds its reserved capacity");
  return Object.freeze({...row, status: "completed", reserve: ""});
}

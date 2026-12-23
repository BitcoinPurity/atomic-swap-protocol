import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import canonicalize from "canonicalize";
export const fixture = JSON.parse(readFileSync(new URL("../../test-vectors/browser-chain.json", import.meta.url)));
const sha = (b) => createHash("sha256").update(b).digest();
export const hash = (hex) => Buffer.from(sha(sha(Buffer.from(hex, "hex")))).reverse().toString("hex");
export const profileId = (p) => { const tag = sha(Buffer.from("Purity/ChainProfile/v1")); return sha(Buffer.concat([tag, tag, Buffer.from(canonicalize(p))])).toString("hex"); };
export const hashes = fixture.proof.headers.map(hash);
export const txid = hash(fixture.transaction);
export function electrumEvidence(headers, now, heights) {
  const height = headers.length - 1;
  const time = raw => Buffer.from(raw, "hex").readUInt32LE(68);
  const times = headers.slice(-11).map(time).sort((a, b) => a - b);
  const tip = {
    hash: hash(headers.at(-1)), height: String(height), mtp: String(times[Math.floor(times.length / 2)]),
    block_time: String(time(headers.at(-1))), chainwork: ((BigInt(height) + 1n) * 2n).toString(16).padStart(64, "0"),
    observed_at_utc: now,
  };
  const positions = [...new Set([1, height, ...heights])].sort((a, b) => a - b)
    .map(at => ({ height: String(at), block_hash: hash(headers[at]) }));
  return { headers: [], observed_at_utc: now, electrum: { tip, positions } };
}
export function indexedTransaction(evidence, height, tx_hex, txid = hash(tx_hex)) {
  const { tip, positions } = evidence.electrum;
  const { block_hash } = positions.find(point => point.height === height);
  return {
    txid, wtxid: hash(tx_hex), tx_hex,
    location: { status: "confirmed", height, block_hash, confirmations: String(BigInt(tip.height) - BigInt(height) + 1n) },
  };
}
export const config = (endpoint = "https://chain.example/v1/query") => ({ endpoint, profile_json: JSON.stringify(fixture.profile), expected_profile_id: profileId(fixture.profile), max_age_seconds: "30", timeout_ms: 30000, max_headers: 10001 });
export function headerResult(requested) {
  const height = hashes.indexOf(requested); if (height < 0) throw Error("unknown header");
  const raw = Buffer.from(fixture.proof.headers[height], "hex");
  return { hash: requested, height, version: raw.readInt32LE(0), merkleroot: Buffer.from(raw.subarray(36, 68)).reverse().toString("hex"), time: raw.readUInt32LE(68), bits: raw.readUInt32LE(72).toString(16).padStart(8, "0"), nonce: raw.readUInt32LE(76), ...(height ? { previousblockhash: hashes[height - 1] } : {}), chainwork: "00".repeat(32), mediantime: 0, confirmations: 999 };
}
export function result(request) {
  switch (request.op) {
    case "tip": return { chain: "regtest", blocks: 4, bestblockhash: hashes[4], chainwork: "00".repeat(32), mediantime: 0 };
    case "header": return headerResult(request.hash);
    case "block": if (request.hash !== hashes[2]) throw Error("unknown block"); return fixture.block;
    case "transaction": if (request.txid !== txid || request.block_hint !== hashes[2]) throw Error("unknown transaction"); return { txid, hex: fixture.transaction, blockhash: hashes[2] };
    default: throw Error("unexpected request");
  }
}
export const envelope = (request, id = profileId(fixture.profile)) => ({ version: "experimental-1", profile: id, network: "regtest", result: result(request) });
export function indexedEnvelope(request) {
  const tip = {hash:hashes[4],height:"4",mtp:String(Number(fixture.now)-8800),block_time:String(headerResult(hashes[4]).time),
    chainwork:"0".repeat(63)+"a",observed_at_utc:fixture.now};
  let result;
  switch (request.op) {
    case "tip":
      result = {chain:"regtest",source:"electrum",blocks:4,bestblockhash:tip.hash};
      break;
    case "electrum_positions":
      if (request.expected_tip_hash !== tip.hash) throw Error("wrong Electrum tip");
      result = {tip_hash:tip.hash,tip_height:tip.height,tip,
        positions:request.heights.map(height=>({height,block_hash:hashes[Number(height)]}))};
      break;
    case "electrum_transaction":
      if (request.expected_tip_hash !== tip.hash || request.txid !== txid || request.height !== "2") throw Error("unknown indexed transaction");
      result = {format:"regtest-electrum-transaction-v1",tip,transaction:{txid,wtxid:txid,tx_hex:fixture.transaction,
        location:{status:"confirmed",block_hash:hashes[2],height:"2",confirmations:"3"}}};
      break;
    default:
      throw Error("unexpected non-Electrum request");
  }
  return {version:"experimental-1",profile:profileId(fixture.profile),network:"regtest",result};
}

export function fakeFetch(transform = (value) => value, provide = envelope) {
  const calls = [];
  const fetcher = async (url, options) => {
    const request = JSON.parse(options.body); calls.push({ url, options, request });
    return new Response(JSON.stringify(transform(provide(request), request, calls)), { headers: { "content-type": "application/json" } });
  };
  return { fetcher, calls };
}

import {createRequire} from 'node:module';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
import {electrumEvidence, hash, profileId } from './browser-chain.mjs';
export function branchEnvelope(branch) {
  const hashes = branch.headers.map(hash), id = profileId(branch.profile);
  return query => {
    let result;
    if (query.op === 'tip') result = { chain: 'regtest', blocks: branch.tipHeight, bestblockhash: hashes.at(-1) };
    else if (query.op === 'block') result = branch.blocks[hashes.indexOf(query.hash) - 1];
    else if (query.op === 'header') {
      const at = hashes.indexOf(query.hash), h = Buffer.from(branch.headers[at], 'hex');
      result = { hash: query.hash, height: at, version: h.readInt32LE(0), merkleroot: Buffer.from(h.subarray(36,68)).reverse().toString('hex'), time: h.readUInt32LE(68), bits: h.readUInt32LE(72).toString(16).padStart(8,'0'), nonce: h.readUInt32LE(76), ...(at ? { previousblockhash: hashes[at-1] } : {}) };
    } else if (query.op === 'transaction') {
      const at = hashes.indexOf(query.block_hint), tx = branch.transactions[at - 1]?.find(tx => (branch.txids?.[tx]??hash(tx)) === query.txid);
      result = { txid: query.txid, hex: tx, blockhash: query.block_hint };
    } else if (query.op === 'fee_policy') {
      const now=String(Buffer.from(branch.headers.at(-1),'hex').readUInt32LE(68)+1),tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(branch.profile),JSON.stringify(electrumEvidence(branch.headers,now,[])),now,'30'));
      result={source:'core_fee_policy_hint',requested_blocks:query.blocks,tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork,mempool_min_sat_per_kvb:'1000',relay_min_sat_per_kvb:'1000',estimate:null,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};
    } else if (query.op === 'outpoint_status') {
      result = {error:'unsupported_operation'};
    } else throw Error('unexpected isolated-input query');
    return { version: 'experimental-1', profile: id, network: 'regtest', result };
  };
}
export function readerConfig(branch, extra = {}) {
  return { endpoint: 'https://chain.example/v1/query', profile_json: JSON.stringify(branch.profile), expected_profile_id: profileId(branch.profile), max_age_seconds: '30', timeout_ms: 30000, ...extra };
}
export function locatorFor(branch, rootOnly = false) {
  const descendant = !rootOnly && branch.transactions.at(-1).length === 2;
  return { root_height:'1', root_vout:'0', outpoint_txid: descendant ? hash(branch.transactions.at(-1).at(-1)) : branch.rootTxid, outpoint_vout:'0', steps: descendant ? [{ txid: hash(branch.transactions.at(-1).at(-1)), height: String(branch.tipHeight), next_output_vout:'0' }] : [] };
}

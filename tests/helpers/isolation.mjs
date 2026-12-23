import { createHash } from 'node:crypto';
import { fixture, hash, electrumEvidence, indexedTransaction } from './browser-chain.mjs';
const sha = b => createHash('sha256').update(b).digest();
const double = b => sha(sha(b));
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
export function branch(chain, label, tipHeight = 101, descendant = false, rootScript, firstBlockUtc, descendantScript) {
  const headers = [Buffer.from(fixture.proof.headers[0], 'hex')], blocks = [], transactions = [];
  let rootTxid;
  for (let height = 1; height <= tipHeight; height++) {
    const heightScript = height <= 16 ? Buffer.from([0x50 + height]) : Buffer.from([1, height]);
    const script = Buffer.concat([heightScript, Buffer.from([1, label])]);
    const selectedScript = typeof rootScript === 'function' ? rootScript(height) : rootScript;
    const outputScript = selectedScript ? Buffer.from(selectedScript, 'hex') : Buffer.concat([Buffer.from([0, 20]), Buffer.alloc(20, label)]);
    const cb = Buffer.concat([u32(2), Buffer.from([1]), Buffer.alloc(32), u32(0xffffffff), Buffer.from([script.length]), script, u32(0xffffffff), Buffer.from([1]), u64(5000000000), Buffer.from([outputScript.length]), outputScript, u32(0)]);
    if (height === 1) rootTxid = hash(cb.toString('hex'));
    const txs = [cb];
    if (descendant && height === 101) { const payment = descendantScript ? Buffer.from(descendantScript, 'hex') : Buffer.concat([Buffer.from([0, 20]), Buffer.alloc(20, label)]); txs.push(Buffer.concat([u32(2), Buffer.from([1]), Buffer.from(rootTxid, 'hex').reverse(), u32(0), Buffer.from([0]), u32(0xfffffffd), Buffer.from([1]), u64(4999999000), Buffer.from([payment.length]), payment, u32(0)])); }
    const merkle = txs.length === 1 ? double(cb) : double(Buffer.concat(txs.map(double)));
    const h = Buffer.concat([u32(4), double(headers.at(-1)), merkle, u32((firstBlockUtc ?? headers[0].readUInt32LE(68) + 600) + (height - 1) * 600), u32(0x207fffff), u32(0)]);
    for (let nonce = 0; ; nonce++) { h.writeUInt32LE(nonce, 76); if (BigInt(`0x${hash(h.toString('hex'))}`) <= (0x7fffffn << 232n)) break; }
    headers.push(h); blocks.push(Buffer.concat([h, Buffer.from([txs.length]), ...txs]).toString('hex')); transactions.push(txs.map(tx => tx.toString('hex')));
  }
  const profile = structuredClone(fixture.profile); profile.chain = chain; profile.identity.anchor_hash = hash(headers[1].toString('hex'));
  return { profile, headers: headers.map(h => h.toString('hex')), blocks, transactions, rootTxid, tipHeight };
}
export const intended = branch('bitcoin', 11), opposite = branch('purity', 12);
export const now = String(Buffer.from(intended.headers.at(-1), 'hex').readUInt32LE(68) + 3600);
export function request(a = intended, b = opposite) {
  const tx = a.transactions.at(-1).at(-1), descendant = a.transactions.at(-1).length === 2;
  return { root_height: '1', root_vout: '0', intended_root_block_hex: a.blocks[0], opposite_root_block_hex: b.blocks[0],
    steps: descendant ? [{ transaction_hex: tx, block_hex: a.blocks.at(-1), height: String(a.tipHeight), next_output_vout: '0' }] : [],
    outpoint_txid: descendant ? hash(tx) : a.rootTxid, outpoint_vout: '0', min_root_height: '0', min_root_depth: '2' };
}

export function indexedIsolation(a = intended, b = opposite) {
  const aEvidence = electrumEvidence(a.headers, now, []);
  const bEvidence = electrumEvidence(b.headers, now, []);
  const root = indexedTransaction(aEvidence, '1', a.transactions[0][0]);
  const other = indexedTransaction(bEvidence, '1', b.transactions[0][0]);
  const coinbase = (evidence, transaction) => ({
    format: 'regtest-electrum-coinbase-v1', tip: evidence.electrum.tip, transaction,
  });
  const descendant = a.transactions.at(-1).length === 2
    ? indexedTransaction(aEvidence, String(a.tipHeight), a.transactions.at(-1).at(-1))
    : null;
  const outpoint = (funding, spender) => ({
    format: 'regtest-electrum-outpoint-v1', tip: aEvidence.electrum.tip,
    txid: funding.txid, vout: '0', script_pubkey: funding.tx_hex.slice(-52, -8),
    available: spender === null, funding, spender,
    spend_parent_mtp: spender === null ? null : aEvidence.electrum.tip.mtp,
  });
  const terminal = descendant ?? root;
  return {
    a: a.profile, b: b.profile, aEvidence, bEvidence,
    request: {
      txid: terminal.txid, vout: '0', min_root_height: '0', min_root_depth: '2',
      proof: {
        root_height: '1', root_vout: '0', intended_coinbase: coinbase(aEvidence, root),
        opposite_coinbase: coinbase(bEvidence, other),
        steps: descendant ? [{ txid: descendant.txid, height: descendant.location.height, next_output_vout: '0', previous: outpoint(root, descendant) }] : [],
        terminal: outpoint(terminal, null),
      },
    },
  };
}

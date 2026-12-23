import {createHash} from 'node:crypto';

const wireHash = bytes => createHash('sha256')
  .update(createHash('sha256').update(bytes).digest()).digest().reverse().toString('hex');

export function fixtureTransactions(blockHex, height) {
  const block = Buffer.from(blockHex, 'hex');
  const block_hash = wireHash(block.subarray(0, 80));
  let offset = 80;
  const take = length => {
    const start = offset;
    offset += length;
    if (offset > block.length) throw Error('truncated Signet fixture');
    return block.subarray(start, offset);
  };
  const size = () => {
    const marker = take(1)[0];
    if (marker < 253) return marker;
    if (marker === 253) return take(2).readUInt16LE();
    if (marker === 254) return take(4).readUInt32LE();
    throw Error('oversized Signet fixture field');
  };
  const count = size();
  const transactions = [];
  for (let index = 0; index < count; index++) {
    const start = offset, version = take(4);
    const witness = block[offset] === 0 && block[offset + 1] === 1;
    if (witness) take(2);
    const base = offset, inputs = [], outputs = [], inputCount = size();
    for (let input = 0; input < inputCount; input++) {
      const txid = Buffer.from(take(32)).reverse().toString('hex');
      const vout = take(4).readUInt32LE();
      inputs.push(txid + '/' + vout);
      take(size());
      take(4);
    }
    const outputCount = size();
    for (let output = 0; output < outputCount; output++) {
      take(8);
      outputs.push(take(size()).toString('hex'));
    }
    const baseEnd = offset;
    if (witness) {
      for (let input = 0; input < inputCount; input++) {
        const items = size();
        for (let item = 0; item < items; item++) take(size());
      }
    }
    const locktime = take(4), bytes = block.subarray(start, offset);
    const txid = wireHash(witness ? Buffer.concat([version, block.subarray(base, baseEnd), locktime]) : bytes);
    transactions.push({txid, wtxid: wireHash(bytes), height, block_hash, tx_hex: bytes.toString('hex'), inputs, outputs});
  }
  if (offset !== block.length) throw Error('unexpected trailing Signet fixture data');
  return transactions;
}

export function indexedSignetScript({chain, proofs, blocks, script, startHeight}) {
  const tip_height = 327021 + proofs.length;
  const tracked = new Map();
  for (let height = Number(startHeight); height <= tip_height; height++) {
    for (const transaction of fixtureTransactions(blocks[height], height)) {
      for (const input of transaction.inputs) {
        const origin = tracked.get(input);
        if (origin) origin.spend = transaction;
      }
      for (const [index, output] of transaction.outputs.entries()) {
        if (output === script) tracked.set(transaction.txid + '/' + index, {transaction});
      }
    }
  }
  const transactions = new Map();
  for (const {transaction, spend} of tracked.values()) {
    transactions.set(transaction.txid, transaction);
    if (spend) transactions.set(spend.txid, spend);
  }
  return {chain,
    activation_block_hash: wireHash(Buffer.from(proofs[0].header_hex, 'hex')),
    tip_height, tip_hash: wireHash(Buffer.from(proofs.at(-1).header_hex, 'hex')),
    scripthash: createHash('sha256').update(Buffer.from(script, 'hex')).digest().reverse().toString('hex'),
    height: Number(startHeight),
    transactions: [...transactions.values()].map(({txid, height, block_hash, tx_hex}) => ({txid, height, block_hash, tx_hex})),
  };
}

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {secp256k1} from '@noble/curves/secp256k1.js';

const {prevout, scalar, recipient = scalar, fee} = JSON.parse(readFileSync(0, 'utf8'));
const hash = (name, bytes) => createHash(name).update(bytes).digest();
const double = bytes => hash('sha256', hash('sha256', bytes));
const witnessKey = number => {
  assert([10, 20, 50, 60].includes(number), 'public fixture key required');
  const key = Buffer.alloc(32);
  key[31] = number;
  const publicKey = Buffer.from(secp256k1.getPublicKey(key));
  const keyHash = hash('ripemd160', hash('sha256', publicKey));
  return {key, publicKey, keyHash};
};
const {key, publicKey, keyHash} = witnessKey(scalar);
const destination = Buffer.concat([Buffer.from('0014', 'hex'), witnessKey(recipient).keyHash]);
assert.equal(prevout.script_pubkey, '0014' + keyHash.toString('hex'));
const field = bytes => Buffer.concat([Buffer.from([bytes.length]), bytes]);
const outputIndex = Buffer.alloc(4);
outputIndex.writeUInt32LE(Number(prevout.vout));
const outpoint = Buffer.concat([Buffer.from(prevout.txid, 'hex').reverse(), outputIndex]);
const amount = Buffer.alloc(8);
amount.writeBigUInt64LE(BigInt(prevout.amount_sat));
const outputAmount = Buffer.alloc(8);
outputAmount.writeBigUInt64LE(BigInt(prevout.amount_sat) - BigInt(fee));
const output = Buffer.concat([outputAmount, field(destination)]);
const version = Buffer.from('02000000', 'hex');
const sequence = Buffer.from('fdffffff', 'hex');
const lockTime = Buffer.alloc(4);
const scriptCode = Buffer.concat([Buffer.from('76a914', 'hex'), keyHash, Buffer.from('88ac', 'hex')]);
const sighash = double(Buffer.concat([version, double(outpoint), double(sequence), outpoint,
  field(scriptCode), amount, sequence, double(output), lockTime, Buffer.from('01000000', 'hex')]));
const signature = Buffer.concat([
  Buffer.from(secp256k1.sign(sighash, key, {prehash: false, format: 'der'})), Buffer.from([1]),
]);
const body = Buffer.concat([Buffer.from([1]), outpoint, Buffer.from([0]), sequence, Buffer.from([1]), output]);
const txid = double(Buffer.concat([version, body, lockTime])).reverse().toString('hex');
const raw = Buffer.concat([version, Buffer.from([0, 1]), body, Buffer.from([2]),
  field(signature), field(publicKey), lockTime]).toString('hex');
console.log(JSON.stringify({txid, raw, output: [destination.toString('hex'), Number(outputAmount.readBigUInt64LE())]}));

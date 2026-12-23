import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import test from 'node:test';

const hex = s => Buffer.from(s, 'hex');
const hash = b => createHash('sha256').update(b).digest();
const hash256 = b => hash(hash(b));
const hash160 = b => createHash('ripemd160').update(hash(b)).digest();

// Independent reader of these deliberately small fixtures, not a general transaction decoder.
function decodeFixture(raw) {
  let p = 0;
  const read = n => { assert(p + n <= raw.length); const b = raw.subarray(p, p += n); return b; };
  const shortSize = () => { const n = read(1)[0]; assert(n < 253); return n; };
  const variable = () => read(shortSize());
  const version = read(4); assert.equal(version.readUInt32LE(), 2);
  assert.equal(read(2).toString('hex'), '0001');
  assert.equal(shortSize(), 1);
  const outpoint = read(36), scriptSig = variable(), sequence = read(4);
  assert.equal(scriptSig.length, 0); assert.equal(sequence.readUInt32LE(), 0xfffffffd);
  const count = shortSize(), start = p, outputs = [];
  for (let i = 0; i < count; i++) outputs.push({ amount: read(8).readBigUInt64LE(), script: variable() });
  const serializedOutputs = raw.subarray(start, p);
  const witnessStart = p;
  const witnessCount = shortSize(), witness = [];
  for (let i = 0; i < witnessCount; i++) witness.push(variable());
  const locktime = read(4); assert.equal(p, raw.length);
  const stripped = Buffer.concat([version, raw.subarray(6, witnessStart), locktime]);
  return { version, outpoint, sequence, outputs, serializedOutputs, witness, locktime, stripped };
}

test('raw witness transactions independently reconstruct BIP143 and contractual branches', () => {
  const v = JSON.parse(readFileSync(new URL('../../test-vectors/htlc.json', import.meta.url)));
  let funding;
  for (const fixture of v.transactions) {
    const tx = decodeFixture(hex(fixture.raw_hex));
    assert.equal(tx.stripped.toString('hex'), fixture.stripped_hex);
    assert.equal(Buffer.from(hash256(tx.stripped)).reverse().toString('hex'), fixture.txid);
    const amount = Buffer.alloc(8); amount.writeBigUInt64LE(BigInt(fixture.input_amount));
    const code = hex(fixture.script_code);
    const preimage = Buffer.concat([tx.version, hash256(tx.outpoint), hash256(tx.sequence), tx.outpoint, Buffer.from([code.length]), code, amount, tx.sequence, hash256(tx.serializedOutputs), tx.locktime, hex('01000000')]);
    assert.equal(preimage.toString('hex'), fixture.sighash_preimage);
    assert.equal(hash256(preimage).toString('hex'), fixture.sighash);
    const witnessSig = tx.witness[0]; assert.equal(witnessSig.at(-1), 1);
    assert(secp256k1.verify(witnessSig.subarray(0, -1), hash256(preimage), hex(fixture.signing_pubkey), { prehash: false, format: 'der' }));
    assert(tx.outputs.reduce((n, o) => n + o.amount, 0n) < BigInt(fixture.input_amount));
    if (fixture.name === 'funding') {
      funding = fixture;
      assert.equal(tx.outputs.length, 2);
      assert.equal(tx.outputs[0].script.toString('hex'), v.script_pubkey);
      assert.equal(tx.outputs[1].script.toString('hex'), `0014${hash160(tx.witness[1]).toString('hex')}`);
      assert(tx.outputs[1].amount >= 10000n);
    } else if (fixture.name === 'redeem' || fixture.name === 'refund') {
      assert.equal(tx.outpoint.subarray(0, 32).toString('hex'), Buffer.from(hex(funding.txid)).reverse().toString('hex'));
      assert.equal(tx.witness.at(-1).toString('hex'), v.witness_script);
      if (fixture.name === 'redeem') {
        assert.equal(tx.witness.length, 4);
        assert.equal(tx.witness[1].length, 32);
        assert.equal(hash(tx.witness[1]).toString('hex'), v.secret_hash);
        assert.equal(tx.witness[2].toString('hex'), '01');
        assert.equal(tx.locktime.readUInt32LE(), 0);
      } else {
        assert.equal(tx.witness.length, 3);
        assert.equal(tx.witness[1].length, 0);
        assert.equal(tx.locktime.readUInt32LE(), Number(v.refund_locktime));
      }
    } else {
      assert.equal(tx.outputs.length, 1);
      assert.equal(tx.outpoint.toString('hex'), decodeFixture(hex(funding.raw_hex)).outpoint.toString('hex'));
      assert.equal(tx.outputs[0].script.toString('hex'), `0014${hash160(tx.witness[1]).toString('hex')}`);
    }
  }
});

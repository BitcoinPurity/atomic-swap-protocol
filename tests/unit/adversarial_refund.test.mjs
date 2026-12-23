import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import test from 'node:test';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {buildAdversarialRefund} from '../regtest/adversarial_refund.mjs';
import {verifyAdversarialRefund} from '../regtest/verify_native_late_redeem.mjs';

const publicScalars=[10,11,12,20,30,31,32,33];
function request(role) {
 const {report:p}=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-funded-abort-2026-10-08/'+role+'-history-final.json.gz')));
 const terms=p.accept.payload.settlement,term=terms.first;
 const scalar=publicScalars.find(n=>{
  const key=Buffer.alloc(32);key[31]=n;
  return Buffer.from(secp256k1.getPublicKey(key,true)).toString('hex')===term.refund_pubkey;
 });
 return {profile:p.chain_profiles[p.reverse?'bitcoin':'purity'],terms,
  funding:p.first_funding,fee:'500',scalar};
}

test('offline adversarial refunds bind both native chain directions without carrying a secret',()=>{
 for(const role of ['maker','taker']) {
  const r=request(role),candidate=buildAdversarialRefund(r);
  assert.match(candidate.raw_hex,/^[0-9a-f]+$/);assert.match(candidate.txid,/^[0-9a-f]{64}$/);
  assert.equal(candidate.fee_sat,'500');assert.equal(candidate.funding_txid,r.funding.frozen_funding.txid);
  assert.equal(candidate.locktime,r.terms.first.refund_locktime);
  assert.equal(candidate.sequence,0xfffffffd);
  assert.equal(candidate.destination,r.terms.first.refund_script);
  assert.equal(candidate.amount_sat,(BigInt(r.terms.first.amount)-500n).toString());
  assert(!Object.keys(candidate).some(k=>k.includes('secret')));
  assert.equal(verifyAdversarialRefund(candidate,r.terms,r.funding),500n);
 }
});

test('independent adversarial refund decoder rejects malformed binding and signature commitments',()=>{
 for(const role of ['maker','taker'])for(const change of [
  c=>{c.txid='00'.repeat(32);},c=>{c.funding_txid='00'.repeat(32);},
  c=>{c.locktime=String(BigInt(c.locktime)+1n);},c=>{c.sequence=0xffffffff;},
  c=>{c.destination='0014'+'00'.repeat(20);},c=>{c.fee_sat='501';},
  c=>{c.amount_sat=String(BigInt(c.amount_sat)-1n);},c=>{c.raw_hex=c.raw_hex.slice(0,-2)+'00';},
 ]) {
  const r=request(role),candidate=buildAdversarialRefund(r);change(candidate);
  assert.throws(()=>verifyAdversarialRefund(candidate,r.terms,r.funding));
 }
 for(const role of ['maker','taker']) {
  const r=request(role),candidate=buildAdversarialRefund(r);
  assert.throws(()=>verifyAdversarialRefund(candidate,{...r.terms,first:{...r.terms.first,
   amount:String(BigInt(r.terms.first.amount)+1n)}},r.funding),/BIP143 refund signature/);
 }
});

test('offline adversarial refund fixture rejects network key amount and funding mismatches',()=>{
 for(const role of ['maker','taker'])for(const mutate of [
  r=>{r.profile.network='mainnet';},r=>{r.scalar=1;},r=>{r.scalar=publicScalars.find(n=>n!==r.scalar);},
  r=>{r.fee='0';},r=>{r.fee='1.5';},r=>{r.fee=500;},r=>{r.fee=r.terms.first.amount;},
  r=>{r.fee=(BigInt(r.terms.first.fee_cap)+1n).toString();},
  r=>{r.terms.first.refund_pubkey=r.terms.first.redeem_pubkey;},
  r=>{r.terms.first.amount=(BigInt(r.terms.first.amount)+1n).toString();},
  r=>{r.terms.first.chain_profile='00'.repeat(32);},
  r=>{r.funding.frozen_funding.txid='00'.repeat(32);},
  r=>{r.funding.frozen_funding.raw_hex='00';},
 ]) {
  const r=request(role);mutate(r);assert.throws(()=>buildAdversarialRefund(r));
 }
});

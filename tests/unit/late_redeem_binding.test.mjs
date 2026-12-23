import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import test from 'node:test';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {buildAdversarialRefund} from '../regtest/adversarial_refund.mjs';
import {verifyAdversarialRefund,verifyNativeLateRedeem} from '../regtest/verify_native_late_redeem.mjs';

function fixture() {
 const {report:p}=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-funded-abort-2026-10-08/maker-history-final.json.gz')));
 const terms=p.accept.payload.settlement,funding=p.first_funding;
 const scalar=[10,11,12,20,30,31,32,33].find(n=>{
  const k=Buffer.alloc(32);k[31]=n;return Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===terms.first.refund_pubkey;
 });
 const profile=p.chain_profiles.purity,candidate=buildAdversarialRefund({profile,terms,funding,fee:'500',scalar});
 return {terms,funding,profile,candidate};
}

test('refund verifier requires canonical byte hex rather than Buffer truncation',()=>{
 const {candidate,terms,funding}=fixture();
 for(const raw of [candidate.raw_hex+'g0',candidate.raw_hex+'a',candidate.raw_hex.toUpperCase()])
  assert.throws(()=>verifyAdversarialRefund({...candidate,raw_hex:raw},terms,funding));
});

test('native late evidence rejects a chain profile outside the signed commitment before header processing',()=>{
 const {candidate,terms,funding,profile}=fixture();
 for(const changed of [{...profile,chain:'bitcoin'},{...profile,network:'mainnet'},
  {...profile,runtime_enabled:false},{...profile,decimals:'9'}]) {
  const p={reverse:false,accept:{payload:{settlement:terms}},funding_preparation:{first:funding},
   settlement:{late_first_redeem:{scope:'native-late-first-redeem-v1',mode:'equal',candidate,
    chain:{profile:changed,headers:[],tip:{}}}}};
  assert.throws(()=>verifyNativeLateRedeem(p),/chain profile commitment/);
 }
});

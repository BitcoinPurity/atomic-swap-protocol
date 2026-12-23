import test from 'node:test';
import assert from 'node:assert/strict';
import {reserveSignetIntentCapacity,validateSignetIntentCapacity,consumeSignetIntentCapacity} from '../../web/dist/signet-intent-capacity.js';
const wallet='11'.repeat(32),nonce='22'.repeat(32),digest='33'.repeat(32);
const record=()=>reserveSignetIntentCapacity(wallet,nonce,`signet-accept/${wallet}/${nonce}`,digest,3000);
const sealed=n=>({iv:'00'.repeat(12),ciphertext:new ArrayBuffer(n+16)});
test('completed intent and ledger growth consume only their own reservation, with no new rows',()=>{
 const r=record(),slot=`intent-capacity/${wallet}/${nonce}`,claim=r.claim_slot,ledger=`signet-ledger/${wallet}/${'44'.repeat(32)}`;
 const before=[[claim,sealed(3000)],[ledger,sealed(1000)],[slot,sealed(r.reserve.length+500)]];
 const after=[[claim,sealed(15000)],[ledger,sealed(5000)],[slot,sealed(500)]];
 const completed=consumeSignetIntentCapacity(r,before,after);
 assert.equal(completed.status,'completed');assert.equal(completed.reserve,'');
 assert.equal(validateSignetIntentCapacity(wallet,nonce,completed).prepared_digest,digest);
 assert.throws(()=>consumeSignetIntentCapacity(r,before,[[claim,sealed(50000)],[ledger,sealed(5000)],[slot,sealed(500)]]));
 assert.throws(()=>consumeSignetIntentCapacity(r,before,[...after,['other',sealed(1)]]));
 assert.throws(()=>consumeSignetIntentCapacity(completed,before,after));
});
test('capacity is bounded before allocation and cannot grant protocol permissions or another nonce',()=>{
 const r=record();assert.equal(validateSignetIntentCapacity(wallet,nonce,r),r);
 assert.throws(()=>reserveSignetIntentCapacity(wallet,nonce,r.claim_slot,digest,8*1024*1024));
 assert.throws(()=>reserveSignetIntentCapacity(wallet,nonce,r.claim_slot,digest,NaN));
 for(const patch of [{status:'signed'},{reserve:''},{reserved_bytes:'01'},{claim_slot:`watch/${wallet}/${nonce}`},
  {prepared_digest:'00'},{nonce:'99'.repeat(32)},{funds_authorized:true},{signing_authorized:true},
  {status:'completed',reserve:'0'},{extra:0}])assert.throws(()=>validateSignetIntentCapacity(wallet,nonce,{...r,...patch}));
 assert.throws(()=>validateSignetIntentCapacity(wallet,'99'.repeat(32),r));
 for(const prefix of ['maker-order','signet-take','signet-accept','signet-control','signet-reject'])
  assert.equal(reserveSignetIntentCapacity(wallet,nonce,`${prefix}/${wallet}/${nonce}`,digest,10).claim_slot,`${prefix}/${wallet}/${nonce}`);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {peerPublicEnvironment,w} from '../helpers/browser-peer-public-receipt.mjs';
import {preparePeerPublicReceipt} from '../../web/dist/peer-public-receipt.js';
import {reviewSavedPublicReceiptPair} from '../../web/dist/public-receipt-pair.js';
async function setup(...args){const e=await peerPublicEnvironment(...args),before=await e.writer.read(),meta=JSON.parse(w.browser_public_receipt_subscription(e.context,e.actor,'ws://127.0.0.1:18877/ws')),d=preparePeerPublicReceipt(before.snapshot,w,before.revision,'1',{event_json:JSON.stringify(e.peerPublic),source:{relay_url:meta.relay_url,subscription_id:'pair',cursor:'92:1',source_id:meta.source_id,filter_hash:meta.filter_hash},now_utc:e.f.now,receive_public_receipts:()=>true});await e.writer.commit(before.revision,d.next);return {...e,options:{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,clock:()=>e.f.now}};}
test('saved pair review returns frozen current dual signatures in all eight mappings without modifying funds state histories or outbox',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){const e=await setup(side,party,leg),before=await e.writer.read(),pair=await reviewSavedPublicReceiptPair(e.writer,w,e.options);assert.equal(pair.format,'purity-browser-saved-public-receipt-pair-v1');assert.equal(pair.receipt_id,e.proof.receipt_id);assert(Object.isFrozen(pair)&&Object.isFrozen(pair.receipt_body));assert.deepEqual(await e.writer.read(),before);}
});
test('initial pair clock is canonical before any chain reads and cannot be repaired by a later clock sample',async()=>{
 const e=await setup();e.calls.length=0;let tick=0;await assert.rejects(reviewSavedPublicReceiptPair(e.writer,w,{...e.options,clock:()=>++tick===1?'00'+e.f.now:e.f.now}));assert.deepEqual(e.calls,[]);
});
test('live pair rejects expired saved signatures and cold or paused snapshots while retaining original claim and own signature',async()=>{
 const e=await setup(),before=await e.writer.read();e.f.now=e.peerPublic.expires_at;await assert.rejects(reviewSavedPublicReceiptPair(e.writer,w,e.options));assert.deepEqual(await e.writer.read(),before);const f=await setup(),original=f.saved();for(const change of [s=>s.state.recovery_only=true,s=>s.runtime.watch.paused=true]){const bad=structuredClone(original);change(bad);f.replace(bad);await assert.rejects(reviewSavedPublicReceiptPair(f.writer,w,f.options));assert.deepEqual(f.saved().private_material.peer_public_receipts,original.private_material.peer_public_receipts);}
});
test('current pair captures wallet guard and rejects source revocation after chain proof without granting or modifying history',async()=>{const e=await setup(),before=await e.writer.read();let checks=0;const options={...e.options,sourceGuard:async()=>{await Promise.resolve();checks++;if(checks>1)throw Error('wallet source revoked');options.sourceGuard=async()=>{};}};await assert.rejects(reviewSavedPublicReceiptPair(e.writer,w,options),/wallet source revoked/);assert.equal(checks,2);assert.deepEqual(await e.writer.read(),before);});

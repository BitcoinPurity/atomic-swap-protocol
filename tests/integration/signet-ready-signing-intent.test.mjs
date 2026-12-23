import test from 'node:test';
import assert from 'node:assert/strict';
import canonicalize from 'canonicalize';
import {prepareReadySigningIntent,validateReadySigningIntent,readySigningReserve} from '../../web/dist/signet-ready-signing-intent.js';
import {readyIntentFixture,readyWasm as w} from '../helpers/signet-ready-signing-intent.mjs';
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`READY durable intent ${side}/${initiator}/${party} commits exact independent Native body and completion`,()=>{
 const f=readyIntentFixture(side,initiator,party),pending=prepareReadySigningIntent(f.watch,f.context_json,f.options_json,f.source,f.deadline);
 assert.equal(pending.status,'prepared');assert.equal(pending.result,null);assert.equal(pending.completion_reserve.length,readySigningReserve(pending.unsigned_json));
 const verify=x=>validateReadySigningIntent(f.seed,f.nonce,f.watch,f.context_json,x,w,f.now);
 assert.deepEqual(verify(pending),pending);const event_json=w.sign_signet_local_ready(f.seed,f.nonce,f.context_json,f.watch_json,f.options_json,new Uint8Array(32).fill(83)),event=JSON.parse(event_json),{event_id,signature,...body}=event;assert.equal(canonicalize(body),pending.unsigned_json);
 const ready={format:'purity-signet-local-ready-v1',wallet_id:f.wallet,trade_id:f.watch.ownership.trade_id,event_id,event_json,funds_authorized:false,broadcast_authorized:false},complete={...pending,status:'signed',completed_at_utc:f.now,result:ready,completion_reserve:''};assert.deepEqual(verify(complete),complete);assert(Buffer.byteLength(JSON.stringify(complete))<=Buffer.byteLength(JSON.stringify(pending)));
 for(const k of ['signing_authorized','funds_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated','source_authenticated','history_completeness_proved'])assert.equal(pending[k],false);
 for(const mutate of [q=>q.wallet_id='85'.repeat(32),q=>q.context_json+=' ',q=>q.options_json=canonicalize({...JSON.parse(q.options_json),nonce:'86'.repeat(32)}),q=>q.unsigned_json+=' ',q=>q.source_digest='0'.repeat(64),q=>q.completed_at_utc=q.approval_deadline_utc,q=>q.signing_authorized=true,q=>q.result.event_json+=' ',q=>q.result.event_id='87'.repeat(32),q=>q.extra=true]){const q=structuredClone(complete);mutate(q);assert.throws(()=>verify(q));}
});
test('READY intent rejects invalid original scope and retains historical validity without renewal',()=>{
 const f=readyIntentFixture(),p=prepareReadySigningIntent(f.watch,f.context_json,f.options_json,f.source,f.deadline);
 assert.throws(()=>prepareReadySigningIntent(f.watch,f.context_json,canonicalize({nonce:'0'.repeat(64),lifetime_seconds:'120'}),f.source,f.deadline));
 assert.throws(()=>prepareReadySigningIntent(f.watch,f.context_json,f.options_json,f.source,String(Number(f.now)+31)));
 assert.throws(()=>validateReadySigningIntent(f.seed,f.nonce,f.watch,f.context_json,{...p,completion_reserve:'0'},w,f.now));
 assert.deepEqual(validateReadySigningIntent(f.seed,f.nonce,f.watch,f.context_json,p,w,String(Number(f.now)+900)),p);
});

test('120-minute Signet demo READY signs through the original second funding deadline only',()=>{
 const f=readyIntentFixture('SELL','maker','maker',true), older=readyIntentFixture();
 const options=life=>canonicalize({...JSON.parse(f.options_json),lifetime_seconds:life});
 const prepare=(fixture,life)=>prepareReadySigningIntent(fixture.watch,fixture.context_json,options(life),fixture.source,fixture.deadline);
 const sign=(fixture,life)=>w.sign_signet_local_ready(fixture.seed,fixture.nonce,fixture.context_json,fixture.watch_json,options(life),new Uint8Array(32).fill(83));
 for(const [fixture,life] of [[older,'9000'],[f,'9001'],[f,'7200']]){
  assert.throws(()=>prepare(fixture,life));
  assert.throws(()=>sign(fixture,life));
 }
 const intent=prepare(f,'9000'),ready=JSON.parse(sign(f,'9000')),{event_id,signature,...body}=ready;
 assert.equal(canonicalize(body),intent.unsigned_json);
 assert.equal(ready.expires_at,f.watch.ownership.second_funding_utc);
 assert.equal(w.verify_signet_local_ready(f.seed,f.nonce,f.context_json,f.watch_json,canonicalize(ready)),event_id);
 const peer=readyIntentFixture('SELL','maker','taker',true),participant=JSON.parse(sign(peer,'9000'));
 for(const [fixture,leg,minutes,cutoff] of [[f,'first',119,120],[peer,'second',149,150]]){
  const chain=fixture.watch.ownership[leg].chain,view=JSON.parse(w.derive_browser_signet_wallet_public(fixture.seed))[chain];
  const funding={leg,inputs:[{txid:'42'.repeat(32),vout:'1',amount:String(BigInt(fixture.watch.ownership[leg].amount_sat)+20000n),
   script_pubkey:view.script_pubkey}],change_script:view.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',
   initiator_ready:ready,participant_ready:participant};
  const build=minutes=>w.build_signet_funding_template(chain,JSON.stringify({...JSON.parse(fixture.context_json),
   now_utc:String(fixture.at+1+minutes*60)}),JSON.stringify(funding),view.pubkey);
  assert.ok(JSON.parse(build(minutes)).unsigned_tx_hex);
  assert.throws(()=>build(cutoff));
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import canonicalize from 'canonicalize';
import {readyIntentFixture,readyWasm as w} from '../helpers/signet-ready-signing-intent.mjs';
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`Native original FUNDING_NOTICE ${side}/${initiator}/${party} binds full funding, READY and exact signed body`,()=>{
 const f=readyIntentFixture(side,initiator,party),now=f.now,context=canonicalize({...JSON.parse(f.context_json),now_utc:now}),ready={};for(const p of ['maker','taker'])ready[p]=JSON.parse(w.sign_signet_local_ready(f.seeds[p],f.nonces[p],canonicalize({...f.contexts[p],now_utc:now}),f.watch_json,f.options_json,new Uint8Array(32).fill(72)));
 const own=f.watch.ownership,leg=own.local_leg,chain=own[leg].chain,owner=JSON.parse(w.derive_browser_signet_wallet_public(f.seed))[chain],pair=[ready[initiator],ready[initiator==='maker'?'taker':'maker']],request={leg,inputs:[{txid:'61'.repeat(32),vout:'0',amount:String(BigInt(own[leg].amount_sat)+101000n),script_pubkey:owner.script_pubkey}],change_script:owner.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',initiator_ready:pair[0],participant_ready:pair[1]},raw=canonicalize(request),template=JSON.parse(w.build_signet_funding_template(chain,context,raw,owner.pubkey)),signed=JSON.parse(w.sign_signet_funding_template(f.seed,chain,context,raw,template.unsigned_tx_hex));

 const entropy=new Uint8Array(160).fill(77),events=JSON.parse(w.prepare_signet_funding_notice(f.seed,f.nonce,context,raw,signed.signed_tx_hex,'120',entropy));entropy.fill(0);
 const inner=JSON.parse(events.inner_event_json),{event_id,signature,...unsigned}=inner,expected=canonicalize(unsigned);
 assert.equal(typeof w.verify_signet_local_funding_notice,'function','Native original FUNDING_NOTICE verification missing');
 const verify=(seed=f.seed,nonce=f.nonce,c=context,request=raw,tx=signed.signed_tx_hex,body=expected,event=events.inner_event_json)=>JSON.parse(w.verify_signet_local_funding_notice(seed,nonce,c,request,tx,body,event));
 const result=verify();
 assert.deepEqual(result,{format:'purity-signet-local-funding-notice-verification-v1',trade_id:own.trade_id,agreement_id:own.agreement_id,leg,
  funding_txid:signed.txid,funding_wtxid:signed.wtxid,inner_event_id:event_id,inner_event_json:events.inner_event_json,signature_time:'not_proved',prior_propagation_possible:true,
  signing_authorized:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false,
  source_authenticated:false,history_completeness_proved:false});
 // The caller pins the original context time; a later wall clock cannot rewrite the original event.
 assert.throws(()=>verify(f.seed,f.nonce,canonicalize({...JSON.parse(context),now_utc:String(BigInt(now)+5000n)})));
 for(const [name,change] of [
  ['nonce',v=>v.nonce='7e'.repeat(32)],['zero nonce',v=>v.nonce='00'.repeat(32)],['identity',v=>v.author_pubkey='7e'.repeat(32)],
  ['network',v=>v.network_context='7e'.repeat(32)],['time',v=>v.created_at=String(BigInt(v.created_at)+1n)],['expiry',v=>v.expires_at=String(BigInt(v.created_at)+3601n)],
  ['trade',v=>v.payload.trade_id='7e'.repeat(32)],['agreement',v=>v.payload.agreement_id='7e'.repeat(32)],['leg',v=>v.payload.leg=leg==='first'?'second':'first'],
  ['txid',v=>v.payload.txid='7e'.repeat(32)],['vout',v=>v.payload.vout='1'],['amount',v=>v.payload.amount='1'],['script',v=>v.payload.script_hash='7e'.repeat(32)],
  ['READY order',v=>v.payload.ready_events.reverse()],['extra',v=>v.extra=false],['signature in unsigned',v=>v.signature=signature]]){
  const changed=structuredClone(unsigned);change(changed);assert.throws(()=>verify(f.seed,f.nonce,context,raw,signed.signed_tx_hex,canonicalize(changed)),name);
 }
 for(const mutate of [v=>v.signature='00'.repeat(64),v=>v.event_id='7e'.repeat(32),v=>v.extra=false]){const v=structuredClone(inner);mutate(v);assert.throws(()=>verify(f.seed,f.nonce,context,raw,signed.signed_tx_hex,expected,canonicalize(v)));}
 assert.throws(()=>verify(f.seed,f.nonce,context,raw,signed.signed_tx_hex,expected+' '));
 assert.throws(()=>verify(f.seed,f.nonce,context,raw,signed.signed_tx_hex,expected,events.inner_event_json+' '));
 const changed=JSON.parse(raw);changed.inputs[0].amount=String(BigInt(changed.inputs[0].amount)+1n);assert.throws(()=>verify(f.seed,f.nonce,context,canonicalize(changed)));
 assert.throws(()=>verify(f.seeds[party==='maker'?'taker':'maker']));
 assert.throws(()=>verify(f.seed,'7e'.repeat(32)));
 const bytes=Buffer.from(signed.signed_tx_hex,'hex');bytes[bytes.length-6]^=1;assert.throws(()=>verify(f.seed,f.nonce,context,raw,bytes.toString('hex')));
 // A different, genuinely signed notice remains invalid against the original unsigned intent.
 const alternate=new Uint8Array(160).fill(78),other=JSON.parse(w.prepare_signet_funding_notice(f.seed,f.nonce,context,raw,signed.signed_tx_hex,'120',alternate));alternate.fill(0);
 assert.throws(()=>verify(f.seed,f.nonce,context,raw,signed.signed_tx_hex,expected,other.inner_event_json));
});

import {readFileSync} from 'node:fs';
const vectors=JSON.parse(readFileSync('test-vectors/local-wallet/signet-funding-notice-recovery-v1.json'));
test('Native funding notice original deterministic signing bytes survive shared body extraction',()=>{
 assert.equal(vectors.cases.length,8);
 for(const c of vectors.cases){
  const seed=Uint8Array.from(Buffer.from(c.seed_hex,'hex')),entropy=new Uint8Array(160).fill(77);
  const result=JSON.parse(w.prepare_signet_funding_notice(seed,c.session_nonce,c.context_json,c.request_json,c.signed_tx_hex,'120',entropy));entropy.fill(0);
  assert.equal(result.inner_event_json,c.inner_event_json);
  const verified=JSON.parse(w.verify_signet_local_funding_notice(seed,c.session_nonce,c.context_json,c.request_json,c.signed_tx_hex,c.unsigned_event_json,c.inner_event_json));
  assert.equal(verified.funding_wtxid,c.funding_wtxid);
 }
});

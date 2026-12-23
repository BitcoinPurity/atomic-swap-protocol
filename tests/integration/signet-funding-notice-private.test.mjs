import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import canonicalize from 'canonicalize';
import {validateFundingNoticePrivate,fundingNoticePrivateReserve} from '../../web/dist/signet-funding-notice-private.js';
import {fundingNoticeIntentFlags} from '../../web/dist/signet-funding-notice-intent.js';
import {archivedReadyIntentFixture,readyWasm as w} from '../helpers/signet-ready-signing-intent.mjs';
const vectors=JSON.parse(readFileSync('test-vectors/local-wallet/signet-funding-notice-recovery-v1.json'));
for(const c of vectors.cases)test(`independent notice PRIVATE ${c.side}/${c.initiator}/${c.party} decrypts to original inner without resigning`,()=>{
 const f=archivedReadyIntentFixture(vectors.cases,c),request={funding_request:JSON.parse(c.request_json),signed_tx_hex:c.signed_tx_hex,unsigned_event_json:c.unsigned_event_json,inner_event_json:c.inner_event_json,now_utc:String(BigInt(JSON.parse(c.context_json).now_utc)+40n)},seed=Uint8Array.from(Buffer.from(c.seed_hex,'hex')),entropy=new Uint8Array(96).fill(83);
 assert.equal(typeof w.seal_signet_local_funding_notice,'function','Native independent notice sealing missing');
 const seal=(r=request,e=entropy)=>w.seal_signet_local_funding_notice(seed,c.session_nonce,c.context_json,canonicalize(r),e);
 const raw=seal(),outer=JSON.parse(raw),other=c.party==='maker'?'taker':'maker',opened=JSON.parse(w.inspect_signet_peer_funding_notice(f.seeds[other],f.nonces[other],canonicalize({...f.contexts[other],now_utc:request.now_utc}),raw));
 assert.equal(opened.inner_event_json,c.inner_event_json);assert.equal(outer.nonce,'53'.repeat(32));assert.equal(outer.created_at,JSON.parse(c.inner_event_json).created_at);assert.equal(outer.expires_at,JSON.parse(c.inner_event_json).expires_at);
 for(const mutate of [r=>r.inner_event_json+=' ',r=>r.unsigned_event_json+=' ',r=>r.funding_request.inputs[0].amount='1',r=>r.now_utc=JSON.parse(c.inner_event_json).expires_at,r=>r.now_utc=String(BigInt(JSON.parse(c.inner_event_json).created_at)-1n),r=>r.extra=false]){const r=structuredClone(request);mutate(r);assert.throws(()=>seal(r));}
 assert.throws(()=>seal(request,new Uint8Array(95)));assert.throws(()=>seal(request,new Uint8Array(96)));

 const stamp={operation_nonce:'58'.repeat(32),source_digest:'59'.repeat(32),created_at_utc:request.now_utc,approved_at_utc:request.now_utc,completed_at_utc:request.now_utc,approval_deadline_utc:String(BigInt(request.now_utc)+30n),recovery_only_at_adoption:false,signature_time:'not_proved',prior_propagation_possible:true,...fundingNoticeIntentFlags};
 const evidence={format:'purity-signet-funding-notice-signature-evidence-v1',wallet_id:f.wallet,trade_id:f.watch.ownership.trade_id,inner_event_id:JSON.parse(c.inner_event_json).event_id,inner_event_json:c.inner_event_json,funding_txid:c.funding_txid,funding_wtxid:c.funding_wtxid,signature_recovery:stamp,...fundingNoticeIntentFlags};
 const source={wallet_id:f.wallet,context_json:c.context_json,evidence,original_outer_nonce:'54'.repeat(32),funding_cutoff_utc:f.watch.ownership[f.watch.ownership.local_leg==='first'?'first_funding_utc':'second_funding_utc']};
 const pending={format:'purity-signet-funding-notice-private-v1',wallet_id:f.wallet,trade_id:evidence.trade_id,inner_event_id:evidence.inner_event_id,recovery_operation_nonce:stamp.operation_nonce,operation_nonce:outer.nonce,source_digest:'57'.repeat(32),created_at_utc:request.now_utc,approved_at_utc:request.now_utc,deadline_utc:String(BigInt(request.now_utc)+30n),native_at_utc:null,sealed_at_utc:null,status:'prepared',outer_event_id:null,outer_event_json:null,completion_reserve:'0'.repeat(fundingNoticePrivateReserve(c.inner_event_json)),...fundingNoticeIntentFlags};
 assert.deepEqual(validateFundingNoticePrivate(source,pending,w,request.now_utc),pending);
 const done={...pending,status:'sealed',native_at_utc:request.now_utc,sealed_at_utc:request.now_utc,outer_event_id:outer.event_id,outer_event_json:raw,completion_reserve:''};assert.deepEqual(validateFundingNoticePrivate(source,done,w,request.now_utc),done);assert(Buffer.byteLength(JSON.stringify(done))<=Buffer.byteLength(JSON.stringify(pending)));
 for(const change of [q=>q.operation_nonce=source.original_outer_nonce,q=>q.recovery_operation_nonce='00'.repeat(32),q=>q.sealed_at_utc=q.deadline_utc,q=>q.native_at_utc=String(BigInt(q.created_at_utc)-1n),q=>q.outer_event_json+=' ',q=>q.signing_authorized=true,q=>q.extra=false]){const q=structuredClone(done);change(q);assert.throws(()=>validateFundingNoticePrivate(source,q,w,request.now_utc));}
 entropy.fill(0);seed.fill(0);
});

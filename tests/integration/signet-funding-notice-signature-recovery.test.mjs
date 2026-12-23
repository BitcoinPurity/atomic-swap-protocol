import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import canonicalize from 'canonicalize';
import {archivedReadyIntentFixture,readyWasm as w} from '../helpers/signet-ready-signing-intent.mjs';
import {prepareFundingNoticeIntent,fundingNoticeIntentFlags} from '../../web/dist/signet-funding-notice-intent.js';
import {prepareFundingNoticeSignatureRecovery,validateFundingNoticeSignatureRecovery,fundingNoticeRecoveryFormat} from '../../web/dist/signet-funding-notice-signature-recovery.js';
const vectors=JSON.parse(readFileSync('test-vectors/local-wallet/signet-funding-notice-recovery-v1.json'));
for(const c of vectors.cases)test(`original notice evidence ${c.side}/${c.initiator}/${c.party} retains prepared state and a separately bounded adoption stamp`,()=>{
 const f=archivedReadyIntentFixture(vectors.cases,c),request=JSON.parse(c.request_json),at=JSON.parse(c.context_json).now_utc,source={wallet_id:f.wallet,watch:f.watch,context_json:c.context_json,
  funding:{txid:c.funding_txid,wtxid:c.funding_wtxid,vout:'0',amount_sat:f.watch.ownership[f.watch.ownership.local_leg].amount_sat,context_at_utc:at},ready_events:[request.initiator_ready,request.participant_ready]};
 const original=prepareFundingNoticeIntent(source,canonicalize({inner_nonce:JSON.parse(c.unsigned_event_json).nonce,outer_nonce:'79'.repeat(32),lifetime_seconds:'120'}),at,String(BigInt(at)+30n),'78'.repeat(32));
 const now=String(BigInt(at)+500n),candidate=prepareFundingNoticeSignatureRecovery(source,f.seed,c.session_nonce,c.request_json,c.signed_tx_hex,original,c.inner_event_json,w,now);
 assert.equal(JSON.parse(candidate).inner_event_json,c.inner_event_json);
 const stamp={operation_nonce:'76'.repeat(32),source_digest:'75'.repeat(32),created_at_utc:now,approved_at_utc:now,completed_at_utc:now,approval_deadline_utc:String(BigInt(now)+30n),
  recovery_only_at_adoption:false,signature_time:'not_proved',prior_propagation_possible:true,...fundingNoticeIntentFlags};
 const row={format:fundingNoticeRecoveryFormat,original_intent_json:canonicalize({...original,completion_reserve:''}),event_json:c.inner_event_json,signature_recovery:stamp};
 const check=q=>validateFundingNoticeSignatureRecovery(source,f.seed,c.session_nonce,c.request_json,c.signed_tx_hex,q,w,now);
 const value=check(row);assert.equal(value.candidate_json,candidate);assert.deepEqual(value.original,original);assert.equal(value.evidence.inner_event_json,c.inner_event_json);assert.equal(value.evidence.signature_recovery.signature_time,'not_proved');
 assert(Buffer.byteLength(JSON.stringify(row))<=Buffer.byteLength(JSON.stringify(original)));
 for(const mutate of [q=>q.event_json+=' ',q=>q.original_intent_json+=' ',q=>q.signature_recovery.completed_at_utc=q.signature_recovery.approval_deadline_utc,
  q=>q.signature_recovery.created_at_utc=String(BigInt(at)-1n),q=>q.signature_recovery.source_digest='00'.repeat(32),q=>q.signature_recovery.signing_authorized=true,
  q=>q.signature_recovery.recovery_reactivated=true,q=>q.signature_recovery.signature_time='proved',q=>q.extra=false,
  q=>{const o=JSON.parse(q.original_intent_json);o.native_at_utc=o.prepared_at_utc;q.original_intent_json=canonicalize(o);},
  q=>{const o=JSON.parse(q.original_intent_json);o.options_json=canonicalize({...JSON.parse(o.options_json),inner_nonce:'77'.repeat(32)});q.original_intent_json=canonicalize(o);}
 ]){const q=structuredClone(row);mutate(q);assert.throws(()=>check(q));}
 assert.throws(()=>prepareFundingNoticeSignatureRecovery(source,f.seed,c.session_nonce,c.request_json,c.signed_tx_hex,original,c.inner_event_json,w,String(BigInt(at)-1n)));
 assert.throws(()=>prepareFundingNoticeSignatureRecovery(source,f.seed,c.session_nonce,c.request_json,c.signed_tx_hex,original,c.inner_event_json,{...w,verify_signet_local_funding_notice:undefined},now));
});

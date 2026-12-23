import test from 'node:test';
import assert from 'node:assert/strict';
import canonicalize from 'canonicalize';
import {readyIntentFixture,readyWasm as w} from '../helpers/signet-ready-signing-intent.mjs';
import {prepareReadySigningIntent,validateReadySigningIntent} from '../../web/dist/signet-ready-signing-intent.js';
import {prepareReadySignatureRecovery,validateReadySignatureRecovery,readyRecoveryFlags} from '../../web/dist/signet-ready-signature-recovery.js';
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])for(const expired of [false,true])test(`READY original signature recovery ${side}/${initiator}/${party}/${expired?'expired':'live'} retains the full original pending and independent adoption time`,()=>{
 const f=readyIntentFixture(side,initiator,party),old=prepareReadySigningIntent(f.watch,f.context_json,f.options_json,f.source,f.deadline),raw=w.sign_signet_local_ready(f.seed,f.nonce,f.context_json,f.watch_json,f.options_json,new Uint8Array(32).fill(83)),now=String(Number(f.now)+(expired?400:40)),candidate=prepareReadySignatureRecovery(f.seed,f.nonce,f.watch,f.context_json,old,raw,w,now),c=JSON.parse(candidate);
 assert.equal(c.evaluated_at_utc,old.prepared_at_utc);assert.equal(c.event_json,raw);assert.deepEqual(validateReadySigningIntent(f.seed,f.nonce,f.watch,f.context_json,old,w,now),old);
 const stamp={operation_nonce:'91'.repeat(32),source_digest:'92'.repeat(32),created_at_utc:now,approved_at_utc:String(Number(now)+1),completed_at_utc:String(Number(now)+2),approval_deadline_utc:String(Number(now)+30),recovery_only_at_adoption:true,signature_time:'not_proved',prior_propagation_possible:true,...readyRecoveryFlags},row={format:'purity-signet-wallet-ready-signature-recovery-v1',original_intent_json:canonicalize({...old,completion_reserve:''}),event_json:raw,signature_recovery:stamp};
 const validate=q=>validateReadySignatureRecovery(f.seed,f.nonce,f.watch,f.context_json,q,w,String(Number(now)+3)),checked=validate(row);assert.deepEqual(checked.original,old);assert.equal(checked.original.completed_at_utc,null);assert.equal(checked.original.result,null);assert.equal(checked.ready.event_json,raw);assert.equal(checked.ready.format,'purity-signet-local-ready-v1');assert.equal(checked.ready.event_id,JSON.parse(raw).event_id);assert.equal(checked.candidate_json,candidate);assert(Buffer.byteLength(JSON.stringify(row))<=Buffer.byteLength(JSON.stringify(old)));
 for(const mutate of [q=>q.signature_recovery.completed_at_utc=q.signature_recovery.approval_deadline_utc,q=>q.signature_recovery.signature_time='proved',q=>q.signature_recovery.signing_authorized=true,q=>q.event_json+=' ',q=>q.original_intent_json+=' ',q=>q.extra=true]){const x=structuredClone(row);mutate(x);assert.throws(()=>validate(x));}
});
test('READY adoption refuses different signed bodies even when Native validates their signatures',()=>{
 const f=readyIntentFixture(),old=prepareReadySigningIntent(f.watch,f.context_json,f.options_json,f.source,f.deadline),different=canonicalize({...JSON.parse(f.options_json),nonce:'93'.repeat(32)}),raw=w.sign_signet_local_ready(f.seed,f.nonce,f.context_json,f.watch_json,different,new Uint8Array(32).fill(83));
 assert(w.verify_signet_local_ready(f.seed,f.nonce,f.context_json,f.watch_json,raw));assert.throws(()=>prepareReadySignatureRecovery(f.seed,f.nonce,f.watch,f.context_json,old,raw,w,f.now));
});
test('READY adoption cannot repackage an ordinary completed intent or invent prior completion',()=>{
 const f=readyIntentFixture(),old=prepareReadySigningIntent(f.watch,f.context_json,f.options_json,f.source,f.deadline),raw=w.sign_signet_local_ready(f.seed,f.nonce,f.context_json,f.watch_json,f.options_json,new Uint8Array(32).fill(83));
 for(const q of [{...old,status:'signed'},{...old,completed_at_utc:f.now},{...old,result:{event_json:raw}}])assert.throws(()=>prepareReadySignatureRecovery(f.seed,f.nonce,f.watch,f.context_json,q,raw,w,f.now));
});

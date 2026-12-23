import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cancellationJournalEnvironment,cancellationJournalWasm as w} from '../helpers/cancellation-journal.mjs';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
const fixture=cancellationJournalEnvironment;
test.beforeEach(()=>{assert.equal(typeof BrowserSwapWatcher.prototype.getCancellationSourceCatalogue,'function');assert.equal(typeof BrowserSwapWatcher.prototype.withCancellationReview,'function');});
test('four maker configurations bind exact frozen funding and all retained cancellation source with no chain reads or writes',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){const e=await fixture(side,party),before=await e.writer.read(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context),{source_digest,...body}=s;
 assert.equal(s.format,'purity-browser-cancellation-source-v1');assert.equal(s.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',before.snapshot));assert.equal(source_digest,recoveryDigest('Purity/BrowserCancellationSourceCatalogue/v1',body));assert.equal(s.journal_revision,before.revision);assert.equal(s.local_leg,e.leg);assert.equal(JSON.parse(s.request_json).candidate.txid,e.candidate.record.txid);assert.deepEqual(s.funding_fee_candidates,before.snapshot.private_material.funding_fee_candidates);assert(Object.isFrozen(s)&&Object.isFrozen(s.current_watch.legs[e.leg]));assert.equal(s.inventory_release_authorized,false);assert(!JSON.stringify(s).includes('private_key_hex'));assert.deepEqual(await e.writer.read(),before);assert.deepEqual(e.e.calls,[]);}
});
test('forged selected signatures unknown money histories invalid termination and source risks fail before any endpoint access',async()=>{
 const e=await fixture(),original=e.saved();for(const change of [s=>s.private_material.funding_fee_candidates[0].signatures[0].signature_hex='00',s=>s.private_material.queued_cancel={},s=>s.private_material.funding_fee_termination.candidate_context='00'.repeat(32),s=>s.private_material.recovery_authorizations=[{}],s=>s.runtime.funding_confirmation_lost='true']){const d=structuredClone(original);change(d);e.replace(d);await assert.rejects(e.watcher().getCancellationSourceCatalogue(e.candidate.context));assert.deepEqual(e.e.calls,[]);}e.replace(original);await assert.rejects(e.watcher().getCancellationSourceCatalogue('00'.repeat(32)));
});
test('journal cancellation never loads a header path when the service reports a legacy tip',async()=>{
 const e=await fixture();e.e.onQuery(()=>undefined);e.e.useLegacySource();
 await assert.rejects(e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,()=>assert.fail('legacy source reached consumer')),/Electrum/);
 assert.deepEqual(e.e.calls.map(c=>c.q.op),['tip']);
});
test('source scope rejects changed revisions epochs and UTC or caller cancellation without returning partial catalogues',async()=>{
 const e=await fixture(),before=await e.writer.read(),s=e.saved();for(const mode of ['revision','epoch','clock','abort']){let reads=0,now=e.e.f.now;const stop=new AbortController(),writer={...e.writer,read:async()=>{if(++reads===2){if(mode==='epoch')writer.epoch='2';if(mode==='clock')now=String(BigInt(now)+31n);if(mode==='abort')stop.abort();}return {...structuredClone(before),revision:mode==='revision'&&reads>1?'9':before.revision};}};await assert.rejects(new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,w,e.e.readers,{clock:()=>now}).getCancellationSourceCatalogue(e.candidate.context,stop.signal));assert.deepEqual(e.e.calls,[]);}
});
test('journal cancellation review derives complete source history and current Native inclusion without persistence or fresh permissions',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){const e=await fixture(side,party),before=await e.writer.read(),source=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);let borrowed;const s=await e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,(r,s)=>{borrowed=r;return s;});assert.equal(s.format,'purity-browser-journal-cancellation-review-v1');assert.equal(s.state_digest,source.state_digest);assert.equal(s.source_digest,source.source_digest);assert.equal(s.journal_revision,before.revision);assert.equal(s.writer_epoch,e.writer.epoch);assert.equal(s.assessment.cancel_txid,e.candidate.record.txid);assert.equal(s.assessment.reorg_history,'verified_supplied_recorded_paths');assert.equal(s.assessment.verified_reorg_floor,'0');assert(s.history.prior_tips.length>0);assert(Object.isFrozen(s.history.prior_tips));assert.equal(s.inventory_release_authorized,false);assert.deepEqual(await e.writer.read(),before);assert(e.e.calls.every(c=>['tip','electrum_positions','electrum_transaction'].includes(c.q.op)));assert.throws(()=>borrowed.summary(e.e.f.now));}
});
test('journal mutation expiry cancellation or a refusing callback cannot return an otherwise valid cancellation review',async()=>{
 for(const mode of ['snapshot','revision','epoch','expiry','abort','throw']){const e=await fixture(),stop=new AbortController();let entered=false,borrowed;await assert.rejects(e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,(r)=>{entered=true;borrowed=r;if(mode==='snapshot'){const s=e.saved();s.runtime.test_marker='changed';e.replace(s);}if(mode==='revision')e.revision('9');if(mode==='epoch')e.writer.epoch='2';if(mode==='expiry')e.e.f.now=String(BigInt(e.e.f.now)+31n);if(mode==='abort')stop.abort();if(mode==='throw')throw Error('declined');},stop.signal));assert(entered);assert.throws(()=>borrowed.summary(e.e.f.now));}
});
test('cancelled never-settling source read or consumer ends the whole scope and releases the Native borrowed proof',async()=>{
 for(const mode of ['source','consumer']){const e=await fixture(),stop=new AbortController(),s=e.saved();let borrowed;const writer=mode==='source'?{...e.writer,read:async()=>{queueMicrotask(()=>stop.abort());return new Promise(()=>{});}}:e.writer,watcher=new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,w,e.e.readers,{clock:()=>e.e.f.now}),started=performance.now();await assert.rejects(mode==='source'?watcher.getCancellationSourceCatalogue(e.candidate.context,stop.signal):watcher.withCancellationReview(e.candidate.context,e.location,e.parameters,r=>{borrowed=r;stop.abort();return new Promise(()=>{});},stop.signal));assert(performance.now()-started<5000);if(borrowed)assert.throws(()=>borrowed.summary(e.e.f.now));}
});
test('projection retains every own quote/watch tip and uncertainty instead of treating missing anchors as clean history',async()=>{
 const {projectCancellationSourceHistory}=await import('../../web/dist/cancellation-source-history.js');
 const e=await fixture(),s=await e.watcher().getCancellationSourceCatalogue(e.candidate.context),h=projectCancellationSourceHistory(s);assert(h.prior_tips.length>0);assert.equal(h.observation_fault,false);assert.equal(h.unanchored_spend_count,'0');const d=structuredClone(s);d.current_watch.legs[e.leg].reorg_seen=true;assert.equal(projectCancellationSourceHistory(d).observation_fault,true);const missing=structuredClone(s);missing.current_watch.legs[e.leg].known_outputs.push({txid:JSON.parse(s.request_json).candidate.frozen_funding_txid,vout:'0',creation_block_hash:'ab'.repeat(32),creation_height:'1'});assert.equal(projectCancellationSourceHistory(missing).unanchored_spend_count,'1');
});
test('faults and legacy funding anchors require an explicit nonzero declared risk budget',async()=>{
 for(const reason of ['reorg','legacy','lost']){const e=await fixture(),s=e.saved();if(reason==='reorg')s.runtime.watch.legs[e.leg].reorg_seen=true;if(reason==='legacy')s.runtime.watch.paused=true,s.runtime.watch_pause_causes=[];if(reason==='lost')s.runtime.funding_confirmation_lost=true;e.replace(s);let consumed=0;await assert.rejects(e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,()=>consumed++));assert.equal(consumed,0);e.parameters.recent_reorg_depth='1';e.parameters.chain.max_recent_reorg_depth='1';const r=await e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,(_r,s)=>s);assert.equal(r.assessment.verified_reorg_floor,'1');assert.equal(r.history.observation_fault,true);assert.equal(r.inventory_release_authorized,false);}
});
test('funding creation is a root-spend anchor while subsequent HTLC spends only contribute their recorded tips',async()=>{
 const {projectCancellationSourceHistory}=await import('../../web/dist/cancellation-source-history.js'),e=await fixture(),s=structuredClone(await e.watcher().getCancellationSourceCatalogue(e.candidate.context)),funding=JSON.parse(s.request_json).candidate.frozen_funding_txid,watch=s.current_watch.legs[e.leg],q=s.funding_fee_candidates[0].review.quote.tips[e.leg];
 const observation={profile:s.profile,tip_hash:q.tip_hash,tip_height:q.height,tip_chainwork:q.chainwork,observed_at_utc:s.checked_at_utc,funding:{txid:funding,creation_height:'1',creation_block_hash:'aa'.repeat(32),spend:{txid:'bb'.repeat(32),block_hash:'cc'.repeat(32),height:'2'}}};
 s.funding_confirmations=[{source:'funding_confirmation_1',observation}];s.funding_spends=[{source:'funding_spend_1',record:{funding_observation:observation}}];watch.known_outputs=[{txid:funding,creation_block_hash:'aa'.repeat(32),creation_height:'1'}];watch.known_spends=[{outpoint_txid:funding,outpoint_vout:'0',txid:'bb'.repeat(32),block_hash:'cc'.repeat(32),height:'2',first_tip:{tip_hash:q.tip_hash,tip_height:q.height,tip_chainwork:q.chainwork,observed_at_utc:s.checked_at_utc}}];
 const h=projectCancellationSourceHistory(s);assert.equal(h.anchors.length,1);assert.equal(h.anchors[0].spending_txid,funding);assert.equal(h.unanchored_spend_count,'1');assert(!h.anchors.some(a=>a.spending_txid==='bb'.repeat(32)));const wrong=structuredClone(s);wrong.funding_confirmations[0].observation.tip_height='100';assert.throws(()=>projectCancellationSourceHistory(wrong),/conflicting/);
});
test('source and journal review reject same-object mutations and UTC rewinds, including before a late reader completes',async()=>{
 const e=await fixture(),snapshot=e.saved();let reads=0;
 const writer={...e.writer,read:async()=>{if(++reads===2)snapshot.runtime.test_marker='mutated';return {revision:'8',snapshot};}};
 await assert.rejects(new BrowserSwapWatcher(writer,snapshot.private_material.signed_context_json,snapshot.private_material.local_author_pubkey,w,e.e.readers,{clock:()=>e.e.f.now}).getCancellationSourceCatalogue(e.candidate.context),/revision changed/);
 let borrowed;await assert.rejects(e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,r=>{borrowed=r;e.e.f.now=String(BigInt(e.e.f.now)-1n);}),/expired|rewind/);assert.throws(()=>borrowed.summary(e.e.f.now));
 let resolveRead,controlFreed=0;const stop=new AbortController(),native={...w,BrowserSwapState:class extends w.BrowserSwapState{free(){controlFreed++;super.free();}}},fresh=await fixture(),s=fresh.saved();
 const slow={...fresh.writer,read:()=>new Promise(resolve=>{resolveRead=resolve;queueMicrotask(()=>stop.abort());})};
 await assert.rejects(new BrowserSwapWatcher(slow,s.private_material.signed_context_json,s.private_material.local_author_pubkey,native,fresh.e.readers,{clock:()=>fresh.e.f.now}).getCancellationSourceCatalogue(fresh.candidate.context,stop.signal));assert.equal(controlFreed,1);resolveRead({revision:'8',snapshot:s});await new Promise(resolve=>setImmediate(resolve));assert.equal(controlFreed,1);assert.deepEqual(fresh.e.calls,[]);
});
test('a removed original funding anchor blocks Electrum cancellation review at either declared reorg depth',async()=>{
 const {cancellationReorgEnvironment}=await import('../helpers/cancellation-journal.mjs'),e=await cancellationReorgEnvironment(),before=await e.writer.read();let called=0;
 const source=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);
 const {projectCancellationSourceHistory}=await import('../../web/dist/cancellation-source-history.js');
 const [anchor]=projectCancellationSourceHistory(source).anchors;
 assert.equal(anchor.spending_txid,JSON.parse(source.request_json).candidate.frozen_funding_txid);
 assert.equal(anchor.spending_block,before.snapshot.runtime.funding_observation.funding.creation_block_hash);
 for(const depth of ['0','1']){
  e.parameters.recent_reorg_depth=depth;e.parameters.chain.max_recent_reorg_depth=depth;
  await assert.rejects(e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,()=>called++));
 }
 assert.equal(called,0);assert.deepEqual(await e.writer.read(),before);
 assert(e.e.calls.every(c=>['tip','electrum_positions','electrum_transaction'].includes(c.q.op)));
});
test('retained cancellation sources keep the original commitment while fresh chain sampling advances UTC',async()=>{
 const e=await fixture(),source=await e.watcher().getCancellationSourceCatalogue(e.candidate.context);e.e.f.now=String(BigInt(e.e.f.now)+1n);
 const summary=await e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,(_r,s)=>s,undefined,source);
 assert.equal(summary.source_digest,source.source_digest);assert.equal(summary.expires_at_utc,source.expires_at_utc);assert.equal(summary.inventory_release_authorized,false);
});
test('a caller-supplied reduced retained source cannot bypass Native complete-snapshot binding',async()=>{
 const e=await fixture(),original=await e.watcher().getCancellationSourceCatalogue(e.candidate.context),source=structuredClone(original);source.funding_fee_candidates=[];delete source.source_digest;source.source_digest=recoveryDigest('Purity/BrowserCancellationSourceCatalogue/v1',source);let consumed=0;
 await assert.rejects(e.watcher().withCancellationReview(e.candidate.context,e.location,e.parameters,()=>consumed++,undefined,source));assert.equal(consumed,0);assert(e.e.calls.every(c=>['tip','electrum_positions','electrum_transaction'].includes(c.q.op)));
});

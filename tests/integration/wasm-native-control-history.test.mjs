import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingDispatchHistory} from '../helpers/browser-funding-dispatch.mjs';
import {watchApprovalFixture} from '../helpers/browser-watch-resume-approval.mjs';
import {controlHistory as authorized} from '../helpers/browser-control-history.mjs';
import {prepareBrowserWatchResumeApproval} from '../../web/dist/watch-resume-approval.js';
import {projectWatchResume} from '../../web/dist/watch-resume-authorization.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
function native(){assert.equal(typeof wasm.validate_browser_control_history,'function','independent Native control/origin/all authorization history ABI required');return wasm.validate_browser_control_history;}
function check(fn,h,s=h.snapshot){return JSON.parse(fn(JSON.stringify(s),h.revision,h.epoch));}
test('Native independently validates ordinary original control in both sides and both funding roles',async()=>{
 const fn=native();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){const h=await fundingDispatchHistory(side,party,leg),before=JSON.stringify(h.snapshot),r=check(fn,h);assert.equal(r.format,'purity-browser-native-control-history-v1');assert.equal(r.trade_id,h.snapshot.trade_id);assert.equal(r.agreement_id,h.snapshot.agreement_id);assert.equal(r.role,h.snapshot.state.role);assert.equal(r.authorization_count,'0');assert.equal(r.origin_present,false);for(const k of flags)assert.equal(r[k],false);assert.equal(JSON.stringify(h.snapshot),before);}
});
test('Native independently verifies mixed ordinary and watch histories and active continuation references',async()=>{
 const fn=native();for(const scope of ['funded','locally-unfunded'])for(const leg of ['first','second']){const h=await authorized(scope,'BUY','taker',leg),before=JSON.stringify(h.snapshot),r=check(fn,h);assert.equal(r.authorization_count,'2');assert.equal(r.watch_authorization_count,'1');assert.equal(r.origin_present,true);assert.equal(r.watch_resume_context,h.watch.context);assert.equal(r.journal_revision,h.revision);assert.equal(r.writer_epoch,h.epoch);for(const k of flags)assert.equal(r[k],false);assert.equal(JSON.stringify(h.snapshot),before);assert(!JSON.stringify(r).includes('key_proof'));}
});
test('Native refuses control, origin, stale counters and malformed independent ownership proofs',async()=>{
 const fn=native(),h=await authorized();
 for(const mutate of [s=>s.state.role='Participant',s=>s.state.funding_released=false,s=>s.runtime.control.state.peer_ready=false,s=>s.runtime.control.funds_authorized=true,s=>s.private_material.recovery_origin.source_epoch='0',s=>s.private_material.recovery_origin.source_revision=h.revision,s=>s.private_material.recovery_origin.state_digest='00'.repeat(32),s=>s.private_material.recovery_authorizations=[],s=>delete s.private_material.recovery_authorizations,s=>s.private_material.recovery_authorizations.reverse(),s=>s.private_material.recovery_authorizations.push(s.private_material.recovery_authorizations[1]),s=>s.private_material.recovery_authorizations[0].key_proof.identity_signature='00'.repeat(64)]){const s=structuredClone(h.snapshot);mutate(s);assert.throws(()=>check(fn,h,s));}
 for(const [r,e] of [['1048576',h.epoch],[h.revision,'0'],[h.revision,'1048576']])assert.throws(()=>fn(JSON.stringify(h.snapshot),r,e));
});
test('Native rejects replaced watch context, erased pause causes, unadvanced rounds and future risk history',async()=>{
 const fn=native(),h=await authorized();
 for(const mutate of [s=>s.runtime.watch_resume_context=h.ordinary.context,s=>s.runtime.watch.round=h.watch.body.watch_review.preserved_watch.round,s=>s.runtime.watch_pause_causes=[],s=>s.runtime.funding_confirmation_risk_round=String(BigInt(s.runtime.watch.round)+1n),s=>s.runtime.watch.legs.first.chain_profile='00'.repeat(32),s=>s.runtime.watch_pause_causes[0].extra=true]){const s=structuredClone(h.snapshot);mutate(s);assert.throws(()=>check(fn,h,s));}
});
test('Native retains zero-origin unfunded authorization after later funding and accepts the exact initial zero revision',async()=>{
 const fn=native(),e=await watchApprovalFixture('locally-unfunded'),before=e.saved();before.private_material.recovery_origin.source_revision='0';e.replace(before);
 const a=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options),s=e.saved();s.private_material.recovery_authorizations=[a.record];projectWatchResume(s,a.record);s.state.funding_released=true;s.runtime.control.state.funding_released=true;s.state.recovery_only=false;s.runtime.control.state.recovery_only=false;
 const r=JSON.parse(fn(JSON.stringify(s),String(BigInt(a.record.body.watch_review.review.journal_revision)+1n),e.writer.epoch));assert.equal(r.authorization_count,'1');for(const k of flags)assert.equal(r[k],false);
 const initial=new wasm.BrowserSwapState(s.private_material.signed_context_json,s.private_material.local_author_pubkey);let meta;try{meta=JSON.parse(initial.snapshot());}finally{initial.free();}
 const original={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:s.private_material.signed_context_json,local_author_pubkey:s.private_material.local_author_pubkey},runtime:{},outbox:[]};assert.equal(JSON.parse(fn(JSON.stringify(original),'0','1')).authorization_count,'0');
 original.state.watch_installed=true;assert.throws(()=>fn(JSON.stringify(original),'0','1'));
});
test('Native rejects misplaced control/origin/authorization/resume families even with a recomputed whole-source commitment',async()=>{
 const fn=native(),h=await authorized();
 for(const [name,from,to] of [['recovery_origin','private_material','runtime'],['recovery_authorizations','private_material','runtime'],['control','runtime','private_material'],['watch_resume_context','runtime','private_material'],['watch','runtime','private_material'],['watch_pause_causes','runtime','private_material']]){const s=structuredClone(h.snapshot);s[to][name]=s[from][name];assert.throws(()=>check(fn,h,s));}
});

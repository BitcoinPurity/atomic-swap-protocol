import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {terminalFixture} from '../helpers/terminal-controls.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {prepareTerminalControl,prepareTerminalAttempt,terminalAction,validateTerminalControlHistory} from '../../web/dist/terminal-controls.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function source(d,funded=false){
 const native=new wasm.BrowserSwapState(d.context,d.actor);try{
  native.record_local_ready(d.ready,true,d.now);if(funded)native.record_peer_ready(d.peer_ready,d.now);
  const saved=JSON.parse(native.snapshot());if(funded){saved.state.funding_released=true;saved.state.secret_exposure_possible=saved.state.role==='Initiator';}
  return {trade_id:saved.trade_id,agreement_id:saved.agreement_id,state:saved.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor,model_only_funding_record:'retained'},runtime:{control:saved,local_ready_json:d.ready,watch_pause_causes:[],watch:{paused:false,round:'1',legs:{first:{known_outputs:[]},second:{known_spends:[]}}}},outbox:[{action_id:'existing-money-action',kind:'BROADCAST_FUNDING',payload:{model_only:'retained'},acknowledged:false}]};
 }finally{native.free();}
}
function draft(d){
 const native=new wasm.BrowserSwapState(d.context,d.actor);
 try{const saved=JSON.parse(native.snapshot());return {trade_id:saved.trade_id,agreement_id:saved.agreement_id,state:saved.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]};}finally{native.free();}
}
test('signed pre-READY draft ABORT remains historical, quarantined and watch-free in every role mapping',()=>{
 assert.equal(typeof wasm.validate_browser_pre_ready_abort,'function');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const d=terminalFixture(side,party,leg),before=draft(d),p=prepareTerminalControl(before,wasm,'1','1',{inner_event_json:d.abort,now_utc:d.now});
  assert.equal(p.next.private_material.terminal_controls.ABORT.format,'purity-browser-pre-ready-abort-v1');
  assert.deepEqual(p.next.state,{...before.state,recovery_only:true});assert.equal(p.next.runtime.watch,undefined);assert.equal(p.next.runtime.local_ready_json,undefined);
  assert.equal(p.next.outbox.length,1);assert.equal(p.next.outbox[0].kind,'ABORT');assert.equal(p.next.outbox[0].acknowledged,false);
  validateTerminalControlHistory(p.next,wasm,'2','1');assert.equal(prepareTerminalControl(p.next,wasm,'2','1',{inner_event_json:d.abort,now_utc:JSON.parse(d.abort).expires_at}).next,null);
  assert.throws(()=>terminalAction(p.next,wasm,p.id,JSON.parse(d.abort).expires_at));assert.deepEqual(draft(d),before);
 }
});
test('pre-READY ABORT rejects foreign, funded, stale and non-negotiated events without mutating draft',()=>{
 const d=terminalFixture(),s=draft(d),original=structuredClone(s);
 assert.doesNotThrow(()=>wasm.validate_event(d.peer_abort,d.now));
 assert.throws(()=>prepareTerminalControl(s,wasm,'1','1',{inner_event_json:d.peer_abort,now_utc:d.now}));
 for(const change of [e=>e.payload.phase='FUNDED',e=>e.payload.known_transactions=[{leg:'first',txid:'ab'.repeat(32),kind:'funding'}],e=>e.created_at=String(BigInt(d.now)-1n)]){
  const e=signRiskEvent(JSON.parse(d.abort),change,1);assert.throws(()=>prepareTerminalControl(s,wasm,'1','1',{inner_event_json:JSON.stringify(e),now_utc:d.now}));
 }
 assert.throws(()=>prepareTerminalControl(s,wasm,'1','1',{inner_event_json:d.abort,now_utc:JSON.parse(d.abort).expires_at}));assert.deepEqual(s,original);
});
test('saved pre-READY ABORT cannot be reinterpreted as an installed READY obligation or transport ACK',()=>{
 const d=terminalFixture(),p=prepareTerminalControl(draft(d),wasm,'1','1',{inner_event_json:d.abort,now_utc:d.now});
 for(const change of [s=>s.state.ready_sent=true,s=>s.state.watch_installed=true,s=>s.runtime.local_ready_json=d.ready,s=>s.runtime.watch={paused:true,round:'0'},s=>s.outbox[0].acknowledged=true,s=>s.private_material.terminal_controls.ABORT.format='purity-browser-terminal-control-v1']){
  const s=structuredClone(p.next);change(s);assert.throws(()=>validateTerminalControlHistory(s,wasm,'2','1'));
 }
});
test('terminal preparation preserves modeled funds/exposure and original outbox in all role mappings without claiming chain proof',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const d=terminalFixture(side,party,leg),s=source(d,true),original=structuredClone(s),p=prepareTerminalControl(s,wasm,'4','2',{inner_event_json:d.abort,now_utc:d.now});
  assert.deepEqual(s,original);assert.deepEqual(p.next.state,{...s.state,recovery_only:true});assert.deepEqual(p.next.outbox.slice(0,-1),s.outbox);assert.equal(p.next.private_material.model_only_funding_record,'retained');validateTerminalControlHistory(p.next,wasm,'5','2');
  const repeated=prepareTerminalControl(p.next,wasm,'5','2',{inner_event_json:d.abort,now_utc:JSON.parse(d.abort).expires_at});assert.equal(repeated.next,null);assert.equal(repeated.id,p.id);assert.throws(()=>terminalAction(p.next,wasm,p.id,JSON.parse(d.abort).expires_at));
 }
});
test('terminal historical validation rejects changed counter, original READY, pause and outbox bindings',()=>{
 const d=terminalFixture(),prepared=prepareTerminalControl(source(d),wasm,'4','2',{inner_event_json:d.abort,now_utc:d.now});
 for(const change of [s=>s.private_material.terminal_controls.ABORT.source_revision='5',s=>s.private_material.terminal_controls.ABORT.source_epoch='3',s=>s.runtime.local_ready_json=d.peer_ready,s=>s.runtime.watch.paused=false,s=>s.runtime.watch_pause_causes=[],s=>s.outbox.at(-1).payload.inner_event_json=d.peer_abort]){
  const s=structuredClone(prepared.next);change(s);assert.throws(()=>validateTerminalControlHistory(s,wasm,'5','2'));
 }
});
test('an expired original local ABORT does not block a separate current receipt-only ACK',()=>{
 const d=terminalFixture(),a=prepareTerminalControl(source(d),wasm,'4','2',{inner_event_json:d.abort,now_utc:d.now}),s=a.next,now=String(BigInt(JSON.parse(d.abort).expires_at)+1n);
 s.private_material.private_peer_abort={inner_event_json:d.peer_abort};
 const ack=signRiskEvent(JSON.parse(d.ack),e=>{e.created_at=now;e.expires_at=String(BigInt(now)+300n);},1),b=prepareTerminalControl(s,wasm,'5','2',{inner_event_json:JSON.stringify(ack),now_utc:now});
 validateTerminalControlHistory(b.next,wasm,'6','2');assert.equal(terminalAction(b.next,wasm,b.id,now).kind,'ABORT_ACK');assert.equal(b.next.private_material.terminal_controls.ABORT.inner_event_json,d.abort);
});
test('a current explicit later-second send retains original signed PRIVATE timestamps',()=>{
 const d=terminalFixture(),p=prepareTerminalControl(source(d),wasm,'4','2',{inner_event_json:d.abort,now_utc:d.now}),now=String(BigInt(d.now)+2n),hex=n=>n.toString(16).padStart(64,'0'),outer=wasm.seal_event(d.abort,JSON.stringify(JSON.parse(d.context).take),hex(1),JSON.stringify({nonce:hex(81),entropy:hex(82),aux:hex(83)}),now);
 const next=prepareTerminalAttempt(p.next,wasm,'5','2',{action_id:p.id,request_id:hex(81),relay_url:'ws://127.0.0.1:18877/ws',outer_json:outer,started_at_utc:now,now_utc:now});
 validateTerminalControlHistory(next,wasm,'6','2');assert.equal(JSON.parse(next.private_material.terminal_attempts[0].outer_json).created_at,d.now);
});

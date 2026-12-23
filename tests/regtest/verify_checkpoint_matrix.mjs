import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';

const sha=b=>createHash('sha256').update(b).digest();
const hash=b=>sha(b).toString('hex');
const tagged=(tag,body)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,Buffer.from(canonicalize(body))]));};
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
function signed(event) {
 const {event_id,signature,...body}=event;
 assert.equal(tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
}
function disk(snapshot,trade,accept) {
 const [epoch,trades,outbox]=snapshot.sealed_rows;
 assert(Number.isSafeInteger(epoch)&&epoch>0);assert.equal(epoch,snapshot.writer_epoch);
 assert.equal(hash(Buffer.from(JSON.stringify(snapshot.sealed_rows))),snapshot.actual_digest);
 assert.deepEqual(snapshot.trades,trades.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(snapshot.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 assert.equal(trades.length,1);assert.equal(trades[0][0],trade);
 assert.deepEqual(outbox.map(row=>[row[0],row[1]]),outbox.map(row=>[row[0],row[1]]).sort());
 const open=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,42),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const state=open(['state',trade,trades[0][1]],trades[0][2]);
 assert.equal(state.ready_sent,true);assert.equal(state.watch_installed,true);assert.equal(state.recovery_only,false);
 assert.deepEqual(state.signed_agreement_transcript.accept,accept);
 assert.equal(state.watch_plan.agreement_id,accept.payload.agreement_id);
 const actions=outbox.map(([owner,id,sealed,sent])=>{
  assert.equal(owner,trade);assert([0,1].includes(sent));
  return {id,sent,payload:open(['action',trade,id],sealed)};
 });
 const ready=actions.filter(a=>a.payload.type==='READY');assert.equal(ready.length,1);
 assert.equal(ready[0].id,state.ready_event_id);assert.deepEqual(ready[0].payload.event,state.ready_event);
 signed(state.ready_event);
 const funds=actions.filter(a=>a.payload.type==='BROADCAST_FUNDING');
 assert.equal(actions.length,ready.length+funds.length);
 for(const action of funds) {
  assert.equal(action.id,`funding:${state.frozen_funding.txid}`);assert.equal(action.sent,0);
  assert.deepEqual(action.payload,{type:'BROADCAST_FUNDING',txid:state.frozen_funding.txid,raw_hex:state.frozen_funding.raw_hex});
 }
 assert.equal(state.funding_released===true,funds.length===1);
 return {state,funds,revision:trades[0][1]};
}
function projection(view,opened,{locators=true}={}) {
 assert.equal(view.revision,opened.revision);
 assert.deepEqual(view.frozen_funding,opened.state.frozen_funding??null);
 if(locators)assert.deepEqual(view.funding_input_locators,opened.state.funding_input_locators??null);
 assert.equal(view.funding_released,opened.state.funding_released===true);
 assert.equal(view.pending_funds,opened.funds.length);
 assert.deepEqual(view.staged_at_utc,opened.state.staged_at_utc??null);
}
function check(row,accept,electrum) {
 const trade=accept.payload.settlement.trade_id;
 assert(['first','second'].includes(row.leg));assert(['prepare','queue'].includes(row.operation));
 assert(Object.hasOwn(phases,row.phase));assert.equal(row.exit_code,phases[row.phase]);
 assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});
 assert.equal(row.quote_calls_at_fault,row.operation==='prepare'?1:0);
 assert.equal(row.broadcast_calls,0);assert.equal(row.pool_empty,true);
 assert.equal(row.inputs_unspent.length,1);assert.deepEqual(row.inputs_unspent,[true]);
 assert.deepEqual(row.config_refusals,row.operation==='prepare'&&row.phase==='before_prepare'?
  ['unknown_phase','nonstring_phase','missing_count','missing_guard','zero_count','large_count'].map(name=>({case:name,exit_code:1,disk_unchanged:true})):[]);
 const before=disk(row.before_disk,trade,accept),crashed=disk(row.crashed_disk,trade,accept);
 projection(row.before,before);
 assert.equal(row.before_disk.pending,null);assert.equal(row.before_disk.current_digest,row.before_disk.actual_digest);
 assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);
 const committed=['after_state_commit','after_finish'].includes(row.phase);
 assert.equal(crashed.revision,before.revision+Number(committed));
 if(!committed) {
  assert.deepEqual(row.crashed_disk.sealed_rows.slice(1),row.before_disk.sealed_rows.slice(1));
  assert.deepEqual(crashed.state,before.state);
 }
 if(['before_prepare','after_finish'].includes(row.phase)) {
  assert.equal(row.crashed_disk.pending,null);assert.equal(row.crashed_disk.actual_digest,row.crashed_disk.current_digest);
 } else {
  const [previous,next]=row.crashed_disk.pending;assert.match(previous,/^[0-9a-f]{64}$/);assert.match(next,/^[0-9a-f]{64}$/);
  assert.notEqual(previous,next);assert.equal(previous,row.crashed_disk.current_digest);
  assert.equal(row.crashed_disk.actual_digest,committed?next:previous);
 }
 let candidate;
 if(row.operation==='prepare') {
  assert.equal(before.state.frozen_funding,undefined);assert.equal(before.funds.length,0);
  assert.equal(Boolean(crashed.state.frozen_funding),committed);assert.equal(crashed.funds.length,0);
  candidate=committed?crashed.state.frozen_funding:row.retry?.frozen_funding;
 } else {
  assert(row.prepared);assert.deepEqual(before.state.frozen_funding,row.prepared.frozen_funding);
  assert.deepEqual(crashed.state.frozen_funding,before.state.frozen_funding);
  assert.equal(before.funds.length,0);assert.equal(crashed.funds.length,Number(committed));
  candidate=row.prepared.frozen_funding;
 }
 if(row.phase==='after_prepare') {
  assert.deepEqual(row.refusal,{helper_exit:1,helper_conflict:true,agent_exit:1,agent_checkpoint_conflict:true,disk_unchanged:true});
  assert.equal(row.recovered,null);assert.equal(row.retry,null);assert.equal(row.native_cycle,null);
  assert.equal(row.recovered_disk,null);assert.deepEqual(row.refusal_disk,row.crashed_disk);
  assert.equal(row.final,undefined);assert.equal(row.final_disk,undefined);
  if(candidate)verifyFunding(row.prepared,BigInt(accept.payload.settlement[row.leg].amount),htlcScript(accept.payload.settlement[row.leg],accept.payload.settlement.secret_hash));
  return candidate?.txid;
 }
 assert.equal(row.refusal,null);assert.equal(row.recovered.result.Ok,'Inspected');
 assert.equal(row.refusal_disk,null);
 const recovered=disk(row.recovered_disk,trade,accept);projection(row.recovered,recovered);
 assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
 assert.equal(row.recovered_disk.pending,null);assert.equal(row.recovered_disk.actual_digest,row.recovered_disk.current_digest);
 assert.equal(row.recovered_disk.writer_epoch,row.crashed_disk.writer_epoch+1);
 const retry=row.retry;
 assert.deepEqual(retry.frozen_funding,candidate);
 assert.equal(retry.before_revision,crashed.revision);
 assert.equal(retry.revision,crashed.revision+Number(!committed));
 assert.deepEqual(retry.result.Ok,{[row.operation==='prepare'?(committed?'AlreadyFrozen':'Frozen'):(committed?'AlreadyQueued':'Queued')]:{txid:candidate.txid}});
 if(row.operation==='prepare')assert.equal(retry.signer_calls,committed?0:1);
 const final=disk(row.final_disk,trade,accept);projection(row.final,final);
 assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.current_digest,row.final_disk.actual_digest);
 assert(row.final_disk.writer_epoch>row.crashed_disk.writer_epoch);
 assert.deepEqual(final.state.frozen_funding,candidate);
 assert.deepEqual(final.state.funding_input_locators,(row.prepared??row.retry).funding_input_locators);
 assert.equal(final.funds.length,Number(row.operation==='queue'));
 assert.equal(row.native_cycle.backend_errors,0);assert.deepEqual(row.native_cycle.funding_queues,[]);
 assert.deepEqual(row.native_cycle.funding_preparations,[]);
 assert.deepEqual(row.native_cycle.funding_dispatches,!electrum&&row.operation==='queue'?[{trade_id:trade,status:'no_local_policy'}]:[]);
 if(electrum)assert.equal(row.native_cycle.funding_dispatch_configured,false);
 const proof=row.operation==='queue'?row.prepared:row.retry;
 const term=accept.payload.settlement[row.leg];
 verifyFunding(proof,BigInt(term.amount),htlcScript(term,accept.payload.settlement.secret_hash));
 if(row.operation==='queue')assert.deepEqual(retry.funding_actions,final.funds.map(a=>a.payload));
 return candidate.txid;
}

const paths=process.argv.slice(2);assert.equal(paths.length,2,'require normal and reverse checkpoint matrix reports');
const directions=new Set(),uniqueFunding=new Set();let cases=0,negatives=0,eventChecks=0,configRefusals=0,ambiguousRefusals=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));
 assert.equal(p.schema,'native-funding-preparation-evidence-v1');assert.equal(p.status,'passed');
 const electrum=p.source==='electrum';
 if(electrum){
  assert.deepEqual(Object.keys(p.electrum_methods).sort(),['bitcoin','purity']);
  assert(Object.values(p.electrum_methods).every(methods=>methods.includes('blockchain.scripthash.listunspent')));
 }else assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
 assert.equal(p.checkpoint_matrix?.length,16,'checkpoint matrix evidence required');
 assert(!directions.has(p.reverse));directions.add(p.reverse);
 for(const event of p.checkpoint_events){signed(event);eventChecks++;}
 const accept=p.checkpoint_events.find(e=>e.message_type==='ACCEPT');assert(accept);
 assert.equal(tagged('Purity/Settlement/v1',accept.payload.settlement),accept.payload.agreement_id);
 assert.equal(p.cases.length,2);assert.equal(p.first_broadcast_source,'native_agent');assert.equal(p.second_mempool_empty,true);
 const covered=new Set();
 for(const row of p.checkpoint_matrix) {
  const id=`${row.leg}/${row.operation}/${row.phase}`;assert(!covered.has(id));covered.add(id);
  const txid=check(row,accept,electrum);if(txid)uniqueFunding.add(txid);cases++;
  configRefusals+=row.config_refusals.length;ambiguousRefusals+=Number(row.phase==='after_prepare');
  const mutations=[r=>{r.exit_code=0;},r=>{r.marker.fixture_checkpoint_exit.phase='unknown';},
   r=>{r.crashed_disk.actual_digest='00'.repeat(32);},r=>{r.crashed_disk.sealed_rows[1][0][1]++;},
   r=>{const b=Buffer.from(r.crashed_disk.sealed_rows[1][0][2],'hex');b[0]^=1;r.crashed_disk.sealed_rows[1][0][2]=b.toString('hex');},
   r=>{r.quote_calls_at_fault++;},r=>{r.broadcast_calls=1;},r=>{r.inputs_unspent[0]=false;}];
  if(row.phase==='after_prepare')mutations.push(r=>{r.refusal.disk_unchanged=false;});
  else mutations.push(r=>{r.retry.frozen_funding.prevouts[0].amount_sat='1';},r=>{r.native_cycle.funding_dispatches=[{status:'broadcast_accepted'}];});
  for(const mutate of mutations){const bad=structuredClone(row);mutate(bad);assert.throws(()=>check(bad,accept,electrum));negatives++;}
 }
 assert.equal(covered.size,16);
}
console.log(JSON.stringify({status:'passed',checkpoint_cases:cases,directions:directions.size,
 unique_funding_transactions:uniqueFunding.size,event_signature_checks:eventChecks,tamper_rejections:negatives,
 invalid_configuration_refusals:configRefusals,ambiguous_checkpoint_refusals:ambiguousRefusals}));

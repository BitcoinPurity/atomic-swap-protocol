import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {reset,open,counts,reseal} from './verify_mixed_refund_history.mjs';
import {verifyElectrumFunding} from './verify_supervised_funding.mjs';
const sha=v=>createHash('sha256').update(v).digest();
export function validateFundingFenceEdge(g,trade,txid,existingMempool=[],replacedMempool=null) {
 assert(['before_request','accepted_response'].includes(g.boundary));const b=g.held_disk,o=g.observer_disk;
 assert.equal(b.pending,null);assert.equal(b.actual_digest,b.current_digest);assert.deepEqual(g.waiting_disk,b);
 assert.deepEqual(g.probe,{trade_id:trade,checkpoint_digest:b.current_digest,pending_checkpoint:null});
 assert.equal(g.first_alive_while_waiting,true);assert.equal(g.inspector_alive_while_waiting,true);
 assert(Number.isSafeInteger(g.first_pid)&&g.first_pid>0);assert(Number.isSafeInteger(g.inspector_pid)&&g.inspector_pid>0);assert.notEqual(g.first_pid,g.inspector_pid);
 assert(Number.isSafeInteger(g.held_ms)&&g.held_ms>=150&&g.held_ms<5000);
 const path=g.takeover_path??'kill';assert(['kill','release'].includes(path));
 assert.equal(g.first_exit_code,path==='release'?1:-9);
 if(path==='release') {
  assert.equal(g.released_while_old_agent_alive,true);assert.equal(g.test_killed_old_agent,false);
  assert(['recovery cycle failed','funding queue cycle failed','CPFP dispatch cycle failed',
   'CPFP preparation cycle failed','CPFP replacement cycle failed','first redeem replacement cycle failed',
   'second redeem replacement cycle failed','maker inventory cycle failed','maker unreleased inventory cycle failed',
   'maker cancellation inventory cycle failed','watch review cycle failed'].includes(g.old_failure_line));
 }
 assert.equal(o.writer_epoch,b.writer_epoch+1);assert.equal(o.pending,null);assert.equal(o.actual_digest,o.current_digest);assert.notEqual(o.actual_digest,b.actual_digest);
 assert.deepEqual(o.trades,b.trades);assert.deepEqual(o.outbox,b.outbox);
 assert.equal(g.received_before_kill,1);assert.equal(g.forwarded_before_kill,Number(g.boundary==='accepted_response'));
 assert.equal(g.received_after_recovery,g.boundary==='before_request'?2:1);assert.equal(g.forwarded_after_recovery,1);
 if(replacedMempool!==null){assert.equal(existingMempool.length,0);assert.notEqual(replacedMempool,txid);}
 const pool=g.boundary==='before_request'?(replacedMempool!==null?[replacedMempool]:existingMempool):[...existingMempool,txid];
 assert.deepEqual([...g.mempool_while_held].sort(),[...pool].sort());
}
export function validateFundingObservations(state,prior,p,paths,fundings,terms) {
 const cursors=state.watch_cursors;assert.deepEqual(Object.keys(cursors).sort(),['first','second']);
 for(const leg of ['first','second']) {
  const name=leg==='first'?p.first_chain:p.first_chain==='bitcoin'?'purity':'bitcoin';
  const c=cursors[leg],height=Number(c.tip_height),old=prior.watch_cursors[leg];
  assert(Number.isSafeInteger(height)&&height>=Number(old.tip_height)&&height<paths[name].length);
  assert.deepEqual(c,{next_height:String(height+1),tip_height:String(height),tip_hash:paths[name][height],observed_at_utc:c.observed_at_utc});
  assert.match(c.observed_at_utc,/^[1-9][0-9]*$/);const at=BigInt(c.observed_at_utc);
  assert(at>=BigInt(p.observed_start_utc)&&at<=BigInt(p.observed_end_utc)&&at>=BigInt(old.observed_at_utc));
 }
 const expected=[];
 for(const [leg,f] of Object.entries(fundings))if(f.height<=Number(cursors[leg].tip_height))expected.push({
  leg,outpoint:f.txid+':0',block_hash:f.block_hash,height:String(f.height),value_sat:terms[leg].amount});
 assert.deepEqual(state.watch_hits.slice(0,prior.watch_hits.length),prior.watch_hits);
 assert.deepEqual(state.watch_hits.slice().sort((a,b)=>a.leg.localeCompare(b.leg)),expected.sort((a,b)=>a.leg.localeCompare(b.leg)));
 for(const [leg,records] of Object.entries(state.htlc_funding_history??{})) {
  const f=fundings[leg];assert(f&&f.height<=Number(cursors[leg].tip_height));
  assert.deepEqual(records,[{outpoint:f.txid+':0',block_hash:f.block_hash,height:String(f.height)}]);
 }
 for(const [leg,records] of Object.entries(prior.htlc_funding_history??{}))assert.deepEqual(state.htlc_funding_history?.[leg],records);
 if(state.funding_confirmation) {
  const f=fundings[p.funding_leg],c=state.funding_confirmation,height=Number(c.tip_height);
  const name=p.funding_leg==='first'?p.first_chain:p.first_chain==='bitcoin'?'purity':'bitcoin';
  assert(Number.isSafeInteger(height)&&height>=f.height&&height<=Number(cursors[p.funding_leg].tip_height));
  assert.deepEqual(c,{agreement_id:p.agreement_id,txid:f.txid,block_hash:f.block_hash,
   tip_hash:paths[name][height],tip_height:String(height),confirmations:String(height-f.height+1)});
 }
 if(prior.funding_confirmation)assert.deepEqual(state.funding_confirmation,prior.funding_confirmation);
 if(state.secret_scan_cursor) {
  assert.equal(p.funding_leg,'second');const f=fundings.second,c=state.secret_scan_cursor,height=Number(c.tip_height);
  const name=p.first_chain==='bitcoin'?'purity':'bitcoin';
  assert(Number.isSafeInteger(height)&&height>=f.height&&height<=Number(cursors.second.tip_height));
  assert.deepEqual(c,{agreement_id:p.agreement_id,funding_block_hash:f.block_hash,second_outpoint:f.txid+':0',
   next_height:String(height+1),tip_hash:paths[name][height],tip_height:String(height)});
  if(prior.secret_scan_cursor)assert(height>=Number(prior.secret_scan_cursor.tip_height));
 }
 if(prior.secret_scan_cursor)assert(state.secret_scan_cursor);

}
function project(v){if(Array.isArray(v))return v.map(project);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>!['sealed_rows','private_package','secret'].includes(k)).map(([k,x])=>[k,project(x)]));return v;}

function verifyElectrumWriterRace(p,privateMode) {
 const signatures=verifyElectrumFunding(p),r=p.writer_race,s=p.supervised;
 assert.equal(p.dispatched_cycle,null);assert.equal(p.broadcasts_at_crash,1);
 assert(r.boundary==='before_request'||r.boundary==='accepted_response');assert.equal(typeof r.live_writer,'boolean');
 assert(r.wait_ms>=150 && r.wait_ms<5000);
 const confirmed=r.boundary==='accepted_response'||r.live_writer, status=confirmed?'confirmed':'broadcast_unknown';
 const expected=st=>[{trade_id:p.trade_id,status:st}];
 assert.deepEqual(r.mempool_while_held,r.boundary==='accepted_response'?[p.funding_txid]:[]);
 assert.deepEqual(s.records.filter(line=>Object.hasOwn(line,'event')),s.events);
 assert.deepEqual(s.events.map(e=>e.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 const [start,exit,,restart,stop]=s.events;
 assert.notEqual(start.pid,restart.pid);assert.equal(exit.pid,start.pid);
 assert.equal(exit.exit_code,r.live_writer?1:-9);assert.equal(stop.pid,restart.pid);assert.equal(s.child_reaped_on_stop,true);
 assert(Number.isSafeInteger(r.inspector_pid)&&r.inspector_pid>0&&r.inspector_pid!==start.pid&&r.inspector_pid!==restart.pid);
 const first=confirmed?s.mempool_cycle:s.unknown_cycle;
 assert.deepEqual(first.funding_dispatches,expected(confirmed?'in_mempool':'broadcast_unknown'));
 const match=record=>s.records.findIndex(v=>canonicalize(v)===canonicalize(record));
 assert(match(first)>match(restart));
 if(confirmed) {
  assert(p.confirmed_transaction);assert.equal(s.unknown_cycle,null);
  assert.deepEqual(s.confirmed_cycle.funding_dispatches,expected('confirmed'));
  assert(match(s.confirmed_cycle)>match(first));
  assert.deepEqual(p.confirmed_cycle.funding_dispatches,expected('confirmed'));
 } else {
  assert.equal(p.confirmed_transaction,null);assert.equal(p.confirmed_cycle,null);
  assert.equal(s.confirmed_cycle,null);assert.equal(s.mempool_cycle,null);
 }
 assert.deepEqual(p.restarted_cycle.funding_dispatches,expected(status));
 const {before_disk:before,held_disk:held,inspector_disk:observer,resolved_disk:resolved}=r;
 for(const disk of [before,held,observer,resolved]) {
  assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);
  assert.match(disk.current_digest,/^[0-9a-f]{64}$/);assert.equal(disk.trades.length,1);
  assert.equal(disk.trades[0].id,p.trade_id);
 }
 assert.equal(held.writer_epoch,before.writer_epoch+1);
 assert.equal(observer.writer_epoch,held.writer_epoch+1);
 assert(resolved.writer_epoch>observer.writer_epoch);
 assert(held.trades[0].revision>before.trades[0].revision);
 assert.deepEqual(held.outbox,before.outbox);assert.deepEqual(observer.outbox,held.outbox);
 if(!r.live_writer)assert.deepEqual(observer.trades,held.trades);
 assert.equal(r.competing_inspect.exit_code,0);assert.equal(r.competing_inspect.stderr,'');
 assert.equal(r.competing_inspect.children_reaped,true);
 assert.equal(r.competing_inspect.records.length,2);assert.equal(r.competing_inspect.records[1].status,'inspected');
 assert.deepEqual(r.competing_inspect.records[0],{fixture_writer_open_ready:{
  trade_id:p.trade_id,checkpoint_digest:held.current_digest,pending_checkpoint:null}});
 if(privateMode) {
  const accept=p.signed_events.find(row=>row.event.message_type==='ACCEPT').event;
  const snapshots=[before,held,observer,resolved].map(disk=>open(disk,{accept}));
  const initial=snapshots[0].state,attempt=snapshots[1].state.electrum_funding_dispatch;
  assert.equal(initial.electrum_funding_dispatch,undefined);
  assert.equal(attempt.state,'unknown');assert.equal(attempt.txid,p.funding_txid);
  assert.equal(attempt.wtxid,Buffer.from(sha(sha(Buffer.from(p.funding_raw,'hex')))).reverse().toString('hex'));
  for(const [i,{state,actions}] of snapshots.entries()) {
   assert.deepEqual(state.frozen_funding,p.funding_preparation.frozen_funding);
   assert.equal(state.funding_released,true);assert.equal(state.secret_exposure_possible??false,false);
   assert.notEqual(state.recovery_only,true);
   const id='funding:'+p.funding_txid,action=actions.find(row=>row.id===id);
   assert.deepEqual(action.payload,{type:'BROADCAST_FUNDING',txid:p.funding_txid,raw_hex:p.funding_raw});
   if(i<3||!confirmed)assert.equal(action.sent,0);
   if(i>0) {
    const found=state.electrum_funding_dispatch;
    assert.deepEqual({...found,state:'unknown'},attempt);
    assert(found.state==='unknown'||r.live_writer&&found.state==='accepted');
   }
  }
  const final=snapshots[3].state.funding_confirmation;
  if(confirmed) {
   assert.equal(final.txid,p.funding_txid);assert.equal(final.block_hash,p.confirmed_transaction.block_hash);
   assert(Number(final.confirmations)>=1);
  } else assert.equal(final,undefined);
 }
 return {event_signature_checks:signatures,funding_signature_checks:1,snapshot_decrypts:counts.snapshot_decrypts};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try {
 const privateMode=process.argv[2]==='--local-input';assert(privateMode||process.argv[2]==='--public-report');const p=JSON.parse(readFileSync(privateMode?0:process.argv[3],'utf8'));reset();
 const result=verifyElectrumWriterRace(p,privateMode);
 const cases=[v=>v.writer_race.inspector_disk.writer_epoch++,v=>v.writer_race.wait_ms=0,
  v=>v.supervised.events[1].exit_code=0,v=>v.funding_broadcast_calls=2,
  v=>v.writer_race.competing_inspect.records.shift(),v=>v.funding_raw='00'];
 const publicCases=cases.length;
 if(privateMode)cases.push(
  v=>reseal(v.writer_race.held_disk,state=>state.electrum_funding_dispatch.wtxid='ff'.repeat(32)),
  v=>reseal(v.writer_race.resolved_disk,state=>state.funding_released=false),
  v=>reseal(v.writer_race.resolved_disk,action=>action.raw_hex='00','funding:'+p.funding_txid));
 for(const mutate of cases){
  const changed=structuredClone(p);mutate(changed);
  assert.throws(()=>verifyElectrumWriterRace(changed,privateMode),{code:'ERR_ASSERTION'});
 }
 const verification={...result,tamper_rejections:cases.length,valid_aead_semantic_rejections:cases.length-publicCases,mode:privateMode?'local-private':'public-projection'};
 process.stdout.write(JSON.stringify(privateMode?{...project(p),verification}:{status:'passed',...verification})+'\n');
}catch(e){process.stderr.write('funding writer race verification rejected '+String(e.stack).split('\n').filter(x=>/^\s+at /.test(x)).join('\n')+'\n');process.exitCode=1;}

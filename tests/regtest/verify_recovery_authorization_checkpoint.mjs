import assert from 'node:assert/strict';
import {open,authorization,counts,digest} from './verify_mixed_refund_history.mjs';
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84,before_decision:91,after_decision:92};
function stable(s){assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);}
export function validateCheckpointEdge(row,trade) {
 const {phase,before_disk:b,crashed_disk:c}=row;
 assert(Object.hasOwn(phases,phase));assert.equal(row.exit_code,phases[phase]);assert.equal(row.packet.phase,phase);assert.equal(row.packet.trade_id,trade);
 stable(b);assert.equal(c.writer_epoch,b.writer_epoch);
 const committed=['after_state_commit','after_finish'].includes(phase);
 const before=b.trades.find(t=>t.id===trade),crashed=c.trades.find(t=>t.id===trade);assert(before&&crashed);
 assert.equal(crashed.revision,before.revision+Number(committed));
 assert.deepEqual(c.trades.filter(t=>t.id!==trade),b.trades.filter(t=>t.id!==trade));
 if(!committed){assert.deepEqual(c.trades,b.trades);assert.deepEqual(c.outbox,b.outbox);assert.equal(c.actual_digest,b.actual_digest);}
 else{assert.notEqual(crashed.sealed_digest,before.sealed_digest);assert.notEqual(c.actual_digest,b.actual_digest);}
 if(['before_prepare','after_finish','before_decision','after_decision'].includes(phase))stable(c);
 else{assert.equal(c.pending.length,2);assert.equal(c.current_digest,b.actual_digest);assert.equal(c.pending[0],b.actual_digest);assert.notEqual(c.pending[0],c.pending[1]);assert.equal(c.actual_digest,c.pending[Number(committed)]);}
 return committed;
}
function decode(s,p) {
 // Pending state is checked above; normalize only the independent AEAD decoder's stable-store precondition.
 return open({...s,pending:null,current_digest:s.actual_digest},p);
}
function observed(state,prior,body,p,g) {
 const {watch_cursors:old,...oldFixed}=prior,{watch_cursors:next,...fixed}=state;
 assert.deepEqual(fixed,oldFixed);
 for(const [i,leg] of ['first','second'].entries()) {
  const c=next[leg],tip=body.chains[i].tip;
  assert.deepEqual(c,{next_height:String(BigInt(tip.height)+1n),tip_hash:tip.tip_hash,tip_height:tip.height,observed_at_utc:c.observed_at_utc});
  assert(BigInt(c.observed_at_utc)>=BigInt(old[leg].observed_at_utc));
  assert(BigInt(c.observed_at_utc)>=BigInt(g.started_utc)&&BigInt(c.observed_at_utc)<=BigInt(g.finished_utc));
 }
}
export function verifyRecoveryCheckpoints(g,p,privateMode) {
 const trade=p.accept.payload.trade_id;
 const cpfp=p.indexed_cpfp_history??p.cpfp_history;
 const available=[...p.attempts,...cpfp.attempts];
 assert.equal(g.scope,'recovery-authorization-cli-checkpoint-v1');assert.equal(g.same_config_restarts,true);
 assert(Number.isSafeInteger(g.started_utc)&&Number.isSafeInteger(g.finished_utc));
 assert(g.started_utc>=p.observed_start_utc&&g.finished_utc<=p.observed_end_utc&&g.finished_utc>=g.started_utc);
 assert.deepEqual(g.source_before,g.source_after);assert.deepEqual(g.source_before,p.replacement_after_disk);
 assert.deepEqual(g.chain_after,g.chain_before);assert.deepEqual(g.runtime_broadcasts,{purity:{broadcasts:0,quotes:0},bitcoin:{broadcasts:0,quotes:0}});
 assert.deepEqual(g.rows.map(r=>r.phase),Object.keys(phases));
 const source=privateMode?open(g.source_before,p):null;
 if(source){assert.equal(source.state.recovery_only,true);assert.equal(source.state.recovery_authorizations.length,1);assert.deepEqual(source.actions,[]);}
 for(const row of g.rows) {
  const committed=validateCheckpointEdge(row,trade),{before_disk:b,crashed_disk:c,final_disk:f}=row;
  assert.deepEqual(row.copied_disk,g.source_before);assert.equal(b.writer_epoch,g.source_before.writer_epoch+1);
  assert.equal(row.packet.operation,'recovery_authorization');assert.match(row.packet.fault_id,/^[0-9a-f]{64}$/);
  assert.equal(row.config_unchanged,true);assert.equal(row.controls_bound,true);assert.equal(row.children_reaped,true);assert.match(row.config_sha256,/^[0-9a-f]{64}$/);
  assert.deepEqual(row.config_fields,['config_version','journal_key_path','journal_path','checkpoint_path','command','public_regtest_recovery_fault']);
  if(row.phase==='before_prepare')assert.deepEqual(row.default_refusal,{exit_code:1,disk_unchanged:true,unknown_field_rejected:true});else assert.equal(row.default_refusal,null);
  const fault=row.faulted,review=fault.records[0],body=review.review;
  assert.equal(fault.exit_code,phases[row.phase]);assert.equal(fault.children_reaped,true);assert.equal(fault.stderr,'');assert.deepEqual(fault.reviewed_disk,b);
  assert.deepEqual(review,{status:'awaiting_approval',review:body,context:digest('Purity/LocalRecoveryAuthorization/v1',body),approval_timeout_seconds:30});
  assert.equal(body.trade_id,trade);assert.equal(body.role,p.role);assert.equal(body.writer_epoch,String(b.writer_epoch));assert.equal(body.journal_revision,String(b.trades[0].revision));
  assert(BigInt(body.reviewed_at_utc)>=BigInt(g.started_utc)&&BigInt(body.reviewed_at_utc)<=BigInt(g.finished_utc));
  assert.deepEqual(fault.records[1],{fixture_recovery_authorization_ready:{fault:row.packet,context:review.context}});
  assert.deepEqual(fault.records[2],row.phase.endsWith('decision')?{fixture_recovery_authorization_exit:row.phase}:{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});assert.equal(fault.records.length,3);
  for(const [i,leg] of ['first','second'].entries()) {
   const chain=g.chain_before[leg===p.leg?'own':'other'].tip,tip=body.chains[i].tip;
   assert.equal(tip.chain_profile,p.accept.payload.settlement[leg].chain_profile);
   if(p.source==='electrum'){assert.equal(tip.tip_hash,chain.hash);assert.equal(tip.height,String(chain.height));}
   else {assert.equal(tip.tip_hash,chain.bestblockhash);assert.equal(tip.height,String(chain.blocks));assert.equal(tip.mtp,String(chain.mediantime));assert.equal(tip.chainwork,chain.chainwork);}
  }
  const resumed=row.resumed;assert.equal(resumed.children_reaped,true);
  const episodes=[fault,...(row.denied?[row.denied]:[]),resumed];assert.equal(new Set(episodes.map(e=>e.pid)).size,episodes.length);for(const e of episodes)assert(Number.isSafeInteger(e.pid)&&e.pid>0);
  let record;
  if(row.phase==='after_prepare') {
   assert.equal(row.denied,null);assert.equal(row.denied_disk,null);assert.equal(resumed.exit_code,1);assert(resumed.stderr.includes('stage=guarded_writer'));assert.deepEqual(resumed.records,[]);assert.equal(resumed.reviewed_disk,null);assert.deepEqual(f,c);assert.equal(row.record??null,null);
  } else {
   stable(f);
   if(committed) {
    assert.equal(row.denied,null);assert.equal(row.denied_disk,null);assert.equal(resumed.exit_code,1);assert(resumed.stderr.includes('stage=review'));assert.deepEqual(resumed.records,[]);assert.equal(resumed.reviewed_disk,null);assert.equal(f.writer_epoch,b.writer_epoch+1);
    record=privateMode?decode(c,p).state.recovery_authorizations.at(-1):row.record;assert(record);
    if(privateMode){if(row.record)assert.deepEqual(row.record,record);row.record=record;}
    assert.deepEqual(record.body,body);assert.equal(record.context,review.context);
   } else {
    const denied=row.denied;assert(denied);assert.equal(denied.exit_code,0);assert.equal(denied.children_reaped,true);assert.equal(denied.stderr,'');assert.equal(denied.records.length,2);
    const denialReview=denied.records[0];assert.deepEqual(denialReview,{status:'awaiting_approval',review:denialReview.review,context:digest('Purity/LocalRecoveryAuthorization/v1',denialReview.review),approval_timeout_seconds:30});
    const held=denied.records[1];assert.equal(held.status,'not_approved');assert.equal(held.recovery_only,true);assert.equal(held.pending_count,0);assert.equal(held.authorization_count,1);
    stable(row.denied_disk);assert.equal(row.denied_disk.writer_epoch,b.writer_epoch+1);assert.equal(f.writer_epoch,b.writer_epoch+2);
    assert.equal(resumed.exit_code,0);assert.equal(resumed.stderr,'');assert.equal(resumed.records.length,2);assert.equal(resumed.records[1].status,'authorized');assert.equal(resumed.records[1].authorization_count,2);assert.equal(resumed.records[1].recovery_only,false);
    record=resumed.records[1].record;assert.deepEqual(resumed.records[0],{status:'awaiting_approval',context:record.context,review:record.body,approval_timeout_seconds:30});
    assert.notEqual(resumed.records[0].context,review.context);assert.notEqual(denied.records[0].context,review.context);assert.notEqual(denied.records[0].context,record.context);
   }
   authorization(record,p);
   const candidates=record.body.chains.flatMap(c=>c.transactions),money=candidates.filter(c=>c.action_id.startsWith('cancel:')||c.action_id.startsWith('cpfp:'));
   assert.equal(candidates.length,7);assert.equal(money.length,6);
   for(const t of money) {
    const candidate=available.find(a=>a.txid===t.txid);assert(candidate);
    const type=t.action_id.startsWith('cancel:')?'BROADCAST_CANCEL':'BROADCAST_CPFP';
    assert.equal(t.action_id,(type==='BROADCAST_CANCEL'?'cancel:':'cpfp:')+candidate.txid);
    assert.equal(t.candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',{type,txid:candidate.txid,raw_hex:candidate.raw_hex}));
    assert.equal(t.status.state,g.chain_before.own.mempool.includes(t.txid)?'mempool':'not_found');
   }
   if(privateMode) {
    const before=open(b,p),final=open(f,p),approved=committed?before:open(resumed.reviewed_disk,p);
    observed(before.state,source.state,body,p,g);
    if(!committed) {
     const denied=open(row.denied_disk,p),denialReview=open(row.denied.reviewed_disk,p);assert.deepEqual(denialReview,denied);
     assert.equal(row.denied.records[0].review.state_digest,digest('Purity/LocalRecoveryState/v1',denied.state));assert.equal(row.denied.records[0].review.journal_revision,String(denied.revision));assert.equal(row.denied.records[0].review.writer_epoch,String(row.denied_disk.writer_epoch));
     observed(denied.state,before.state,row.denied.records[0].review,p,g);assert.deepEqual(denied.actions,[]);
     observed(approved.state,denied.state,record.body,p,g);
    }
    assert.equal(record.body.state_digest,digest('Purity/LocalRecoveryState/v1',approved.state));assert.equal(record.body.journal_revision,String(approved.revision));assert.equal(record.body.writer_epoch,String((committed?b:resumed.reviewed_disk).writer_epoch));
    assert.equal(record.body.restored_revision,String(approved.state.restored_revision));
    const active={...approved.state,recovery_only:false,recovery_authorizations:[...approved.state.recovery_authorizations,record]};
    observed(final.state,active,record.body,p,g);assert.equal(final.state.recovery_authorizations.length,2);
    const actions=money.sort((a,b)=>a.action_id.localeCompare(b.action_id)).map(t=>({trade,id:t.action_id,sent:0,payload:{type:t.action_id.startsWith('cancel:')?'BROADCAST_CANCEL':'BROADCAST_CPFP',txid:t.txid,raw_hex:available.find(a=>a.txid===t.txid).raw_hex}}));
    assert.deepEqual(final.actions,actions);
    if(committed){const crashed=decode(c,p);assert.deepEqual(crashed.state,active);assert.deepEqual(crashed.actions,actions);assert.equal(crashed.revision,before.revision+1);}
    else assert.equal(final.revision,approved.revision+1);
   }
  }
  if(privateMode&&!committed)assert.deepEqual(decode(c,p),open(b,p));
 }
 if(g.writer_races)verifyWriterRaces(g,p,source,privateMode);
 counts.authorization_checkpoint_exits=(counts.authorization_checkpoint_exits??0)+6;
}

export function validateWriterRaceEdge(row) {
 assert.equal(typeof row.approved,'boolean');
 for(const disk of [row.copied_disk,row.stale.reviewed_disk,row.winner.reviewed_disk,row.winner_disk,row.rejected_disk,row.final_disk])stable(disk);
 assert.equal(row.stale.reviewed_disk.writer_epoch,row.copied_disk.writer_epoch+1);
 assert.equal(row.winner.reviewed_disk.writer_epoch,row.stale.reviewed_disk.writer_epoch+1);
 assert.deepEqual(row.rejected_disk,row.winner_disk);
 if(row.approved){assert.equal(row.fresh,null);assert.deepEqual(row.final_disk,row.winner_disk);}
 else{assert(row.fresh);stable(row.fresh.reviewed_disk);assert.equal(row.fresh.reviewed_disk.writer_epoch,row.winner_disk.writer_epoch+1);assert.equal(row.final_disk.writer_epoch,row.fresh.reviewed_disk.writer_epoch);}
 assert.equal(row.winner_disk.writer_epoch,row.winner.reviewed_disk.writer_epoch);
}
function verifyWriterRaces(g,p,source,privateMode) {
 assert.deepEqual(g.writer_races.map(r=>r.approved),[false,true]);
 for(const row of g.writer_races) {
  validateWriterRaceEdge(row);assert.deepEqual(row.copied_disk,g.source_before);assert.equal(row.config_unchanged,true);assert.match(row.config_sha256,/^[0-9a-f]{64}$/);
  const episodes=[row.stale,row.winner,...(row.fresh?[row.fresh]:[])];assert.equal(new Set(episodes.map(e=>e.pid)).size,episodes.length);
  for(const e of episodes) {
   assert(Number.isSafeInteger(e.pid)&&e.pid>0);assert.equal(e.children_reaped,true);
   const prompt=e.records[0];assert.deepEqual(prompt,{status:'awaiting_approval',review:prompt.review,context:digest('Purity/LocalRecoveryAuthorization/v1',prompt.review),approval_timeout_seconds:30});
   assert.equal(prompt.review.writer_epoch,String(e.reviewed_disk.writer_epoch));
   assert.equal(prompt.review.journal_revision,String(e.reviewed_disk.trades[0].revision));
   assert(BigInt(prompt.review.reviewed_at_utc)>=BigInt(g.started_utc)&&BigInt(prompt.review.reviewed_at_utc)<=BigInt(g.finished_utc));
  }
  assert.equal(row.stale.exit_code,1);assert(row.stale.stderr.includes('stage=authorization'));assert.equal(row.stale.records.length,1);
  assert.equal(row.winner.exit_code,0);assert.equal(row.winner.stderr,'');assert.equal(row.winner.records.length,2);
  assert.notEqual(row.stale.records[0].context,row.winner.records[0].context);
  const selected=row.approved?row.winner:row.fresh,record=selected.records[1].record;
  assert.equal(selected.exit_code,0);assert.equal(selected.stderr,'');assert.equal(selected.records.length,2);
  assert.equal(selected.records[1].status,'authorized');assert.equal(selected.records[1].authorization_count,2);assert.equal(selected.records[1].recovery_only,false);
  assert.deepEqual(record.body,selected.records[0].review);assert.equal(record.context,selected.records[0].context);authorization(record,p);
  assert.deepEqual(record.body.chains,g.rows[0].resumed.records[1].record.body.chains);
  if(!row.approved){assert.equal(row.winner.records[1].status,'not_approved');assert.equal(row.winner.records[1].authorization_count,1);assert.equal(row.winner.records[1].pending_count,0);assert.equal(row.winner.records[1].recovery_only,true);assert.notEqual(record.context,row.winner.records[0].context);}
  assert.notEqual(record.context,row.stale.records[0].context);
  if(privateMode) {
   const stale=open(row.stale.reviewed_disk,p),winner=open(row.winner.reviewed_disk,p),won=open(row.winner_disk,p),final=open(row.final_disk,p);
   observed(stale.state,source.state,row.stale.records[0].review,p,g);observed(winner.state,stale.state,row.winner.records[0].review,p,g);
   assert.deepEqual(stale.actions,[]);assert.deepEqual(winner.actions,[]);
   let approved=winner;
   if(!row.approved){assert.deepEqual(won,winner);approved=open(row.fresh.reviewed_disk,p);observed(approved.state,winner.state,record.body,p,g);assert.deepEqual(approved.actions,[]);}
   for(const [state,e] of [[stale,row.stale],[winner,row.winner],[approved,selected]])assert.equal(e.records[0].review.state_digest,digest('Purity/LocalRecoveryState/v1',state.state));
   assert.equal(record.body.journal_revision,String(approved.revision));assert.equal(final.revision,approved.revision+1);
   assert.deepEqual(final.state,{...approved.state,recovery_only:false,recovery_authorizations:[...approved.state.recovery_authorizations,record]});
   assert.deepEqual(final.actions,open(g.rows[0].final_disk,p).actions);
   if(row.approved)assert.deepEqual(won,final);
  }
 }
 counts.authorization_writer_races=(counts.authorization_writer_races??0)+2;
}

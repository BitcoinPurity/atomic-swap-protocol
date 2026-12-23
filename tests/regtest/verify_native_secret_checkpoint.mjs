// Independent local validation; encrypted fixture rows and preimages are never published.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const hash=b=>sha(b).toString('hex');
const tagged=(tag,b)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,b]));};
const digest=(tag,v)=>tagged(tag,Buffer.from(canonicalize(v)));
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const events=new Set(),secrets=new Set();let snapshots=0;
function signed(e) {
 const {event_id,signature,...body}=e;
 assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
 events.add(event_id);
}
function visit(v) {
 if(v===null||typeof v!=='object')return;
 if(v.event_id!==undefined&&v.signature!==undefined)signed(v);
 for(const child of Object.values(v))visit(child);
}
function project(v) {
 if(Array.isArray(v))return v.map(project);
 if(v!==null&&typeof v==='object') {
  assert(!Object.hasOwn(v,'secret_hex'));
  return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='sealed_rows').map(([k,x])=>[k,project(x)]));
 }
 return v;
}
function record(v,r) {
 assert.deepEqual(Object.keys(v).sort(),['version','storage_id','order_id','network_context','creator_party','creator_pubkey','reference_id','secret_hash','secret_hex'].sort());
 const key=Buffer.alloc(32);key[31]=r.creator_party==='maker'?1:2;
 assert.equal(v.version,'1');assert.equal(v.order_id,r.order.event_id);assert.equal(v.network_context,r.order.network_context);
 assert.equal(v.creator_party,r.creator_party);assert.equal(v.creator_pubkey,Buffer.from(schnorr.getPublicKey(key)).toString('hex'));
 assert.equal(v.reference_id,r.creator_party==='maker'?r.take.event_id:'11'.repeat(32));
 assert.match(v.secret_hex,/^[0-9a-f]{64}$/);assert.equal(v.secret_hash,hash(Buffer.from(v.secret_hex,'hex')));
 assert.notEqual(v.secret_hash,r.fixture_secret_hash);
 const {order_id,network_context,creator_party,creator_pubkey,reference_id}=v;
 assert.equal(v.storage_id,digest('Purity/LocalSwapSecret/v1',{order_id,network_context,creator_party,creator_pubkey,reference_id}));
 secrets.add(v.secret_hex);
}
function agreement(t,r) {
 const {order,take,accept}=t;
 assert.deepEqual(order,r.order);signed(order);signed(take);signed(accept);
 assert.equal(t.version,'1');assert.equal(t.future_tolerance_seconds,'0');assert.equal(t.verified_at_utc,accept.created_at);
 assert.equal(take.payload.order_id,order.event_id);assert.equal(accept.payload.order_id,order.event_id);
 assert.equal(accept.payload.take_id,take.event_id);assert.equal(accept.payload.settlement.taker_pubkey,take.author_pubkey);
 assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',accept.payload.settlement));
 assert.equal(accept.payload.trade_id,tagged('Purity/Trade/v1',Buffer.concat([Buffer.from(order.event_id,'hex'),Buffer.from(take.event_id,'hex'),Buffer.from(accept.nonce,'hex')])));
 assert.equal(accept.payload.settlement.order_id,order.event_id);assert.equal(accept.payload.settlement.take_id,take.event_id);
 assert.equal(accept.payload.settlement.trade_id,accept.payload.trade_id);
 if(r.creator_party==='taker')assert.equal(take.payload.secret_hash,accept.payload.settlement.secret_hash);
}
function stable(s) {assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);}
function open(s,r,keyByte=r.key_byte) {
 snapshots++;
 const [epoch,rows,outbox]=s.sealed_rows;
 assert.equal(s.writer_epoch,epoch);assert(Number.isSafeInteger(epoch)&&epoch>0);
 assert.equal(s.actual_digest,hash(Buffer.from(JSON.stringify(s.sealed_rows))));
 assert.deepEqual(s.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const decode=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,keyByte),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(rows.map(([id,revision,sealed])=>[id,decode(['state',id,revision],sealed)]));
 for(const [id,state] of states) {
  visit(state);
  for(const field of ['funding_released','secret_exposure_possible','funding_cancel_requested','recovery_only','ready_sent'])assert.notEqual(state[field],true);
  for(const field of ['frozen_funding','secret_exposure_record','watch_plan','ready_event','peer_ready_event','local_abort_event','peer_abort_event'])assert.equal(state[field],undefined);
  if(state.local_swap_secret) {record(state.local_swap_secret,r);assert.equal(state.kind,'local_swap_secret_v1');assert.equal(id,state.local_swap_secret.storage_id);assert.deepEqual(state.order,r.order);}
  if(state.signed_agreement_transcript) {agreement(state.signed_agreement_transcript,r);assert.equal(id,state.signed_agreement_transcript.accept.payload.trade_id);}
  if(state.initiator_secret) {
   record(state.initiator_secret,r);
   assert.deepEqual(state.initiator_secret,states.get(state.initiator_secret.storage_id).local_swap_secret);
   assert.equal(state.signed_agreement_transcript.accept.payload.settlement.secret_hash,state.initiator_secret.secret_hash);
  }
 }
 for(const [trade,id,sealed,sent] of outbox) {
  const action=decode(['action',trade,id],sealed);
  assert(['TAKE','ACCEPT'].includes(action.type));assert.equal(action.event.message_type,action.type);
  assert.equal(action.event.event_id,id);signed(action.event);assert([0,1].includes(sent));
 }
 return states;
}
function checkpoint(row) {
 const {before_disk:b,crashed_disk:c,final_disk:f,phase}=row;
 stable(b);assert.equal(c.writer_epoch,b.writer_epoch);
 const committed=['after_state_commit','after_finish'].includes(phase);
 if(['before_prepare','after_finish'].includes(phase))stable(c);
 else {assert.equal(c.pending.length,2);assert.notEqual(c.pending[0],c.pending[1]);assert.equal(c.current_digest,c.pending[0]);assert.equal(c.actual_digest,c.pending[committed?1:0]);}
 if(phase==='after_prepare')assert.deepEqual(f,c);
 else {assert.equal(f.writer_epoch,c.writer_epoch+1);stable(f);}
}
function supervision(row,r,g) {
 assert.equal(row.exit_code,phases[row.phase]);assert.equal(row.packet.operation,g.operation);
 assert.equal(row.packet.order_id,r.order.event_id);assert.equal(row.packet.reference_id,g.reference_id);
 assert.match(row.packet.fault_id,/^[0-9a-f]{64}$/);assert.equal(row.packet.phase,row.phase);
 assert.deepEqual(row.ready.fixture_secret_ready.packet,row.packet);
 assert.equal(row.config_unchanged,true);assert.equal(row.children_reaped,true);
 assert.equal(row.ambiguous_refused_without_write,row.phase==='after_prepare');
 const names=['agent_started','agent_exited','restarting','agent_started'].concat(row.phase==='after_prepare'?['agent_exited','restart_budget_exhausted']:['stopped']);
 assert.deepEqual(row.supervisor_events.map(e=>e.event),names);
 assert.notEqual(row.supervisor_events[0].pid,row.supervisor_events[3].pid);
 assert.equal(row.supervisor_events[1].exit_code,phases[row.phase]);assert.equal(row.supervisor_events[2].delay_seconds,4);
 assert.equal(row.records.filter(x=>x.fixture_checkpoint_exit).length,1);
 assert.deepEqual(row.records.find(x=>x.fixture_checkpoint_exit).fixture_checkpoint_exit,{phase:row.phase,ordinal:1});
 assert.equal(row.records.filter(x=>x.fixture_secret_ready).length,1);
 const fields=['config_version','journal_key_path','base_asset_profile_path','quote_asset_profile_path','base_dust_sat','quote_dust_sat','max_blocks','interval_ms','bitcoin','purity','journal_path','checkpoint_path','order_negotiation','public_regtest_secret_fault'];
 assert.deepEqual(row.config_fields,fields);assert.equal(row.grant.role,r.creator_party);
 assert.equal(row.grant.publish_negotiation,false);assert.equal(row.grant.send_ready,false);assert.equal(row.grant.ready_lifetime_seconds,undefined);
 if(r.creator_party==='maker') {assert.equal(row.grant.accepts.length,1);assert.equal(row.grant.accepts[0].take_id,g.reference_id);assert.equal(row.grant.accepts[0].generate_secret,true);}
 else {assert.equal(row.grant.intent_id,g.reference_id);if(g.operation==='bind')assert.equal(row.grant.take,undefined);else assert.equal(row.grant.take.generate_secret,true);}
 if(row.phase==='before_prepare') {
  assert.deepEqual(row.default_refusal,{exit_code:1,unknown_field_rejected:true,disk_unchanged:true});
  assert.deepEqual(row.invalid.map(v=>v.case),['extra_funds','extra_relay','publish','ready','wrong_reference','wrong_order','checkpoint_control','wrong_key']);
  for(const v of row.invalid){assert.equal(v.exit_code,1);assert.equal(v.disk_unchanged,true);}
 } else {assert.equal(row.default_refusal,null);assert.deepEqual(row.invalid,[]);}
 if(row.phase==='after_prepare') {assert.equal(row.supervisor_events[4].exit_code,1);assert.deepEqual(row.recovered,[]);}
 else {
  assert.equal(row.recovered.length,2);
  for(const cycle of row.recovered) {
   assert.equal(cycle.backend_errors,0);
   for(const field of ['funding_preparations','funding_queues','cpfp_dispatches','relay_inbox','relay_outbox','control_preparations','ready_preparations','funding_notice_preparations','maker_inventory','maker_cancel_inventory','maker_unreleased_inventory','funding_dispatches','first_redeem_dispatches','second_redeem_dispatches','refund_dispatches','cancel_dispatches'])assert.deepEqual(cycle[field],[]);
   for(const item of cycle.order_negotiations)assert(['prepare_secret','prepare_take','prepare_accept'].includes(item.operation));
  }
  assert.deepEqual(row.recovered[1].order_negotiations,row.recovered[0].order_negotiations);
 }
}
function group(g,r,privateMode) {
 assert.deepEqual(g.source_before,g.source_after);stable(g.source_before);
 assert.equal(g.same_config_supervision,true);assert.equal(g.no_network_or_funds_grants,true);
 assert.equal(g.reference_id,r.creator_party==='maker'?r.take.event_id:'11'.repeat(32));
 assert.deepEqual(g.rows.map(x=>x.phase),Object.keys(phases));
 const source=privateMode?open(g.source_before,r):null;
 if(source && g.operation==='prepare')assert.equal([...source.values()].some(s=>s.local_swap_secret),false);
 for(const row of g.rows) {
  checkpoint(row);supervision(row,r,g);
  assert.deepEqual(row.copied_disk,g.source_before);
  assert.equal(row.before_disk.writer_epoch,g.source_before.writer_epoch+1);
  const handle=row.ready.fixture_secret_ready;
  const target=g.operation==='prepare'?handle.storage_id:handle.trade_id;
  assert.match(handle.storage_id,/^[0-9a-f]{64}$/);
  if(g.operation==='prepare')assert.equal(handle.trade_id,null);else assert.match(handle.trade_id,/^[0-9a-f]{64}$/);
  const before=row.before_disk.trades.find(v=>v.id===target),crashed=row.crashed_disk.trades.find(v=>v.id===target);
  assert.equal(handle.revision,before?.revision??0);
  const committed=['after_state_commit','after_finish'].includes(row.phase);
  if(committed)assert.equal(crashed.revision,(before?.revision??0)+1);else assert.deepEqual(crashed,before);
  assert.deepEqual(row.crashed_disk.outbox,row.before_disk.outbox);
  assert.deepEqual(row.crashed_disk.trades.filter(x=>x.id!==target),row.before_disk.trades.filter(x=>x.id!==target));
  if(g.operation==='prepare') {assert.deepEqual(row.before_disk.trades,g.source_before.trades);assert.deepEqual(row.before_disk.outbox,g.source_before.outbox);}
  if(!privateMode)continue;
  const b=open(row.before_disk,r),c=open(row.crashed_disk,r),f=open(row.final_disk,r);
  if(g.operation==='bind') {
   assert.equal(b.get(target).initiator_secret,undefined);
   assert.equal(b.get(handle.storage_id).local_swap_secret.secret_hash,b.get(target).signed_agreement_transcript.accept.payload.settlement.secret_hash);
   if(committed)assert.deepEqual(c.get(target),{...b.get(target),initiator_secret:b.get(handle.storage_id).local_swap_secret});
  } else if(committed)assert.equal(c.get(target).local_swap_secret.reference_id,g.reference_id);
  if(row.phase==='after_prepare')continue;
  const vault=f.get(handle.storage_id).local_swap_secret;record(vault,r);
  if(g.operation==='prepare') {
   if(committed) {
    assert.deepEqual(vault,c.get(target).local_swap_secret);
    assert.deepEqual(row.final_disk.trades.find(v=>v.id===target),crashed);
   }
   const scheduler=[...b].filter(([,s])=>s.kind==='order_scheduler_v1'||s.kind==='order_inbox_v1');
   for(const [id,state] of scheduler) {assert.deepEqual(f.get(id),state);assert.deepEqual(row.final_disk.trades.find(v=>v.id===id),row.before_disk.trades.find(v=>v.id===id));}
   if(r.creator_party==='taker') {
    const local=[...f.values()].find(s=>s.kind==='local_take_v1');assert(local);assert.equal(local.take.payload.secret_hash,vault.secret_hash);
    assert.equal([...f.values()].filter(s=>s.signed_agreement_transcript).length,0);
   } else {
    const drafts=[...f.values()].filter(s=>s.signed_agreement_transcript);assert.equal(drafts.length,1);
    assert.deepEqual(drafts[0].initiator_secret,vault);
    assert.deepEqual(drafts[0].signed_agreement_transcript.take,r.take);
   }
  } else {
   assert.deepEqual(f.get(target),{...b.get(target),initiator_secret:b.get(handle.storage_id).local_swap_secret});
   assert.deepEqual(vault,b.get(handle.storage_id).local_swap_secret);
   assert.deepEqual(row.final_disk.outbox,row.before_disk.outbox);
   assert.deepEqual(row.final_disk.trades.filter(v=>v.id!==target),row.before_disk.trades.filter(v=>v.id!==target));
   assert.equal(row.final_disk.trades.find(v=>v.id===target).revision,before.revision+1);
   if(committed)assert.deepEqual(row.final_disk.trades,row.crashed_disk.trades);
  }
  assert.equal([...f.values()].filter(s=>s.local_swap_secret).length,1);
 }
}
function verify(r,privateMode) {
 assert.equal(r.scope,'native-agent-secret-checkpoint-v1');assert(['maker','taker'].includes(r.creator_party));
 assert.equal(r.key_byte,r.creator_party==='maker'?41:42);assert.equal(r.order.payload.initiator_party,r.creator_party);
 visit(r);assert.deepEqual(r.groups.map(g=>g.operation),['prepare','bind']);
 agreement({version:'1',future_tolerance_seconds:'0',verified_at_utc:r.accept.created_at,order:r.order,take:r.take,accept:r.accept},r);
 assert.deepEqual(r.baseline_before,r.baseline_after);assert.deepEqual(r.relay_before,r.relay_after);
 assert.deepEqual(r.chain_before,r.chain_after);for(const tip of Object.values(r.chain_before)){assert.equal(tip.height,101);assert.deepEqual(tip.mempool,[]);}
 assert.equal(r.native_secret.handle.secret_hash,r.accept.payload.settlement.secret_hash);
 assert.notEqual(r.native_secret.handle.secret_hash,r.fixture_secret_hash);
 if(privateMode)for(let i=0;i<2;i++)open(r.baseline_before[i],r,41+i);
 if(r.creator_party==='taker') {
  assert.equal(r.source_setup.operation,'poll_accept');stable(r.source_setup.before);stable(r.source_setup.after);
  assert.deepEqual(r.source_setup.after,r.groups[1].source_before);
  if(privateMode) {
   const before=open(r.source_setup.before,r),after=open(r.source_setup.after,r);
   const v=[...before.values()].find(s=>s.local_swap_secret).local_swap_secret;
   assert.deepEqual([...after.values()].find(s=>s.local_swap_secret).local_swap_secret,v);
   assert.equal(after.get(r.accept.payload.trade_id).initiator_secret,undefined);
   assert.deepEqual(after.get(r.accept.payload.trade_id).signed_agreement_transcript.accept,r.accept);
  }
 } else assert.equal(r.source_setup,null);
 for(const g of r.groups)group(g,r,privateMode);
}
function rewrite(snapshot,keyByte,id,mutate) {
 const row=snapshot.sealed_rows[1].find(v=>v[0]===id);assert(row);
 const key=Buffer.alloc(32,keyByte),aad=Buffer.from(JSON.stringify(['state',id,row[1]])),prior=Buffer.from(row[2],'hex');
 const state=JSON.parse(decryptXChaCha(key,aad,prior));mutate(state);
 const cipher=createCipheriv('chacha20-poly1305',hchacha20(key,prior.subarray(0,16)),Buffer.concat([Buffer.alloc(4),prior.subarray(16,24)]),{authTagLength:16});
 cipher.setAAD(aad);row[2]=Buffer.concat([prior.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 snapshot.trades.find(v=>v.id===id).sealed_digest=hash(Buffer.from(row[2]));
 snapshot.actual_digest=hash(Buffer.from(JSON.stringify(snapshot.sealed_rows)));if(snapshot.pending===null)snapshot.current_digest=snapshot.actual_digest;
}
function publicVerify(result) {
 assert.deepEqual(project(result),result);
 const {report:r,verification:v}=result;
 assert.equal(v.public_body_sha256,hash(Buffer.from(JSON.stringify(r))));assert.equal(v.scope,r.scope);
 assert.equal(v.checkpoint_exits,8);assert.equal(v.ambiguous_reopens_rejected,2);assert.equal(v.ordinary_recoveries,6);
 assert.equal(v.children_reaped,16);assert.equal(v.private_rows_removed,true);assert.equal(v.public_preimage_absent,true);
 assert.equal(v.private_negative_cases_rejected.length,12);assert.equal(new Set(v.private_negative_cases_rejected).size,12);
 verify(r,false);
}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),r=JSON.parse(raw);verify(r,true);
  const negatives=[
   ['checkpoint',x=>{x.groups[0].rows[2].crashed_disk.pending[1]='00'.repeat(32);}],
   ['epoch',x=>{x.groups[1].rows[2].final_disk.writer_epoch++;}],
   ['source',x=>{x.groups[0].source_after.actual_digest='00'.repeat(32);}],
   ['supervisor-exit',x=>{x.groups[0].rows[0].supervisor_events[1].exit_code=0;}],
   ['grant',x=>{x.groups[1].rows[2].grant.publish_negotiation=true;}],
   ['signature',x=>{x.take.signature='00'.repeat(64);}],
   ['wrong-key',x=>{x.key_byte=43;}],
   ['refusal',x=>{x.groups[1].rows[1].final_disk.writer_epoch++;}],
   ['authenticated-secret-hash',x=>{const row=x.groups[1].rows[2];rewrite(row.final_disk,x.key_byte,row.ready.fixture_secret_ready.storage_id,s=>{s.local_swap_secret.secret_hash='00'.repeat(32);});}],
   ['authenticated-secret-reference',x=>{const row=x.groups[1].rows[2];rewrite(row.final_disk,x.key_byte,row.ready.fixture_secret_ready.storage_id,s=>{s.local_swap_secret.reference_id='00'.repeat(32);});}],
   ['authenticated-bound-secret',x=>{const row=x.groups[1].rows[2];rewrite(row.final_disk,x.key_byte,row.ready.fixture_secret_ready.trade_id,s=>{s.initiator_secret.secret_hex='00'.repeat(32);});}],
   ['authenticated-funds-permission',x=>{const row=x.groups[1].rows[2];rewrite(row.final_disk,x.key_byte,row.ready.fixture_secret_ready.trade_id,s=>{s.funding_released=true;});}],
  ];
  const rejected=[];
  for(const [name,mutate] of negatives) {const changed=structuredClone(r);mutate(changed);let refused=false;try{verify(changed,true);}catch{refused=true;}assert(refused);rejected.push(name);}
  events.clear();secrets.clear();snapshots=0;verify(r,true);
  const report=project(r),encoded=JSON.stringify(report);for(const s of secrets)assert(!encoded.includes(s));
  console.log(JSON.stringify({report,verification:{scope:r.scope,private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),checkpoint_exits:8,ambiguous_reopens_rejected:2,ordinary_recoveries:6,children_reaped:16,snapshots_decrypted:snapshots,unique_signed_events:events.size,random_preimages_checked:secrets.size,private_negative_cases_rejected:rejected,private_rows_removed:true,public_preimage_absent:true}}));
 } else if(process.argv[2]==='--public-report') {
  const result=JSON.parse(readFileSync(process.argv[3]));publicVerify(result);
  const negatives=[['phase',x=>{x.report.groups[0].rows[0].phase='unknown';}],['exit',x=>{x.report.groups[0].rows[2].supervisor_events[1].exit_code=0;}],['grant',x=>{x.report.groups[1].rows[2].grant.send_ready=true;}],['epoch',x=>{x.report.groups[1].rows[2].final_disk.writer_epoch++;}],['source',x=>{x.report.groups[0].source_after.actual_digest='00'.repeat(32);}],['signature',x=>{x.report.take.signature='00'.repeat(64);}]];
  for(const [,mutate] of negatives){const changed=structuredClone(result);mutate(changed);changed.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(changed.report)));let rejected=false;try{publicVerify(changed);}catch{rejected=true;}assert(rejected);}
  console.log(JSON.stringify({scope:result.report.scope,public_negative_cases_rejected:negatives.map(([n])=>n),private_proof:'requires local fixture rerun'}));
 } else throw Error('mode required');
} catch(error) {
 console.error('native secret verification rejected');
 const frame=error.stack?.split('\n').find(line=>line.trim().startsWith('at '));if(frame)console.error(frame.trim());
 process.exitCode=1;
}

// Independent, local-only decryption. Sealed rows with public fixture keys must never be published.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createCipheriv,createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';

const sha=b=>createHash('sha256').update(b).digest();
const hash=b=>sha(b).toString('hex');
const tagged=(tag,b)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,b]));};
const digest=(tag,v)=>tagged(tag,Buffer.from(canonicalize(v)));
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const signatures=new Set(),secrets=new Set();
let snapshots=0;
function signed(event) {
 const {event_id,signature,...body}=event;
 assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
 signatures.add(event_id);
}
function visit(value) {
 if(value===null||typeof value!=='object')return;
 if(value.event_id!==undefined&&value.signature!==undefined)signed(value);
 for(const child of Object.values(value))visit(child);
}
function project(value) {
 if(Array.isArray(value))return value.map(project);
 if(value!==null&&typeof value==='object') {
  assert.equal(Object.hasOwn(value,'secret_hex'),false);
  return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='sealed_rows').map(([key,child])=>[key,project(child)]));
 }
 return value;
}
function vault(record,order,g) {
 assert.deepEqual(Object.keys(record).sort(),['version','storage_id','order_id','network_context','creator_party','creator_pubkey','reference_id','secret_hash','secret_hex'].sort());
 assert.equal(record.version,'1');assert.equal(record.creator_party,g.creator_party);
 assert.equal(record.order_id,order.event_id);assert.equal(record.network_context,order.network_context);
 const key=Buffer.alloc(32);key[31]=g.key_byte-40;
 assert.equal(record.creator_pubkey,Buffer.from(schnorr.getPublicKey(key)).toString('hex'));
 assert.match(record.secret_hex,/^[0-9a-f]{64}$/);assert.match(record.reference_id,/^[0-9a-f]{64}$/);
 assert.equal(record.secret_hash,hash(Buffer.from(record.secret_hex,'hex')));
 const {order_id,network_context,creator_party,creator_pubkey,reference_id}=record;
 assert.equal(record.storage_id,digest('Purity/LocalSwapSecret/v1',{order_id,network_context,creator_party,creator_pubkey,reference_id}));
 secrets.add(record.secret_hex);
}
function open(snapshot,g) {
 snapshots++;
 const [epoch,rows,outbox]=snapshot.sealed_rows;
 assert.equal(hash(Buffer.from(JSON.stringify(snapshot.sealed_rows))),snapshot.actual_digest);
 assert.equal(snapshot.writer_epoch,epoch);assert(Number.isSafeInteger(epoch)&&epoch>0);
 assert.deepEqual(snapshot.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(snapshot.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const decode=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(rows.map(([id,revision,sealed])=>[id,decode(['state',id,revision],sealed)]));
 for(const [id,state] of states) {
  visit(state);
  for(const name of ['funding_released','secret_exposure_possible','funding_cancel_requested','recovery_only'])assert.notEqual(state[name],true);
  for(const name of ['frozen_funding','secret_exposure_record','watch_plan','ready_event','peer_ready_event','local_abort_event','peer_abort_event'])assert.equal(state[name],undefined);
  if(state.kind==='local_swap_secret_v1') {
   assert.deepEqual(Object.keys(state).sort(),['kind','order','local_swap_secret'].sort());
   assert.deepEqual(state.order,g.initial.order);vault(state.local_swap_secret,state.order,g);
   assert.equal(state.local_swap_secret.storage_id,id);
  }
  if(state.initiator_secret) {
   assert.equal(id,g.initial.trade_id);vault(state.initiator_secret,g.initial.order,g);
   assert.equal(state.initiator_secret.secret_hash,g.initial.accept.payload.settlement.secret_hash);
  }
 }
 for(const [trade,id,sealed,sent] of outbox) {
  const action=decode(['action',trade,id],sealed);
  assert(['TAKE','ACCEPT'].includes(action.type));assert.equal(sent,0);
  assert.equal(action.event.message_type,action.type);assert.equal(action.event.event_id,id);signed(action.event);
 }
 return states;
}
function rewriteState(snapshot,g,id,mutate) {
 const row=snapshot.sealed_rows[1].find(([storage])=>storage===id);
 const aad=Buffer.from(JSON.stringify(['state',id,row[1]])),key=Buffer.alloc(32,g.key_byte);
 const prior=Buffer.from(row[2],'hex'),state=JSON.parse(decryptXChaCha(key,aad,prior));mutate(state);
 const nonce=Buffer.concat([Buffer.alloc(4),prior.subarray(16,24)]);
 const cipher=createCipheriv('chacha20-poly1305',hchacha20(key,prior.subarray(0,16)),nonce,{authTagLength:16});
 cipher.setAAD(aad);
 row[2]=Buffer.concat([prior.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 snapshot.trades.find(r=>r.id===id).sealed_digest=hash(Buffer.from(row[2]));
 snapshot.actual_digest=hash(Buffer.from(JSON.stringify(snapshot.sealed_rows)));
 if(snapshot.pending===null)snapshot.current_digest=snapshot.actual_digest;
}
function sameOthers(before,after,target) {
 assert.deepEqual(after.sealed_rows[2],before.sealed_rows[2]);
 assert.deepEqual(after.sealed_rows[1].filter(([id])=>id!==target),before.sealed_rows[1].filter(([id])=>id!==target));
}
function settledCheckpoint(s) {assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);}
function group(g) {
 assert(['maker','taker'].includes(g.creator_party));assert(['prepare','bind'].includes(g.operation));
 assert.equal(g.key_byte,g.creator_party==='maker'?41:42);
 const initial=g.initial,order=initial.order;
 signed(order);assert.equal(order.payload.initiator_party,g.creator_party);
 const creator=g.creator_party==='maker'?order.author_pubkey:Buffer.from(schnorr.getPublicKey(Buffer.concat([Buffer.alloc(31),Buffer.from([2])]))).toString('hex');
 assert.equal(initial.storage_id,digest('Purity/LocalSwapSecret/v1',{order_id:order.event_id,network_context:order.network_context,
  creator_party:g.creator_party,creator_pubkey:creator,reference_id:initial.reference_id}));
 assert.deepEqual(g.source_before,g.source_after);settledCheckpoint(g.source_before);
 const source=open(g.source_before,g);
 const unrelated=[...source.values()].filter(s=>s.kind==='local_swap_secret_v1'&&s.local_swap_secret.storage_id!==initial.storage_id);
 assert.equal(unrelated.length,1);assert.equal(unrelated[0].local_swap_secret.reference_id,'22'.repeat(32));
 assert.deepEqual(source.get('unrelated-state'),{kind:'fixture_sentinel'});
 if(g.operation==='prepare') {
  assert.equal(initial.handle,null);assert.equal(initial.trade_id,null);assert.equal(initial.accept,null);
  assert.equal(source.has(initial.storage_id),false);
 } else {
  signed(initial.take);signed(initial.accept);
  assert.equal(initial.take.payload.order_id,order.event_id);assert.equal(initial.accept.payload.take_id,initial.take.event_id);
  assert.equal(initial.accept.payload.order_id,order.event_id);assert.equal(initial.accept.payload.trade_id,initial.trade_id);
  assert.equal(initial.accept.payload.agreement_id,digest('Purity/Settlement/v1',initial.accept.payload.settlement));
  assert.equal(initial.trade_id,tagged('Purity/Trade/v1',Buffer.concat([Buffer.from(order.event_id,'hex'),Buffer.from(initial.take.event_id,'hex'),Buffer.from(initial.accept.nonce,'hex')])));
  assert.equal(initial.reference_id,g.creator_party==='maker'?initial.take.event_id:'11'.repeat(32));
  const record=source.get(initial.storage_id).local_swap_secret;
  assert.deepEqual(initial.handle,{storage_id:initial.storage_id,secret_hash:record.secret_hash});
  assert.equal(record.secret_hash,initial.accept.payload.settlement.secret_hash);
  assert.notEqual(record.secret_hash,unrelated[0].local_swap_secret.secret_hash);
  if(g.creator_party==='taker')assert.equal(initial.take.payload.secret_hash,record.secret_hash);
  const draft=source.get(initial.trade_id);
  assert.equal(draft.initiator_secret,undefined);
  assert.deepEqual(draft.signed_agreement_transcript,{version:'1',verified_at_utc:initial.accept.created_at,
   future_tolerance_seconds:'0',order,take:initial.take,accept:initial.accept});
  const origin=g.creator_party==='maker'?source.get(order.event_id):source.get(digest('Purity/LocalTake/v1',{order_id:order.event_id,intent_id:initial.reference_id}));
  assert.deepEqual(g.creator_party==='maker'?origin.accepted[initial.take.event_id]:origin.accept,initial.accept);
 }
 assert.deepEqual(g.rows.map(r=>r.phase),Object.keys(phases));
 const target=g.operation==='prepare'?initial.storage_id:initial.trade_id;
 function inspect(view,states) {
  assert.equal(view.storage_id,initial.storage_id);assert.equal(view.trade_id,initial.trade_id);assert.equal(view.reference_id,initial.reference_id);
  assert.deepEqual(view.order,order);assert.equal(view.take,null);assert.equal(view.accept,null);
  const record=states.get(initial.storage_id)?.local_swap_secret;
  assert.deepEqual(view.handle,record?{storage_id:initial.storage_id,secret_hash:record.secret_hash}:null);
  assert.equal(view.bound_hash,states.get(initial.trade_id)?.initiator_secret?.secret_hash??null);
 }
 function change(before,after,previous,current,committed) {
  sameOthers(before,after,target);
  const old=before.sealed_rows[1].find(([id])=>id===target),next=after.sealed_rows[1].find(([id])=>id===target);
  if(!committed) {assert.deepEqual(after.sealed_rows.slice(1),before.sealed_rows.slice(1));return;}
  assert.equal(next[1],(old?.[1]??0)+1);if(old)assert.notEqual(next[2],old[2]);
  if(g.operation==='prepare') {
   assert.equal(previous.has(target),false);
   assert.deepEqual(Object.keys(current.get(target)).sort(),['kind','order','local_swap_secret'].sort());
   assert.equal(current.get(target).local_swap_secret.reference_id,initial.reference_id);
   assert.notEqual(current.get(target).local_swap_secret.secret_hash,unrelated[0].local_swap_secret.secret_hash);
  } else assert.deepEqual(current.get(target),{...previous.get(target),initiator_secret:source.get(initial.storage_id).local_swap_secret});
 }
 for(const row of g.rows) {
  const before=open(row.before_disk,g),crashed=open(row.crashed_disk,g),final=open(row.final_disk,g);
  settledCheckpoint(row.before_disk);inspect(row.before,before);
  assert.equal(row.before_disk.writer_epoch,g.source_before.writer_epoch+1);
  assert.deepEqual(row.before_disk.sealed_rows.slice(1),g.source_before.sealed_rows.slice(1));
  assert.equal(row.exit_code,phases[row.phase]);assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});
  assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);
  const committed=['after_state_commit','after_finish'].includes(row.phase);
  change(row.before_disk,row.crashed_disk,before,crashed,committed);
  if(['before_prepare','after_finish'].includes(row.phase))settledCheckpoint(row.crashed_disk);
  else {
   const [previous,next]=row.crashed_disk.pending;assert.notEqual(previous,next);
   assert.equal(row.crashed_disk.current_digest,previous);assert.equal(row.crashed_disk.actual_digest,committed?next:previous);
  }
  if(row.phase==='after_prepare') {
   assert.deepEqual(row.refusal,{exit_code:1,disk_unchanged:true});
   for(const name of ['recovered','recovered_disk','retry','retry_disk','repeat'])assert.equal(row[name],null);
   assert.deepEqual(row.final_disk,row.crashed_disk);continue;
  }
  assert.equal(row.refusal,null);
  const recovered=open(row.recovered_disk,g),retry=open(row.retry_disk,g);
  assert.equal(row.recovered_disk.writer_epoch,row.crashed_disk.writer_epoch+1);
  assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
  settledCheckpoint(row.recovered_disk);inspect(row.recovered,recovered);
  assert.equal(row.retry_disk.writer_epoch,row.recovered_disk.writer_epoch+1);
  change(row.recovered_disk,row.retry_disk,recovered,retry,!committed);settledCheckpoint(row.retry_disk);inspect(row.retry,retry);
  assert.equal(row.final_disk.writer_epoch,row.retry_disk.writer_epoch+1);
  assert.deepEqual(row.final_disk.sealed_rows.slice(1),row.retry_disk.sealed_rows.slice(1));
  settledCheckpoint(row.final_disk);inspect(row.repeat,final);assert.deepEqual(row.repeat,row.retry);
  if(committed)assert.deepEqual(row.retry.handle,row.recovered.handle);
 }
}
function verify(report) {
 assert.equal(report.scope,'local-secret-library-checkpoint-v1');assert.equal(report.groups.length,4);
 assert.deepEqual(report.groups.map(g=>[g.creator_party,g.operation]),[['maker','prepare'],['maker','bind'],['taker','prepare'],['taker','bind']]);
 for(const g of report.groups)group(g);
}
function verifyPublic(result) {
 assert.deepEqual(project(result),result);
 const report=result.report,receipt=result.verification;
 assert.equal(report.scope,'local-secret-library-checkpoint-v1');assert.equal(receipt.scope,report.scope);
 assert.equal(hash(Buffer.from(JSON.stringify(report))),receipt.public_body_sha256);
 assert.equal(receipt.groups,4);assert.equal(receipt.checkpoint_exits,16);assert.equal(receipt.snapshots_decrypted,76);
 assert.equal(receipt.ambiguous_reopens_rejected,4);assert.equal(receipt.negative_cases_rejected.length,18);
 assert.equal(new Set(receipt.negative_cases_rejected).size,18);
 assert.equal(receipt.private_rows_removed,true);assert.equal(receipt.public_preimage_absent,true);
 assert.deepEqual(report.groups.map(g=>[g.creator_party,g.operation]),[['maker','prepare'],['maker','bind'],['taker','prepare'],['taker','bind']]);
 visit(report);
 for(const g of report.groups) {
  assert.equal(g.key_byte,g.creator_party==='maker'?41:42);assert.equal(g.initial.order.payload.initiator_party,g.creator_party);
  assert.deepEqual(g.source_before,g.source_after);settledCheckpoint(g.source_before);
  assert.deepEqual(g.rows.map(r=>r.phase),Object.keys(phases));
  const target=g.operation==='prepare'?g.initial.storage_id:g.initial.trade_id;
  const inspect=(view)=> {
   assert.equal(view.storage_id,g.initial.storage_id);assert.equal(view.reference_id,g.initial.reference_id);
   assert.equal(view.trade_id,g.initial.trade_id);assert.deepEqual(view.order,g.initial.order);
   if(g.operation==='bind')assert.deepEqual(view.handle,g.initial.handle);
  };
  const others=s=>({trades:s.trades.filter(row=>row.id!==target),outbox:s.outbox});
  for(const row of g.rows) {
   assert.equal(row.exit_code,phases[row.phase]);assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});
   assert.deepEqual(others(row.before_disk),others(row.crashed_disk));
   assert.deepEqual(others(row.before_disk),others(row.final_disk));
   assert.equal(row.before_disk.writer_epoch,g.source_before.writer_epoch+1);settledCheckpoint(row.before_disk);inspect(row.before);
   assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);
   const committed=['after_state_commit','after_finish'].includes(row.phase);
   const before=row.before_disk.trades.find(r=>r.id===target),crashed=row.crashed_disk.trades.find(r=>r.id===target);
   if(committed)assert.equal(crashed.revision,(before?.revision??0)+1);else assert.deepEqual(crashed,before);
   if(['before_prepare','after_finish'].includes(row.phase))settledCheckpoint(row.crashed_disk);
   else {
    const [previous,next]=row.crashed_disk.pending;assert.notEqual(previous,next);
    assert.equal(row.crashed_disk.current_digest,previous);assert.equal(row.crashed_disk.actual_digest,committed?next:previous);
   }
   if(row.phase==='after_prepare') {
    assert.deepEqual(row.refusal,{exit_code:1,disk_unchanged:true});assert.deepEqual(row.final_disk,row.crashed_disk);
    for(const name of ['recovered','recovered_disk','retry','retry_disk','repeat'])assert.equal(row[name],null);
   } else {
    assert.equal(row.refusal,null);
    assert.equal(row.recovered_disk.writer_epoch,row.crashed_disk.writer_epoch+1);
    assert.deepEqual(row.recovered_disk.trades,row.crashed_disk.trades);assert.deepEqual(row.recovered_disk.outbox,row.crashed_disk.outbox);
    settledCheckpoint(row.recovered_disk);inspect(row.recovered);
    assert.equal(row.retry_disk.writer_epoch,row.recovered_disk.writer_epoch+1);settledCheckpoint(row.retry_disk);inspect(row.retry);
    assert.deepEqual(others(row.retry_disk),others(row.before_disk));
    assert.equal(row.retry_disk.trades.find(r=>r.id===target).revision,(before?.revision??0)+1);
    if(committed)assert.deepEqual(row.retry_disk.trades,row.recovered_disk.trades);
    assert.equal(row.final_disk.writer_epoch,row.retry_disk.writer_epoch+1);settledCheckpoint(row.final_disk);
    assert.deepEqual(row.final_disk.trades,row.retry_disk.trades);assert.deepEqual(row.final_disk.outbox,row.retry_disk.outbox);
    inspect(row.repeat);assert.deepEqual(row.repeat,row.retry);
    if(committed)assert.deepEqual(row.recovered.handle,row.retry.handle);
    if(g.operation==='bind')assert.equal(row.retry.bound_hash,g.initial.accept.payload.settlement.secret_hash);
   }
  }
  if(g.operation==='bind') {
   assert.equal(g.initial.accept.payload.agreement_id,digest('Purity/Settlement/v1',g.initial.accept.payload.settlement));
   assert.equal(g.initial.handle.secret_hash,g.initial.accept.payload.settlement.secret_hash);
  }
 }
 assert.equal(signatures.size,receipt.unique_signed_events);
}
try {
 const mode=process.argv[2];
 if(mode==='--local-input') {
  const raw=readFileSync(0),report=JSON.parse(raw);verify(report);
  const negative=[];
  const mutations=[
   ['sealed-aad-revision',r=>{r.groups[0].rows[0].retry_disk.sealed_rows[1][0][1]++;}],
   ['writer-epoch',r=>{r.groups[0].rows[0].final_disk.writer_epoch++;}],
   ['wrong-key',r=>{r.groups[0].key_byte=42;}],
   ['source-mutated',r=>{r.groups[0].source_after.actual_digest='00'.repeat(32);}],
   ['checkpoint-next',r=>{r.groups[0].rows[2].crashed_disk.pending[1]='00'.repeat(32);}],
   ['refusal-mutated',r=>{r.groups[0].rows[1].refusal.disk_unchanged=false;}],
   ['bound-hash',r=>{r.groups[1].rows[2].retry.bound_hash='00'.repeat(32);}],
   ['new-secret-on-retry',r=>{r.groups[0].rows[2].repeat.handle.secret_hash='00'.repeat(32);}],
   ['wrong-reference',r=>{r.groups[3].initial.reference_id='22'.repeat(32);}],
   ['signature',r=>{r.groups[1].initial.accept.signature='00'.repeat(64);}],
   ['lost-row',r=>{r.groups[1].rows[2].final_disk.sealed_rows[1].pop();}],
   ['outbox-permission',r=>{r.groups[1].rows[0].final_disk.sealed_rows[2][0][3]=1;}],
   ['authenticated-secret-hash',r=>{const g=r.groups[1];rewriteState(g.source_before,g,g.initial.storage_id,s=>{s.local_swap_secret.secret_hash='00'.repeat(32);});g.source_after=structuredClone(g.source_before);}],
   ['authenticated-vault-extra-field',r=>{const g=r.groups[1];rewriteState(g.source_before,g,g.initial.storage_id,s=>{s.local_swap_secret.extra='forged';});g.source_after=structuredClone(g.source_before);}],
   ['authenticated-bound-preimage',r=>{const g=r.groups[1];rewriteState(g.rows[2].final_disk,g,g.initial.trade_id,s=>{s.initiator_secret.secret_hex='00'.repeat(32);s.initiator_secret.secret_hash=hash(Buffer.alloc(32));});}],
   ['authenticated-funding-permission',r=>{const g=r.groups[1];rewriteState(g.rows[2].final_disk,g,g.initial.trade_id,s=>{s.funding_released=true;});}],
   ['authenticated-bound-reference',r=>{const g=r.groups[3];rewriteState(g.rows[2].final_disk,g,g.initial.trade_id,s=>{s.initiator_secret.reference_id='22'.repeat(32);});}],
   ['authenticated-inventory-change',r=>{const g=r.groups[1];rewriteState(g.rows[2].final_disk,g,g.initial.order.event_id,s=>{s.inventory.reserved++;});}],
  ];
  for(const [name,mutate] of mutations) {
   const altered=structuredClone(report);mutate(altered);
   let rejected=false;try{verify(altered);}catch{rejected=true;}
   assert(rejected);negative.push(name);
  }
  signatures.clear();secrets.clear();snapshots=0;verify(report);assert.equal(snapshots,76);
  const published=project(report),encoded=JSON.stringify(published);
  for(const secret of secrets)assert.equal(encoded.includes(secret),false);
  console.log(JSON.stringify({report:published,verification:{scope:report.scope,
   private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),
   groups:4,checkpoint_exits:16,ambiguous_reopens_rejected:4,
   snapshots_decrypted:snapshots,unique_signed_events:signatures.size,negative_cases_rejected:negative,
   private_rows_removed:true,public_preimage_absent:true}}));
 } else if(mode==='--public-report') {
  const result=JSON.parse(readFileSync(process.argv[3]));
  verifyPublic(result);
  const negative=[
   ['signature',r=>{r.report.groups[1].initial.accept.signature='00'.repeat(64);}],
   ['phase',r=>{r.report.groups[0].rows[0].phase='unrecognized';}],
   ['writer',r=>{r.report.groups[0].rows[2].final_disk.writer_epoch++;}],
   ['checkpoint',r=>{r.report.groups[0].rows[2].crashed_disk.pending[1]='00'.repeat(32);}],
   ['outbox',r=>{r.report.groups[1].rows[2].final_disk.outbox[0].sent=1;}],
  ];
  for(const [,mutate] of negative) {
   const altered=structuredClone(result);mutate(altered);
   altered.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(altered.report)));
   let rejected=false;try{verifyPublic(altered);}catch{rejected=true;}assert(rejected);
  }
  signatures.clear();verifyPublic(result);
  console.log(JSON.stringify({scope:result.report.scope,public_body_sha256:result.verification.public_body_sha256,
   unique_signed_events:signatures.size,public_negative_cases_rejected:negative.map(([name])=>name),private_proof:'requires local fixture rerun'}));
 } else throw Error('mode required');
} catch(error) {
 console.error('local secret verification rejected');
 const frame=error.stack?.split('\n').find(line=>line.trim().startsWith('at '));
 if(frame)console.error(frame.trim());
 process.exitCode=1;
}

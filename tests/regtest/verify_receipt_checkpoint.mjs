import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
const sha=v=>createHash('sha256').update(v).digest('hex');
const digest=(tag,v)=>{const h=Buffer.from(sha(tag),'hex');return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))]));};
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const operations=['proposal','signature','queue','ack'];
function validateDisk(d) {
 const [epoch,trades,actions]=d.sealed_rows;
 assert.equal(d.writer_epoch,epoch);assert(Number.isSafeInteger(epoch)&&epoch>0);
 assert.equal(d.actual_digest,sha(JSON.stringify(d.sealed_rows)));
 assert.deepEqual(d.trades,trades.map(([id,revision,s])=>({id,revision,sealed_digest:sha(s)})));
 assert.deepEqual(d.outbox,actions.map(([trade,id,s,sent])=>({trade,id,sent,sealed_digest:sha(s)})));
 assert.equal(new Set(trades.map(r=>r[0])).size,trades.length);
 assert.equal(new Set(actions.map(r=>r[0]+':'+r[1])).size,actions.length);
 for(const [,revision] of trades)assert(Number.isSafeInteger(revision)&&revision>0);
 for(const [,,,sent] of actions)assert(sent===0||sent===1);
}
export function validateReceiptCheckpointEdge(row,trade) {
 const {operation:op,phase,before_disk:b,crashed_disk:c}=row;
 assert(operations.includes(op)&&Object.hasOwn(phases,phase));
 assert.equal(row.exit_code,phases[phase]);
 assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase,ordinal:1}});
 validateDisk(b);validateDisk(c);
 assert.equal(b.pending,null);assert.equal(b.current_digest,b.actual_digest);
 assert.equal(c.writer_epoch,b.writer_epoch+1);
 const claim=structuredClone(b.sealed_rows);claim[0]++;
 const previous=sha(JSON.stringify(claim)),committed=['after_state_commit','after_finish'].includes(phase);
 assert.deepEqual(c.trades.map(r=>r.id),b.trades.map(r=>r.id));
 assert.deepEqual(c.sealed_rows[1].filter(r=>r[0]!==trade),b.sealed_rows[1].filter(r=>r[0]!==trade));
 const before=b.trades.find(r=>r.id===trade),after=c.trades.find(r=>r.id===trade);assert(before&&after);
 assert.equal(after.revision,before.revision+Number(committed&&op!=='ack'));
 if(committed&&op!=='ack')assert.notEqual(after.sealed_digest,before.sealed_digest);
 else assert.deepEqual(c.sealed_rows[1],b.sealed_rows[1]);
 if(!committed||op==='signature')assert.deepEqual(c.sealed_rows[2],b.sealed_rows[2]);
 else if(op==='ack') {
  const altered=c.sealed_rows[2].filter((r,i)=>JSON.stringify(r)!==JSON.stringify(b.sealed_rows[2][i]));
  assert.equal(altered.length,1);const next=altered[0],old=b.sealed_rows[2].find(r=>r[0]===next[0]&&r[1]===next[1]);
  assert.equal(next[0],trade);assert.deepEqual(next.slice(0,3),old.slice(0,3));assert.equal(old[3],0);assert.equal(next[3],1);
  assert.equal(c.sealed_rows[2].length,b.sealed_rows[2].length);
 } else {
  const added=c.sealed_rows[2].filter(r=>!b.sealed_rows[2].some(v=>v[0]===r[0]&&v[1]===r[1]));
  assert.equal(added.length,1);assert.equal(added[0][0],trade);assert.equal(added[0][3],0);
  assert.deepEqual(c.sealed_rows[2].filter(r=>r!==added[0]),b.sealed_rows[2]);
 }
 if(['before_prepare','after_finish'].includes(phase)){
  assert.equal(c.pending,null);assert.equal(c.current_digest,c.actual_digest);
 } else {
  assert.equal(c.pending.length,2);assert.equal(c.current_digest,previous);assert.equal(c.pending[0],previous);
  assert.match(c.pending[1],/^[0-9a-f]{64}$/);assert.notEqual(c.pending[1],previous);
  assert.equal(c.actual_digest,c.pending[Number(committed)]);
 }
 if(!committed)assert.equal(c.actual_digest,previous);else assert.notEqual(c.actual_digest,previous);
 return committed;
}
function decode(d,key) {
 validateDisk(d);
 const decrypt=(aad,hex)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,key),Buffer.from(JSON.stringify(aad)),Buffer.from(hex,'hex')));
 return {
  states:new Map(d.sealed_rows[1].map(([id,revision,s])=>[id,{revision,state:decrypt(['state',id,revision],s)}])),
  actions:d.sealed_rows[2].map(([trade,id,s,sent])=>({trade,id,sent,payload:decrypt(['action',trade,id],s)}))
 };
}
function fixed(state,field) {
 const v=structuredClone(state);delete v.watch_cursors;if(field)delete v[field];return v;
}
function statePreserved(a,b,trade,field) {
 assert.deepEqual([...a.states.keys()],[...b.states.keys()]);
 for(const [id,v] of a.states)assert.deepEqual(fixed(v.state,id===trade?field:null),fixed(b.states.get(id).state,id===trade?field:null));
}
export function validateReceiptCheckpointSignature(e,type,proof,author,network,trade,agreement) {
 const {event_id,signature,...body}=e;
 const protocol=type==='RECEIPT_PROPOSE'?'purity-swap':'purity-order';
 assert.equal(body.protocol,protocol);assert.equal(body.protocol_version,'1');assert.equal(body.message_type,type);
 assert.equal(body.author_pubkey,author);assert.equal(body.network_context,network);
 assert.deepEqual(body.payload,type==='RECEIPT_PROPOSE'?{trade_id:trade,agreement_id:agreement,receipt_id:proof.receipt_id,receipt_body:proof.receipt_body}:
  {receipt_id:proof.receipt_id,receipt_body:proof.receipt_body});
 assert.equal(event_id,digest('Purity/'+protocol+'/1/'+type,body));
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(author,'hex')));
 assert.equal(BigInt(e.expires_at)-BigInt(e.created_at),3600n);
}
export function validateReceiptCheckpointNativeRun(r) {
 assert.equal(r.cycle.backend_errors,0);
 assert.equal(r.exit_code,0);assert.equal(r.guarded_writer_refused,false);assert.equal(r.stdout_empty,false);
}
function nativeDefault(r) {
 validateReceiptCheckpointNativeRun(r);const c=r.cycle;
 assert.deepEqual(c.receipt_proposals,[]);assert.deepEqual(c.public_receipts,[]);assert.deepEqual(c.public_receipt_publications,[]);
 assert.deepEqual(Object.keys(r.config).sort(),['identity_key_path','relay_urls','trade_id']);
}
export function verifyReceiptCheckpoints(p) {
 const copies=p.public_receipt_checkpoints??[];if(!copies.length)return {};
 assert.equal(copies.length,4);let exits=0,natives=0,decryptions=0,signatures=0;const seen=new Set();
 for(const copy of copies) {
  const {trade_index:index,party}=copy;
  assert([0,1].includes(index)&&[0,1].includes(party));assert(!seen.has(index+':'+party));seen.add(index+':'+party);
  assert.equal(copy.journal_key_byte,41+(party===0?0:index+1));assert.equal(copy.source_unchanged,true);assert.equal(copy.template_unchanged,true);
  const accept=p.trades[index].accept,trade=accept.payload.trade_id,agreement=accept.payload.agreement_id;
  const author=party===0?p.order.author_pubkey:p.trades[index].take.author_pubkey;
  const proof=p.live_receipts[index*2+party].receipt;
  assert.deepEqual(copy.rows.map(r=>[r.operation,r.phase]),operations.flatMap(op=>Object.keys(phases).map(phase=>[op,phase])));
  const open=d=>{
   decryptions++;const v=decode(d,copy.journal_key_byte);
   for(const t of p.trades)assert.deepEqual(v.states.get(t.accept.payload.trade_id)?.state.signed_agreement_transcript.accept??null,
    v.states.has(t.accept.payload.trade_id)?t.accept:null);
   return v;
  };
  const relayOffsets=[0,0];
  for(const row of copy.rows) {
   assert.deepEqual(row.relay_offsets,{publish:relayOffsets,upstream_ack:relayOffsets});
   exits++;const committed=validateReceiptCheckpointEdge(row,trade),op=row.operation;
   assert.deepEqual(row.runtime_calls_before,row.runtime_calls_after);
   assert(row.window_utc.every(Number.isSafeInteger));assert(row.window_utc[1]>=row.window_utc[0]);
   const b=open(row.before_disk),c=open(row.crashed_disk),bs=b.states.get(trade).state,cs=c.states.get(trade).state;
   const field={proposal:'local_receipt_proposals',signature:'local_public_receipts',queue:'public_receipt_publications'}[op];
   statePreserved(b,c,trade,committed?field:null);
   if(op!=='proposal') {
    assert.equal(bs.peer_receipt_proposals.length,1);
    const peer=bs.peer_receipt_proposals[0].event,peerAuthor=party===0?p.trades[index].take.author_pubkey:p.order.author_pubkey;
    validateReceiptCheckpointSignature(peer,'RECEIPT_PROPOSE',proof,peerAuthor,p.order.network_context,trade,agreement);signatures++;
   }
   assert.deepEqual(row.before.receipt.receipt_body,proof.receipt_body);assert.equal(row.before.receipt.receipt_id,proof.receipt_id);
   if(op==='proposal'||op==='signature') {
    assert.equal(bs[field],undefined);assert.equal((cs[field]??[]).length,Number(committed));
   } else if(op==='queue') {
    assert.equal(bs.public_receipt_publications,undefined);assert.equal((cs[field]??[]).length,Number(committed));
   }
   if(committed&&field) {
    const record=cs[field][0];
    const review=row.before.receipt.review;
    assert.equal(record.first_tip,Buffer.from(review.first.tip).toString('hex'));
    assert.equal(record.second_tip,Buffer.from(review.second.tip).toString('hex'));
    if(op==='queue')assert.equal(record.event_id,row.event.event_id);
    else {
     validateReceiptCheckpointSignature(record.event,op==='proposal'?'RECEIPT_PROPOSE':'TRADE_RECEIPT',proof,author,p.order.network_context,trade,agreement);signatures++;
     assert.equal(record[op==='proposal'?'approved_at_utc':'consented_at_utc'],record.event.created_at);
     assert(Number(record.event.created_at)>=row.window_utc[0]);
    }
   }
   const ca=c.actions.filter(a=>a.trade===trade),ba=b.actions.filter(a=>a.trade===trade);
   if(committed&&(op==='proposal'||op==='queue')){
    const event=op==='proposal'?cs[field][0].event:row.event;
    const added=ca.filter(a=>!ba.some(v=>v.id===a.id));assert.equal(added.length,1);
    assert.deepEqual(added[0],{trade,id:event.event_id,sent:0,payload:{type:op==='proposal'?'RECEIPT_PROPOSE':'TRADE_RECEIPT',event}});
   }
   for(const publication of row.fault_publications)assert.deepEqual(publication.outer,row.event);
   assert.equal(row.fault_publications.length,op==='ack'?2:0);
   assert.equal(row.fault_upstream_acks.length,op==='ack'?2:0);
   if(op==='ack') {
    assert.deepEqual(row.fault_publications.map(r=>r.relay_index),[0,1]);
    assert.deepEqual(row.fault_upstream_acks.map(r=>r.relay_index),[0,1]);
    for(const ack of row.fault_upstream_acks) {
     assert.equal(ack.accepted,true);assert.equal(ack.disposition,'forwarded');assert.equal(ack.event_id,row.event.event_id);
    }
   }
   const reopened=row.default_reopen;natives++;
   assert.deepEqual(reopened.publications,row.fault_publications);assert.deepEqual(reopened.upstream_acks,row.fault_upstream_acks);
   if(row.phase==='after_prepare') {
    assert.equal(reopened.exit_code,1);assert.equal(reopened.guarded_writer_refused,true);assert.equal(reopened.stdout_empty,true);assert.equal(reopened.cycle,null);
    assert.deepEqual(reopened.disk,row.crashed_disk);
    assert.equal(row.explicit_resume,null);assert.equal(row.same_config_retry,null);assert.equal(row.revoked_restart,null);
   } else {
    nativeDefault(reopened);const d=open(reopened.disk);
    assert.equal(reopened.disk.pending,null);assert.equal(reopened.disk.current_digest,reopened.disk.actual_digest);
    assert.equal(reopened.disk.writer_epoch,row.crashed_disk.writer_epoch+1);
    statePreserved(c,d,trade,null);assert.deepEqual(c.actions,d.actions);
    const {explicit_resume:r,same_config_retry:retry,revoked_restart:revoked}=row;
    natives+=3;validateReceiptCheckpointNativeRun(r);validateReceiptCheckpointNativeRun(retry);nativeDefault(revoked);
    const final=open(r.disk),again=open(retry.disk),last=open(revoked.disk),fs=final.states.get(trade).state;
    statePreserved(d,final,trade,field);statePreserved(final,again,trade,null);statePreserved(again,last,trade,null);
    assert.deepEqual(final.actions,again.actions);assert.deepEqual(again.actions,last.actions);
    const kind={proposal:'receipt_proposals',signature:'public_receipts',queue:'public_receipt_publications',ack:'public_receipt_publications'}[op];
    assert.equal(r.cycle[kind].length,1);assert.equal(retry.cycle[kind].length,1);
    const result=r.cycle[kind][0],cached=retry.cycle[kind][0];
    assert.equal(result.trade_id,trade);assert.equal(cached.trade_id,trade);
    if(op==='proposal'||op==='signature') {
     assert.equal(result.status,committed?'already_prepared':'prepared');assert.equal(cached.status,'already_prepared');
     assert.deepEqual(result.event,row.event);assert.deepEqual(cached.event,row.event);assert.deepEqual(fs[field][0].event,row.event);
     if(committed)assert.deepEqual(fs[field],cs[field]);
     else assert(Number(row.event.created_at)>=r.window_utc[0]&&Number(row.event.created_at)<=r.window_utc[1]);
     const config=r.config[op==='proposal'?'receipt_proposal':'public_receipt'];
     assert.deepEqual(config.approve,{receipt_id:proof.receipt_id,lifetime_seconds:committed?600:3600});
     validateReceiptCheckpointSignature(row.event,op==='proposal'?'RECEIPT_PROPOSE':'TRADE_RECEIPT',proof,author,p.order.network_context,trade,agreement);signatures++;
    } else if(op==='queue') {
     assert.equal(result.status,committed?'already_authorized':'queued');assert.equal(cached.status,'already_authorized');
     assert.deepEqual(result.event,row.event);assert.deepEqual(cached.event,row.event);
     assert.deepEqual(r.config.public_receipt_publication.approve,{event_id:row.event.event_id});
     assert.equal(r.config.public_receipt_publication.send,false);
     if(committed)assert.deepEqual(fs[field],cs[field]);
     assert.equal(fs[field].length,1);assert.equal(fs[field][0].event_id,row.event.event_id);
    } else {
     assert.equal(r.config.public_receipt_publication.send,true);assert.equal(r.config.public_receipt_publication.approve,undefined);
     assert.deepEqual(result.transport,{status:committed?'no_pending':'transport_accepted',attempts:committed?0:2,accepted_relays:committed?0:2});
     assert.deepEqual(cached.transport,{status:'no_pending',attempts:0,accepted_relays:0});
     const sent=final.actions.find(a=>a.trade===trade&&a.id===row.event.event_id);assert.equal(sent.sent,1);
    }
    assert.deepEqual(r.config,retry.config);
    const count=op==='ack'&&!committed?4:op==='ack'?2:0;
    assert.equal(r.publications.length,count);assert.deepEqual(retry.publications,r.publications);assert.deepEqual(revoked.publications,r.publications);
    assert.equal(r.upstream_acks.length,count);
    assert.deepEqual(retry.upstream_acks,r.upstream_acks);assert.deepEqual(revoked.upstream_acks,r.upstream_acks);
    for(const ack of r.upstream_acks){assert.equal(ack.accepted,true);assert.equal(ack.event_id,row.event.event_id);assert.equal(ack.disposition,'forwarded');}
    for(const publication of r.publications)assert.deepEqual(publication.outer,row.event);
   }
   if(row.event) {
    validateReceiptCheckpointSignature(row.event,op==='proposal'?'RECEIPT_PROPOSE':'TRADE_RECEIPT',proof,author,p.order.network_context,trade,agreement);signatures++;
    assert(Number(row.event.expires_at)>row.window_utc[1]);
   }
   if(op==='ack')for(let i=0;i<2;i++){
    assert(!row.stored_before[i].some(e=>e.event_id===row.event.event_id));
    assert.deepEqual([...row.stored_after[i]].sort((a,b)=>a.event_id.localeCompare(b.event_id)),[...row.stored_before[i],row.event].sort((a,b)=>a.event_id.localeCompare(b.event_id)));
   } else assert.deepEqual(row.stored_after,row.stored_before);
   if(op==='ack')for(let i=0;i<2;i++)relayOffsets[i]+=row.phase==='before_prepare'?2:1;
  }
 }
 return {receipt_checkpoint_copies:copies.length,receipt_checkpoint_exits:exits,
  receipt_checkpoint_native_processes:natives,receipt_checkpoint_snapshots_decrypted:decryptions,
  receipt_checkpoint_signature_checks:signatures};
}

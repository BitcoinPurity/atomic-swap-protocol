import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {verifyInventoryCheckpoints} from './verify_unreleased_inventory_checkpoint.mjs';
import {verifyNativeInventoryCheckpoints,nativeInventoryNegatives} from './verify_native_inventory_checkpoints.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),jcs=v=>Buffer.from(canonicalize(v));
const tagged=(tag,v)=>{const h=Buffer.from(hash(Buffer.from(tag)),'hex');return hash(Buffer.concat([h,h,jcs(v)]));};
const events=new Set(),secrets=new Set();let snapshots=0,privateMessages=0;
function walk(v) {
 if(v===null||typeof v!=='object')return;
 if(v.event_id!==undefined&&v.signature!==undefined) {
  const {event_id,signature,...body}=v;assert.equal(event_id,tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events.add(event_id);
 }
 if(v.secret_hex!==undefined) {
  assert.match(v.secret_hex,/^[0-9a-f]{64}$/);assert.equal(hash(Buffer.from(v.secret_hex,'hex')),v.secret_hash);secrets.add(v.secret_hex);
 }
 for(const child of Object.values(v))walk(child);
}
function project(v) {
 if(Array.isArray(v))return v.map(project);
 if(v!==null&&typeof v==='object') {
  assert.equal(Object.hasOwn(v,'secret_hex'),false);
  return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='sealed_rows').map(([k,x])=>[k,project(x)]));
 }
 return v;
}
function open(disk,party) {
 snapshots++;assert.equal(disk.pending,null);assert.equal(disk.current_digest,disk.actual_digest);
 const [epoch,rows,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);
 assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
 assert.deepEqual(disk.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(disk.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const key=Buffer.alloc(32,party+41),decode=(aad,sealed)=>JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(rows.map(([id,rev,sealed])=>[id,decode(['state',id,rev],sealed)]));
 for(const state of states.values()) {
  walk(state);
  for(const field of ['funding_released','secret_exposure_possible','recovery_only'])assert.notEqual(state[field],true);
  for(const field of ['frozen_funding','queued_first_redeem','queued_second_redeem','observed_secret','refund_history'])assert.equal(state[field],undefined);
 }
 const actions=outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,payload:decode(['action',trade,id],sealed)}));
 for(const action of actions) {
  assert([0,1].includes(action.sent));walk(action.payload);assert(!action.payload.type.startsWith('BROADCAST_'));
 }
 return {states,actions};
}
async function transport(entry,contact,party=1) {
 walk(entry);const {payload:p,event_id,signature,...H}=entry.outer;
 assert.equal(H.message_type,'PRIVATE');assert.equal(p.recipient_mailbox,contact.recipient_mailbox);assert.equal(p.recipient_key_id,contact.recipient_key_id);
 for(const field of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[field],entry.inner[field]);
 assert.equal(p.padding_mode,'bucket-1024');const {enc,ciphertext,...M}=p,key=Buffer.alloc(32);key[31]=21+party;
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
 const recipientKey=await suite.kem.importKey('raw',key,false);
 const context=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
 const plain=Buffer.from(await context.open(Buffer.from(ciphertext,'base64url'),jcs({header:H,encryption:M,enc})));
 const size=plain.readUInt32BE();assert(size<=16384&&size+4<=plain.length);assert.equal(plain.length%1024,0);
 assert(plain.subarray(size+4).every(b=>b===0));assert(jcs(entry.inner).equals(plain.subarray(4,size+4)));privateMessages++;
}
async function basic(p) {
 verifyInventoryCheckpoints(p,walk);
 if(p.native_inventory_checkpoints)assert.equal(p.native_inventory_checkpoints.resolution,'UnreleasedAborted');
 verifyNativeInventoryCheckpoints(p,walk);
 assert.equal(p.scope,'native-unreleased-inventory-v1');assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});assert.equal(typeof p.reverse,'boolean');
 walk(p.order);walk(p.take);walk(p.accept);walk(p.ready);walk(p.other_take);walk(p.other_accept);
 assert.equal(p.order.message_type,'ORDER');assert.equal(p.order.protocol,'purity-order');assert.equal(p.order.protocol_version,'1');
 assert.equal(p.order.payload.amount,'100000000');assert.equal(p.take.payload.fill_amount,'50000000');
 assert.equal(p.other_take.payload.fill_amount,'50000000');assert.notEqual(p.trade_id,p.other_trade_id);
 for(const [take,accept,trade] of [[p.take,p.accept,p.trade_id],[p.other_take,p.other_accept,p.other_trade_id]]) {
  assert.equal(take.message_type,'TAKE');assert.equal(accept.message_type,'ACCEPT');
  for(const event of [take,accept]) {
   assert.equal(event.protocol,'purity-order');assert.equal(event.protocol_version,'1');assert.equal(event.network_context,p.order.network_context);
  }
  const terms=accept.payload.settlement;assert.equal(take.payload.order_id,p.order.event_id);assert.equal(accept.payload.take_id,take.event_id);
  assert.equal(accept.payload.order_id,p.order.event_id);assert.equal(terms.trade_id,trade);assert.equal(accept.payload.trade_id,trade);
  assert.equal(accept.author_pubkey,p.order.author_pubkey);assert.equal(terms.taker_pubkey,take.author_pubkey);
  assert.equal(terms.initiator_party,p.reverse?'taker':'maker');assert.equal(accept.payload.agreement_id,tagged('Purity/Settlement/v1',terms));
  assert.equal(terms.order_id,p.order.event_id);assert.equal(terms.take_id,take.event_id);assert.deepEqual(terms.context,p.order.payload.context);
  assert.equal(take.payload.base_amount,'50000000');assert.equal(take.payload.quote_amount,'50000');
  assert.deepEqual([terms.first.amount,terms.second.amount].sort(),['50000','50000000']);
  assert.notEqual(terms.secret_hash,hash(Buffer.alloc(32,7)));
 }
 assert.notEqual(p.accept.payload.settlement.secret_hash,p.other_accept.payload.settlement.secret_hash);
 p.ready.forEach((event,party)=>{
  assert.equal(event.message_type,'READY');assert.equal(event.protocol,'purity-swap');assert.equal(event.protocol_version,'1');
  assert.equal(event.author_pubkey,party===0?p.order.author_pubkey:p.take.author_pubkey);assert.equal(event.payload.trade_id,p.trade_id);
  assert.equal(event.payload.agreement_id,p.accept.payload.agreement_id);assert.equal(event.payload.sender_role,(party===0)!==p.reverse?'Initiator':'Participant');
 });
 const reservation=(take,resolution)=>({take:take.event_id,amount:50000000,resolution});
 assert.deepEqual(p.before.inventory.trades,{[p.trade_id]:reservation(p.take,null),[p.other_trade_id]:reservation(p.other_take,null)});
 assert.equal(p.before.inventory.reserved,100000000);assert.equal(p.before.inventory.remaining,100000000);
 assert.equal(p.approved.inventory.reserved,50000000);assert.equal(p.approved.inventory.remaining,100000000);
 assert.deepEqual(p.approved.inventory.trades,{[p.trade_id]:reservation(p.take,'UnreleasedAborted'),[p.other_trade_id]:reservation(p.other_take,null)});
 assert.deepEqual(p.approved.accepted,p.before.accepted);assert.deepEqual(p.approved.takes,p.before.takes);
 assert.equal(p.mempools_empty,true);assert.equal(p.child_reaped,true);
 assert.deepEqual(p.old_accept_predecision_requeue,{changed:true});
 const supervisor=p.supervised_records.filter(r=>r.event);assert.deepEqual(supervisor.map(r=>r.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 assert.equal(supervisor[1].exit_code,-9);assert.notEqual(supervisor[0].pid,supervisor[3].pid);assert.equal(supervisor[1].pid,supervisor[0].pid);
 assert.equal(supervisor[3].restarts,1);assert.equal(supervisor[4].pid,supervisor[3].pid);
 p.supervised_cycles.forEach((cycle,i)=>assert.deepEqual(cycle.maker_unreleased_inventory,[{trade_id:p.trade_id,status:{resolution:'UnreleasedAborted',already_recorded:Boolean(i)}}]));
 const required=['unreleased-unsigned-stop-rejected','unreleased-native-abort-and-ack-no-authorization','unreleased-participant-grant-rejected','unreleased-wrong-trade-grant-rejected','unreleased-authorization-withdrawn'];
 for(const name of required)assert(p.stages.some(stage=>stage.stage===name));
 const groups=[...p.stages.flatMap(s=>s.cycles.flat()),...p.supervised_records.filter(r=>!r.event)];
 for(const cycle of groups) {
  assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);
  for(const field of ['funding_preparations','refund_preparations','cancel_preparations','cpfp_preparations','first_redeem_preparations',
   'second_redeem_preparations','funding_dispatches','refund_dispatches','cancel_dispatches','cpfp_dispatches','first_redeem_dispatches','second_redeem_dispatches'])assert.deepEqual(cycle[field],[]);
 }
 for(const name of ['old_accept_requeue','old_accept_recreation']) {
  assert.deepEqual(Object.keys(p[name]).sort(),['exit_code','local_rejected','stdout_empty','window_utc']);
  assert.equal(p[name].exit_code,1);assert(p[name].local_rejected&&p[name].stdout_empty);
  assert(p[name].window_utc[0]<=p[name].window_utc[1]&&p[name].window_utc[1]<Number(p.order.expires_at));
 }
 assert.equal(p.other_accept_recreation.exit_code,0);assert.deepEqual(p.other_accept_recreation.result.event,p.other_accept);
 assert.equal(p.other_accept_requeue.exit_code,0);assert.equal(p.other_accept_requeue.result.changed,true);assert.equal(p.sent.exit_code,0);
 assert.equal(p.sent.result.events_acked,1);
 for(const pair of Object.values(p.snapshots)) {
  const pending=pair[0].outbox.find(row=>row.trade===p.order.event_id&&row.id===p.accept.event_id);
  assert(pending);assert.equal(pending.sent,0);
 }
 for(const [before,after] of p.deliveries_before.map((v,i)=>[v,p.deliveries_after[i]])) {
  assert.deepEqual(before.filter(r=>r.inner.event_id===p.accept.event_id),after.filter(r=>r.inner.event_id===p.accept.event_id));
  for(const entry of [...before,...after])await transport(entry,p.take.payload.contact);
 }
 assert(p.deliveries_after.flat().length>p.deliveries_before.flat().length);
 assert.equal(p.cursor_pages.length,2);
 for(const relay of p.cursor_pages) {
  assert.match(relay.relay_url,/^ws:\/\/127\.0\.0\.1:[0-9]+\/ws$/);assert.equal(relay.parties.length,2);
  for(const [party,page] of relay.parties.entries()) {
   assert.equal(page.cursor_reset,false);assert.equal(page.after_cursor,null);assert.match(page.boundary_cursor,/^[0-9]+:[0-9a-f]{64}$/);
   for(const entry of page.messages)await transport(entry,(party===0?p.order:p.take).payload.contact,party);
  }
 }
}
async function check(p) {
 const initialSnapshots=snapshots;
 await basic(p);assert.deepEqual(Object.keys(p.snapshots),['before_unsigned','before_decision','committed_after_kill','after_supervision','after_withdrawal','final']);
 const views=Object.fromEntries(Object.entries(p.snapshots).map(([name,pair])=>[name,pair.map(open)]));
 const before=views.before_decision[0].states.get(p.order.event_id),beforeRev=p.snapshots.before_decision[0].trades.find(r=>r.id===p.order.event_id).revision;
 assert.deepEqual(views.before_unsigned[0].states.get(p.order.event_id),before);
 const target=views.before_decision[0].states.get(p.trade_id),peer=views.before_decision[1].states.get(p.trade_id);
 assert.equal(target.local_abort_event.message_type,'ABORT');assert.equal(target.local_abort_event.author_pubkey,p.order.author_pubkey);
 assert.deepEqual(target.local_abort_event.payload.known_transactions,[]);assert.deepEqual(peer.peer_abort_event,target.local_abort_event);
 assert.equal(peer.local_abort_ack_event.message_type,'ABORT_ACK');assert.equal(peer.local_abort_ack_event.payload.abort_id,target.local_abort_event.event_id);
 assert.deepEqual(target.peer_abort_ack_event,peer.local_abort_ack_event);
 for(const [name,pair] of Object.entries(views)) {
  const resolved=!['before_unsigned','before_decision'].includes(name),order=pair[0].states.get(p.order.event_id);
  assert.deepEqual(order.inventory,resolved?p.approved.inventory:p.before.inventory);
  assert.equal(p.snapshots[name][0].trades.find(r=>r.id===p.order.event_id).revision,beforeRev+Number(resolved));
  if(resolved) {
   const record=order.maker_inventory_resolutions[p.trade_id];
   assert.equal(record.kind,'maker-unreleased-inventory-resolution-v1');assert.equal(record.trade_id,p.trade_id);
   assert.equal(record.agreement_id,p.accept.payload.agreement_id);assert.equal(record.accept_event_id,p.accept.event_id);
   assert.equal(record.abort_event_id,target.local_abort_event.event_id);assert.equal(record.resolution,'UnreleasedAborted');
   assert.deepEqual(Object.keys(order.maker_inventory_resolutions),[p.trade_id]);
   const prior=structuredClone(order);prior.inventory=before.inventory;delete prior.maker_inventory_resolutions;assert.deepEqual(prior,before);
   assert.deepEqual(record,views.committed_after_kill[0].states.get(p.order.event_id).maker_inventory_resolutions[p.trade_id]);
  }
  for(const party of [0,1]) {
   for(const [id,state] of pair[party].states) {
    if(id===p.order.event_id)continue;
    const base=views.before_unsigned[party].states.get(id);assert(base);
    if(id!==p.trade_id)assert.deepEqual(state,base);
   else {
     assert.equal(state.ready_sent,true);assert.equal(state.watch_installed,true);assert.deepEqual(state.ready_event,p.ready[party]);
     assert.deepEqual(state.watch_plan,base.watch_plan);assert.deepEqual(state.watch_hits,[]);
     assert.deepEqual(state.watch_reorg_pending,{first:false,second:false});
     if(name!=='before_unsigned') {
      const expected={};
      for(const relay of p.cursor_pages)expected[tagged('Purity/LocalRelayInbox/v1',{relay_url:relay.relay_url,
       recipient_mailbox:(party===0?p.order:p.take).payload.contact.recipient_mailbox})]=relay.parties[party].boundary_cursor;
      assert.deepEqual(state.relay_inbox_cursors,expected);
     }
     const modified=structuredClone(state);
     for(const field of ['local_abort_event','local_abort_event_id','local_abort_sent','peer_abort_event','peer_abort_event_id','local_abort_ack_event',
      'local_abort_ack_event_id','local_abort_ack_sent','peer_abort_ack_event','peer_abort_ack_event_id','watch_cursors','relay_inbox_cursors']) {
      if(Object.hasOwn(base,field))modified[field]=base[field];else delete modified[field];
     }
     assert.deepEqual(modified,base);
    }
   }
  }
 }
 for(const name of ['committed_after_kill','after_supervision','after_withdrawal']) {
  assert.deepEqual(p.snapshots[name][0].outbox,p.snapshots.before_decision[0].outbox);
 }
 assert.equal(secrets.size,2);assert.equal(snapshots-initialSnapshots,12);
 snapshots+=verifyInventoryCheckpoints(p,walk,true);
 snapshots+=verifyNativeInventoryCheckpoints(p,walk,true);
}
function rewriteState(disk,party,id,mutate) {
 const row=disk.sealed_rows[1].find(([storage])=>storage===id),key=Buffer.alloc(32,party+41),aad=Buffer.from(JSON.stringify(['state',id,row[1]])),old=Buffer.from(row[2],'hex');
 const state=JSON.parse(decryptXChaCha(key,aad,old));mutate(state);
 const cipher=createCipheriv('chacha20-poly1305',hchacha20(key,old.subarray(0,16)),Buffer.concat([Buffer.alloc(4),old.subarray(16,24)]),{authTagLength:16});cipher.setAAD(aad);
 row[2]=Buffer.concat([old.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 disk.trades.find(r=>r.id===id).sealed_digest=hash(Buffer.from(row[2]));disk.actual_digest=hash(Buffer.from(JSON.stringify(disk.sealed_rows)));disk.current_digest=disk.actual_digest;
}
async function publicCheck(result) {
 assert.deepEqual(project(result),result);
 const p=result.report,receipt=result.verification;
 assert.equal(hash(Buffer.from(JSON.stringify(p))),receipt.public_body_sha256);await basic(p);
 const names=['before_unsigned','before_decision','committed_after_kill','after_supervision','after_withdrawal','final'];
 assert.deepEqual(Object.keys(p.snapshots),names);
 const revision=d=>d.trades.find(r=>r.id===p.order.event_id).revision;
 const sourceRev=revision(p.snapshots.before_decision[0]);
 for(const [name,pair] of Object.entries(p.snapshots)) {
  assert.equal(pair.length,2);
  for(const [party,disk] of pair.entries()) {
   assert.equal(disk.pending,null);assert.equal(disk.current_digest,disk.actual_digest);assert(Number.isSafeInteger(disk.writer_epoch)&&disk.writer_epoch>0);
   assert.deepEqual(disk.trades.filter(r=>r.id!==p.order.event_id&&r.id!==p.trade_id),p.snapshots.before_unsigned[party].trades.filter(r=>r.id!==p.order.event_id&&r.id!==p.trade_id));
  }
  assert.equal(revision(pair[0]),sourceRev+Number(!['before_unsigned','before_decision'].includes(name)));
 }
 for(const name of ['committed_after_kill','after_supervision','after_withdrawal'])assert.deepEqual(p.snapshots[name][0].outbox,p.snapshots.before_decision[0].outbox);
 assert.equal(receipt.snapshots_decrypted,(p.inventory_checkpoints?43:12)+(p.native_inventory_checkpoints?20:0));assert.equal(receipt.native_secret_count,2);assert(receipt.private_rows_removed&&receipt.public_preimages_absent);
}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),p=JSON.parse(raw);await check(p);
  const negative=[['signature',v=>{v.accept.signature='00'.repeat(64);}],['supervision',v=>{v.supervised_records.find(r=>r.event==='agent_exited').exit_code=0;}],
   ['other-inventory',v=>{v.approved.inventory.trades[v.other_trade_id].resolution='UnreleasedAborted';}],
   ['accept-replay',v=>{v.old_accept_requeue.exit_code=0;}],['snapshot',v=>{v.snapshots.final[0].actual_digest='00'.repeat(32);}],
   ['authenticated-wrong-inventory',v=>rewriteState(v.snapshots.final[0],0,v.order.event_id,s=>{s.inventory.reserved=0;})],
   ['authenticated-funds',v=>rewriteState(v.snapshots.final[0],0,v.trade_id,s=>{s.funding_released=true;})],
   ['authenticated-watch',v=>rewriteState(v.snapshots.final[0],0,v.trade_id,s=>{s.watch_installed=false;})],
   ['authenticated-cursor',v=>rewriteState(v.snapshots.final[0],0,v.trade_id,s=>{s.relay_inbox_cursors[Object.keys(s.relay_inbox_cursors)[0]]='0:0';})],
   ['authenticated-record',v=>rewriteState(v.snapshots.final[0],0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].abort_event_id='00'.repeat(32);})]];
  if(p.inventory_checkpoints)negative.push(
   ['inventory-checkpoint-phase',v=>{v.inventory_checkpoints.rows[0].exit_code=82;}],
   ['inventory-checkpoint-revision',v=>{v.inventory_checkpoints.rows[2].crashed_disk.trades.find(r=>r.id===v.order.event_id).revision++;}],
   ['inventory-checkpoint-approval',v=>{v.inventory_checkpoints.rows[4].retry.approval_calls=0;}],
   ['authenticated-checkpoint-other',v=>rewriteState(v.inventory_checkpoints.rows[3].final_disk,0,v.other_trade_id,s=>{s.watch_installed=true;})],
   ['authenticated-checkpoint-record',v=>rewriteState(v.inventory_checkpoints.rows[3].final_disk,0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].abort_event_id='00'.repeat(32);})],
   ['authenticated-checkpoint-funds',v=>rewriteState(v.inventory_checkpoints.rows[0].crashed_disk,0,v.trade_id,s=>{s.funding_released=true;})]);
  if(p.native_inventory_checkpoints)negative.push(...nativeInventoryNegatives(v=>v,rewriteState));
  for(const [,mutate] of negative) {const v=structuredClone(p);mutate(v);let rejected=false;try{await check(v);}catch{rejected=true;}assert(rejected);}
  events.clear();secrets.clear();snapshots=0;privateMessages=0;await check(p);
  const published=project(p),encoded=JSON.stringify(published);for(const secret of secrets)assert(!encoded.includes(secret));
  console.log(JSON.stringify({report:published,verification:{private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),
   snapshots_decrypted:snapshots,unique_signed_events:events.size,private_messages_checked:privateMessages,native_secret_count:secrets.size,
   negative_cases_rejected:negative.map(([name])=>name),private_rows_removed:true,public_preimages_absent:true}}));
 } else if(process.argv[2]==='--public-report') {
  const result=JSON.parse(readFileSync(process.argv[3]));await publicCheck(result);
  const negative=[['signature',v=>{v.report.accept.signature='00'.repeat(64);}],['replay',v=>{v.report.old_accept_requeue.exit_code=0;}],
   ['other-reservation',v=>{v.report.approved.inventory.trades[v.report.other_trade_id].resolution='UnreleasedAborted';}],
   ['supervisor',v=>{v.report.supervised_records.find(r=>r.event==='agent_exited').exit_code=0;}],
   ['revision',v=>{v.report.snapshots.final[0].trades.find(r=>r.id===v.report.order.event_id).revision++;}],
   ['outbox',v=>{v.report.snapshots.final[0].outbox.find(row=>row.id===v.report.accept.event_id).sent=1;}],
   ['authenticated-bad-hpke',v=>{
    const event=v.report.deliveries_after.find(rows=>rows.length>0)[0].outer;
    assert.equal(event.author_pubkey,v.report.order.author_pubkey);
    const bytes=Buffer.from(event.payload.ciphertext,'base64url');bytes[bytes.length-1]^=1;event.payload.ciphertext=bytes.toString('base64url');
    const {event_id,signature,...body}=event;event.event_id=tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body);
    const key=Buffer.alloc(32);key[31]=1;event.signature=Buffer.from(schnorr.sign(Buffer.from(event.event_id,'hex'),key)).toString('hex');
   }]];
  if(result.report.inventory_checkpoints)negative.push(
   ['inventory-checkpoint-phase',v=>{v.report.inventory_checkpoints.rows[0].exit_code=82;}],
   ['inventory-checkpoint-approval',v=>{v.report.inventory_checkpoints.rows[4].retry.approval_calls=0;}],
   ['inventory-checkpoint-refusal',v=>{v.report.inventory_checkpoints.rows[1].refusal.native_exit=0;}]);
  if(result.report.native_inventory_checkpoints)negative.push(...nativeInventoryNegatives(v=>v.report));
  for(const [,mutate] of negative) {
   const v=structuredClone(result);mutate(v);v.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(v.report)));
   let rejected=false;try{await publicCheck(v);}catch{rejected=true;}assert(rejected);
  }
  events.clear();privateMessages=0;await publicCheck(result);
  console.log(JSON.stringify({status:'passed',reverse:result.report.reverse,private_messages_checked:privateMessages,
   public_negative_cases_rejected:negative.map(([name])=>name),private_proof:'requires local regtest rerun'}));
 } else throw Error('mode required');
} catch(error) {
 console.error('native unreleased inventory verification rejected');
 const frame=error.stack?.split('\n').find(line=>line.trim().startsWith('at '));if(frame)console.error(frame.trim());process.exitCode=1;
}

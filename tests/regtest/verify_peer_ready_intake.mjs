import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';

const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex'),jcs=v=>Buffer.from(canonicalize(v));
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,jcs(v)]));};
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84},unique=new Set();
function signed(e) {
 const {event_id,signature,...body}=e;
 assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));unique.add(event_id);
}
function visit(v) {
 if(v===null||typeof v!=='object')return;
 if(v.signature!==undefined&&v.event_id!==undefined)signed(v);
 for(const child of Object.values(v))visit(child);
}
async function delivery(g,p) {
 const {outer,inner}=g.delivery;signed(outer);signed(inner);
 const peer=g.message_type==='READY'?p.ready.find(r=>r.final.ready_event.author_pubkey!==g.contact.owner_pubkey).final.ready_event:
  p.termination.find(r=>r.key_byte!==g.key_byte)[g.message_type==='ABORT'?'local_abort':'local_abort_ack'];
 assert.deepEqual(inner,peer);assert.equal(inner.message_type,g.message_type);
 assert.equal(inner.payload.trade_id,p.trade_id);assert.equal(inner.payload.agreement_id,p.accept.payload.agreement_id);
 const {payload:e,event_id,signature,...H}=outer,{enc,ciphertext,...M}=e;
 for(const field of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[field],inner[field]);
 assert.equal(e.recipient_mailbox,g.contact.recipient_mailbox);assert.equal(e.recipient_key_id,g.contact.recipient_key_id);assert.equal(e.padding_mode,'bucket-1024');
 const key=Buffer.alloc(32);key[31]=g.key_byte-20;
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
 const recipientKey=await suite.kem.importKey('raw',key,false);
 const ctx=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
 const plain=Buffer.from(await ctx.open(Buffer.from(ciphertext,'base64url'),jcs({header:H,encryption:M,enc})));
 const n=plain.readUInt32BE();assert(n<=16384&&n+4<=plain.length&&plain.length%1024===0);
 assert(plain.subarray(n+4).every(b=>b===0));assert(jcs(inner).equals(plain.subarray(4,n+4)));
}
function open(s,g) {
 assert.equal(hash(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 const [epoch,trades,outbox]=s.sealed_rows;assert.equal(epoch,s.writer_epoch);assert(Number.isSafeInteger(epoch)&&epoch>0);
 assert.deepEqual(s.trades,trades.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const decode=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(trades.map(([id,rev,sealed])=>[id,decode(['state',id,rev],sealed)]));
 for(const state of states.values()) {
  visit(state);assert.equal(state.funding_released===true,false);assert.equal(state.secret_exposure_possible===true,false);
  for(const field of ['frozen_funding','initiator_secret','local_swap_secret','secret_exposure_record'])assert.equal(state[field],undefined);
 }
 for(const [trade,id,sealed,sent] of outbox) {
  const a=decode(['action',trade,id],sealed);assert([0,1].includes(sent));assert.equal(a.event.event_id,id);assert.equal(a.type,a.event.message_type);signed(a.event);
 }
 return states;
}
function check(row,g,p) {
 const before=open(row.before_disk,g),original=before.get(p.trade_id);assert(original);
 assert.equal(g.storage_id,p.trade_id);assert.equal(g.command.trade_id,p.trade_id);assert.equal(g.message_type,p.termination_kind??'READY');
 assert.equal(g.command.operation,(g.mode==='direct'?'receive_':'poll_')+g.message_type.toLowerCase());
 assert.equal(g.command.empty_page===true,g.mode==='empty');assert.deepEqual(g.order,p.order);
 const source=digest('Purity/LocalRelayInbox/v1',{relay_url:g.command.relay_url,recipient_mailbox:g.contact.recipient_mailbox});
 const local=p.ready.find(r=>r.final.ready_event.author_pubkey===g.contact.owner_pubkey).final.ready_event;
 assert.deepEqual(original.ready_event,local);assert.equal(original.ready_event_id,local.event_id);
 assert.equal(original.ready_sent,true);assert.equal(original.watch_installed,true);
 assert.equal(local.payload.sender_role,(g.key_byte===41)===(p.reverse===false)?'Initiator':'Participant');
 const peerReady=p.ready.find(r=>r.final.ready_event.author_pubkey!==g.contact.owner_pubkey).final.ready_event;
 const field={READY:'peer_ready_event',ABORT:'peer_abort_event',ABORT_ACK:'peer_abort_ack_event'}[g.message_type];assert(field);
 if(g.message_type==='READY')assert.equal(g.delivery.inner.payload.sender_role,local.payload.sender_role==='Initiator'?'Participant':'Initiator');
 else {
  assert.deepEqual(original.peer_ready_event,peerReady);assert.equal(original.peer_ready_event_id,peerReady.event_id);
  assert.equal(g.delivery.inner.author_pubkey,peerReady.author_pubkey);
  const own=p.termination.find(r=>r.key_byte===g.key_byte),peer=p.termination.find(r=>r.key_byte!==g.key_byte);
  assert.deepEqual(original.local_abort_event,own.local_abort);assert.equal(original.local_abort_event_id,own.local_abort.event_id);
  if(g.message_type==='ABORT_ACK') {
   assert.deepEqual(original.peer_abort_event,peer.local_abort);assert.equal(original.peer_abort_event_id,peer.local_abort.event_id);
   assert.deepEqual(original.local_abort_ack_event,own.local_abort_ack);assert.equal(original.local_abort_ack_event_id,own.local_abort_ack.event_id);
   assert.equal(g.delivery.inner.payload.abort_id,own.local_abort.event_id);assert.deepEqual(g.delivery.inner.payload.stopped_actions,[]);
  }
 }
 for(const field of ['order','take','accept'])assert.deepEqual(original.signed_agreement_transcript[field],p[field]);
 assert.equal(original.watch_plan.agreement_id,p.accept.payload.agreement_id);
 for(const leg of ['first','second']) {
  const terms=p.accept.payload.settlement[leg],start=local.payload.observation_start.find(s=>s.chain_profile===terms.chain_profile);
  assert.equal(original.watch_plan[leg].chain_profile,terms.chain_profile);
  assert.equal(original.watch_plan[leg].script_pubkey,`0020${hash(htlcScript(terms,p.accept.payload.settlement.secret_hash))}`);
  assert.equal(original.watch_plan[leg].from_height,start.height);assert.equal(original.watch_plan[leg].from_block_hash,start.block_hash);
 }
 const maker=before.get(p.order.event_id);
 if(g.key_byte===41) {
  assert.equal(maker.inventory.reserved,Number(p.take.payload.fill_amount));assert.deepEqual(maker.accepted[p.take.event_id],p.accept);
 } else assert.equal(maker,undefined);
 const empty=g.mode==='empty',polling=g.mode!=='direct';
 if(empty) {
  assert.deepEqual(original[field],g.delivery.inner);assert.equal(original[field+'_id'],g.delivery.inner.event_id);
  assert.equal(original.relay_inbox_cursors[source],g.command.expected_cursor);assert.deepEqual(row.before.event,g.delivery.inner);
  if(g.message_type==='READY')assert.deepEqual(original.relay_inbox_cursors,{[source]:g.command.expected_cursor});
 } else {
  assert.equal(original[field],undefined);assert.equal(original[field+'_id'],undefined);
  assert.equal(original.relay_inbox_cursors?.[source],undefined);assert.equal(row.before.event,null);
  if(g.message_type==='READY')assert.equal(original.relay_inbox_cursors,undefined);
 }
 if(polling) {
  assert.equal(g.command.expected_cursor,g.delivery.cursor);
  assert.equal(typeof g.command.boundary_cursor,'string');assert(g.command.boundary_cursor.length>0);
  assert.notEqual(g.command.expected_cursor,g.command.boundary_cursor);
 }
 assert.equal(row.before_disk.pending,null);assert.equal(row.before_disk.current_digest,row.before_disk.actual_digest);
 assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);
 assert.equal(row.exit_code,phases[row.phase]);assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:row.ordinal}});
 const committed=['after_state_commit','after_finish'].includes(row.phase),stage=row.ordinal-1+Number(committed);
 const inspect=(disk,n)=> {
  const states=open(disk,g);assert.equal(states.size,before.size);assert.deepEqual(disk.sealed_rows[2],row.before_disk.sealed_rows[2]);
  for(const old of row.before_disk.sealed_rows[1])if(old[0]!==p.trade_id)assert.deepEqual(disk.sealed_rows[1].find(r=>r[0]===old[0]),old);
  const expected=structuredClone(original);
  if(empty) {if(n)expected.relay_inbox_cursors[source]=g.command.boundary_cursor;}
  else {
   if(n>=1)Object.assign(expected,{[field]:g.delivery.inner,[field+'_id']:g.delivery.inner.event_id});
   if(polling&&n>=2)expected.relay_inbox_cursors={...original.relay_inbox_cursors,[source]:n===3?g.command.boundary_cursor:g.command.expected_cursor};
  }
  assert.deepEqual(states.get(p.trade_id),expected);
  assert.equal(disk.sealed_rows[1].find(r=>r[0]===p.trade_id)[1],row.before_disk.sealed_rows[1].find(r=>r[0]===p.trade_id)[1]+n);
 };
 inspect(row.crashed_disk,stage);
 if(['before_prepare','after_finish'].includes(row.phase)) {
  assert.equal(row.crashed_disk.pending,null);assert.equal(row.crashed_disk.current_digest,row.crashed_disk.actual_digest);
 } else {
  const [previous,next]=row.crashed_disk.pending;assert.notEqual(previous,next);
  assert.equal(previous,row.crashed_disk.current_digest);assert.equal(row.crashed_disk.actual_digest,committed?next:previous);
 }
 if(row.phase==='after_prepare') {
  assert.deepEqual(row.refused,{helper_conflict:true,native_rejected:true});assert.deepEqual(row.final_disk,row.crashed_disk);
  for(const field of ['recovered','recovered_disk','retry','native_inspect'])assert.equal(row[field],null);
 } else {
  assert.equal(row.refused,null);inspect(row.recovered_disk,stage);
  assert.equal(row.recovered_disk.writer_epoch,row.crashed_disk.writer_epoch+1);
  assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
  assert.equal(row.recovered_disk.pending,null);assert.equal(row.recovered_disk.current_digest,row.recovered_disk.actual_digest);
  assert.deepEqual(row.recovered.event,empty||stage>=1?g.delivery.inner:null);
  assert.deepEqual(row.retry.event,g.delivery.inner);
  assert.equal(row.retry.pending_count,row.before.pending_count);
  if(polling) {
   const received=Number(!empty&&stage<2),changed=Number(!empty&&stage<1);
   assert.deepEqual(row.retry.poll_report,{received,changed,duplicates:received-changed,rejected:0,cursor_reset:false});
   assert.deepEqual(row.repeat_poll.poll_report,{received:0,changed:0,duplicates:0,rejected:0,cursor_reset:false});
   assert.deepEqual(row.repeat_poll.event,g.delivery.inner);assert.equal(row.repeat_poll.pending_count,row.before.pending_count);
  }
  inspect(row.final_disk,empty?1:polling?3:1);
  assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.current_digest,row.final_disk.actual_digest);
  assert.equal(row.native_inspect.own_frozen,false);assert.equal(row.native_inspect.funding_released,false);
  assert.deepEqual(row.native_inspect.ready_event,local);assert.equal(row.native_inspect.peer_ready_event_id,g.message_type==='READY'?g.delivery.inner.event_id:peerReady.event_id);
 }
}

const termination=process.argv[2]==='--termination';
const paths=process.argv.slice(termination?3:2);assert.equal(paths.length,termination?4:2);
const directions=new Set();let windows=0,ambiguities=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));const matrix=termination?p.checkpoint_peer_termination:p.checkpoint_peer_ready;
 assert.equal(matrix?.length,6,termination?'termination matrix required':'peer READY matrix required');
 if(termination)assert(['ABORT','ABORT_ACK'].includes(p.termination_kind));else assert.equal(p.termination_kind,undefined);
 if(p.source===undefined)assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
 else {
  assert.equal(p.source,'electrum');
  assert.deepEqual(Object.keys(p.electrum_methods).sort(),['bitcoin','purity']);
  for(const methods of Object.values(p.electrum_methods))assert(methods.includes('blockchain.headers.subscribe'));
 }
 assert.equal(typeof p.reverse,'boolean');const direction=termination?`${p.termination_kind}/${p.reverse}`:p.reverse;assert(!directions.has(direction));directions.add(direction);
 for(const event of [p.order,p.take,p.accept,...p.ready.map(r=>r.final.ready_event)])signed(event);
 assert.equal(p.trade_id,p.accept.payload.trade_id);assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',p.accept.payload.settlement));
 const tag=sha(Buffer.from('Purity/Trade/v1'));
 assert.equal(p.trade_id,hash(Buffer.concat([tag,tag,Buffer.from(p.order.event_id,'hex'),Buffer.from(p.take.event_id,'hex'),Buffer.from(p.accept.nonce,'hex')])));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 const seen=new Set();
 if(termination) {
  assert.equal(p.termination.length,2);assert.deepEqual(p.termination.map(r=>r.key_byte),[41,42]);
  for(const entry of p.termination) {
   const ready=p.ready.find(r=>r.final.ready_event.author_pubkey===(entry.key_byte===41?p.order.author_pubkey:p.take.author_pubkey)).final.ready_event;
   const abort=entry.local_abort;signed(abort);assert.equal(abort.message_type,'ABORT');assert.equal(abort.author_pubkey,ready.author_pubkey);
   assert.deepEqual(abort.payload,{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'USER_ABORT',known_transactions:[]});
   if(p.termination_kind==='ABORT_ACK') {
    signed(entry.local_abort_ack);assert.equal(entry.local_abort_ack.message_type,'ABORT_ACK');assert.equal(entry.local_abort_ack.author_pubkey,ready.author_pubkey);
    assert.deepEqual(entry.local_abort_ack.payload,{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,
     abort_id:p.termination.find(r=>r.key_byte!==entry.key_byte).local_abort.event_id,stopped_actions:[]});
   }
   const states=open(entry.final_disk,entry),state=states.get(p.trade_id);
   const group=matrix.find(g=>g.key_byte===entry.key_byte&&g.mode==='direct');assert(group);
   const initial=group.rows[0].before_disk,original=open(initial,group).get(p.trade_id);
   assert.deepEqual(entry.final_disk.sealed_rows[2],initial.sealed_rows[2]);
   for(const row of initial.sealed_rows[1])if(row[0]!==p.trade_id)assert.deepEqual(entry.final_disk.sealed_rows[1].find(r=>r[0]===row[0]),row);
   for(const field of ['watch_plan','signed_agreement_transcript','ready_event_id','peer_ready_event_id','local_abort_ack_event','local_abort_ack_event_id'])assert.deepEqual(state[field],original[field]);
   assert.deepEqual(state.local_abort_event,abort);assert.equal(state.local_abort_event_id,abort.event_id);
   const field=p.termination_kind==='ABORT'?'peer_abort_event':'peer_abort_ack_event';
   const peer=p.termination.find(r=>r.key_byte!==entry.key_byte)[p.termination_kind==='ABORT'?'local_abort':'local_abort_ack'];
   assert.deepEqual(state[field],peer);assert.equal(state[field+'_id'],peer.event_id);assert.deepEqual(entry.peer_event,peer);
   assert.deepEqual(state.ready_event,ready);assert.deepEqual(state.peer_ready_event,p.ready.find(r=>r.final.ready_event.author_pubkey!==ready.author_pubkey).final.ready_event);
   assert.equal(state.ready_sent,true);assert.equal(state.watch_installed,true);
   assert.equal(entry.final_disk.pending,null);assert.equal(entry.final_disk.current_digest,entry.final_disk.actual_digest);
   if(entry.key_byte===41) {
    const maker=states.get(p.order.event_id);assert.equal(maker.inventory.reserved,Number(p.take.payload.fill_amount));
    assert.deepEqual(maker.accepted[p.take.event_id],p.accept);assert.equal(maker.inventory.trades[p.trade_id].resolution,null);
   }
   for(const row of entry.final_disk.sealed_rows[2])assert.equal(row[3],1);
   for(const field of ['funding_notice_preparations','refund_preparations','cancel_preparations',
    p.source==='electrum'?'funding_queues':'cpfp_preparations','first_redeem_preparations','second_redeem_preparations'])
    assert.deepEqual(entry.final_cycle[field],[]);
  }
 }
 for(const g of matrix) {
  const label=`${g.mode}/${g.key_byte}`;assert(!seen.has(label));seen.add(label);
  assert.deepEqual(g.contact,g.key_byte===41?p.order.payload.contact:p.take.payload.contact);
  await delivery(g,p);const count=g.mode==='poll'?2:1,labels=new Set();assert.equal(g.rows.length,count*4);
  for(const row of g.rows) {
   const label=`${row.ordinal}/${row.phase}`;assert(!labels.has(label));labels.add(label);
   const [start,end]=row.native_window_utc;assert(start>=Number(p.order.created_at)&&start<=end&&end<Number(p.order.expires_at));
   check(row,g,p);windows++;ambiguities+=Number(row.phase==='after_prepare');
   for(const mutate of [r=>{r.exit_code=0;},r=>{r.marker.ordinal=3;},r=>{r.crashed_disk.actual_digest='00'.repeat(32);},
    r=>{r.final_disk.sealed_rows[0]++;},r=>{r.before.event=42;}]) {
    const bad=structuredClone(row);mutate(bad);assert.throws(()=>check(bad,g,p));negatives++;
   }
  }
  assert.deepEqual([...labels].sort(),Array.from({length:count},(_,i)=>Object.keys(phases).map(phase=>`${i+1}/${phase}`)).flat().sort());
 }
 assert.deepEqual([...seen].sort(),['direct/41','direct/42','empty/41','empty/42','poll/41','poll/42']);
 for(const item of p.ready)assert.equal(item.final.peer_ready_event_id,p.ready.find(r=>r.final.ready_event.author_pubkey!==item.final.ready_event.author_pubkey).final.ready_event.event_id);
}
assert.equal(windows,termination?128:64);assert.equal(ambiguities,termination?32:16);assert.equal(negatives,termination?640:320);
console.log(JSON.stringify({status:'passed',...(termination?{termination_checkpoint_windows:windows}:{peer_ready_checkpoint_windows:windows}),ambiguous_reopen_refusals:ambiguities,unique_signed_events:unique.size,tamper_rejections:negatives}));

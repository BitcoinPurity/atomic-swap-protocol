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

const sha=b=>createHash('sha256').update(b).digest();
const hash=b=>sha(b).toString('hex');
const jcs=v=>Buffer.from(canonicalize(v));
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,jcs(v)]));};
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const events=new Set();
function signed(event) {
 const {event_id,signature,...body}=event;
 assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
 events.add(event_id);
}
function disk(s,g) {
 assert.equal(hash(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 const [epoch,trades,outbox]=s.sealed_rows;assert.equal(epoch,s.writer_epoch);assert(Number.isSafeInteger(epoch)&&epoch>0);
 assert.deepEqual(s.trades,trades.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const open=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(trades.map(([id,rev,sealed])=>[id,open(['state',id,rev],sealed)]));
 for(const state of states.values()) {
  assert.equal(state.funding_released===true,false);assert.equal(state.secret_exposure_possible===true,false);
  assert.equal(state.frozen_funding,undefined);assert.equal(state.initiator_secret,undefined);assert.equal(state.local_swap_secret,undefined);
  if(g.expected_inventory&&state.kind==='maker_order_v1')assert.deepEqual(state.inventory,g.expected_inventory);
 }
 for(const [trade,id,sealed,sent] of outbox) {
  assert([0,1].includes(sent));const a=open(['action',trade,id],sealed);
  assert(['TAKE','ACCEPT','READY','ABORT','ABORT_ACK'].includes(a.type));assert.equal(a.event.event_id,id);assert.equal(a.event.message_type,a.type);signed(a.event);
 }
 const matches=outbox.filter(r=>r[0]===g.storage_id&&r[1]===g.event.event_id);assert.equal(matches.length,1);
 const action=matches[0];assert.deepEqual(open(['action',action[0],action[1]],action[2]),{type:g.message_type,event:g.event});
 const state=states.get(g.storage_id);assert(state);
 if(g.message_type==='TAKE') {
  assert.deepEqual(state.take,g.event);assert.equal(state.kind,'local_take_v1');
  assert.equal(g.storage_id,digest('Purity/LocalTake/v1',{order_id:state.order.event_id,intent_id:state.intent_id}));
 } else if(g.message_type==='ACCEPT') {
  assert.equal(state.kind,'maker_order_v1');assert.deepEqual(state.accepted[g.event.payload.take_id],g.event);
  assert.equal(state.inventory.reserved,Number(g.event.payload.fill_amount));assert.equal(g.storage_id,g.event.payload.order_id);
 } else {
  assert.equal(state.ready_sent,true);assert.equal(state.watch_installed,true);
  if(g.message_type==='READY')assert.deepEqual(state.ready_event,g.event);
  else {
   const field=g.message_type==='ABORT'?'local_abort_event':'local_abort_ack_event';
   assert.deepEqual(state[field],g.event);assert.equal(state[`${field}_id`],g.event.event_id);
   assert.equal(state.ready_event.author_pubkey,g.event.author_pubkey);signed(state.ready_event);
   if(g.message_type==='ABORT')assert.deepEqual(g.event.payload,{trade_id:g.storage_id,agreement_id:state.watch_plan.agreement_id,
    phase:'NEGOTIATED',reason_code:'USER_ABORT',known_transactions:[]});
   else {
    signed(state.peer_abort_event);assert.equal(state.peer_abort_event_id,state.peer_abort_event.event_id);
    assert.deepEqual(state.peer_abort_event,g.expected_peer_abort);
    assert.deepEqual(g.event.payload,{trade_id:g.storage_id,agreement_id:state.watch_plan.agreement_id,
     abort_id:state.peer_abort_event_id,stopped_actions:[]});
   }
  }
  const terms=state.signed_agreement_transcript.accept.payload.settlement;
  for(const name of ['order','take','accept']) {
   signed(state.signed_agreement_transcript[name]);
   assert.deepEqual(state.signed_agreement_transcript[name],g.expected_transcript[name]);
  }
  assert.equal(g.storage_id,terms.trade_id);assert.equal(g.event.payload.agreement_id,state.watch_plan.agreement_id);
  assert.equal(state.watch_plan.agreement_id,digest('Purity/Settlement/v1',terms));
  for(const leg of ['first','second']) {
   assert.equal(state.watch_plan[leg].chain_profile,terms[leg].chain_profile);
   assert.equal(state.watch_plan[leg].script_pubkey,`0020${hash(htlcScript(terms[leg],terms.secret_hash))}`);
  }
 }
 return action[3];
}
function unchanged(before,after,g,sent) {
 assert.deepEqual(after.sealed_rows[1],before.sealed_rows[1]);
 const expected=structuredClone(before.sealed_rows[2]);
 expected.find(r=>r[0]===g.storage_id&&r[1]===g.event.event_id)[3]=sent;
 assert.deepEqual(after.sealed_rows[2],expected);
}
function check(row,g) {
 const initial=row.operation==='ack'?0:1;
 assert.equal(row.before.pending,initial===0);assert.deepEqual(row.before.event,g.event);
 assert.equal(disk(row.before_disk,g),initial);
 assert.equal(row.before_disk.pending,null);assert.equal(row.before_disk.actual_digest,row.before_disk.current_digest);
 assert.equal(row.exit_code,phases[row.phase]);assert(['ack','requeue'].includes(row.operation));
 assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});
 assert.deepEqual(row.key_refusals,row.operation==='ack'&&row.phase==='before_prepare'?
  [40,43,'41',null].map(value=>({value,exit_code:1,unchanged:true})):[]);
 const committed=['after_state_commit','after_finish'].includes(row.phase),target=1-initial;
 assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);
 assert.equal(disk(row.crashed_disk,g),committed?target:initial);
 unchanged(row.before_disk,row.crashed_disk,g,committed?target:initial);
 if(['before_prepare','after_finish'].includes(row.phase)) {
  assert.equal(row.crashed_disk.pending,null);assert.equal(row.crashed_disk.actual_digest,row.crashed_disk.current_digest);
 } else {
  const [previous,next]=row.crashed_disk.pending;assert.notEqual(previous,next);
  assert.equal(row.crashed_disk.current_digest,previous);assert.equal(row.crashed_disk.actual_digest,committed?next:previous);
 }
 if(row.phase==='after_prepare') {
  assert.deepEqual(row.refused,{helper_conflict:true,native_rejected:true});
  assert.equal(row.recovered,null);assert.equal(row.retry,null);assert.equal(row.native_inspect,null);
  assert.equal(row.recovered_disk,null);
  assert.deepEqual(row.final_disk,row.crashed_disk);
 } else {
  assert.equal(row.refused,null);assert.equal(row.recovered.pending,(committed?target:initial)===0);
  assert.equal(disk(row.recovered_disk,g),committed?target:initial);
  assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
  assert.equal(row.recovered_disk.pending,null);assert.equal(row.recovered_disk.current_digest,row.recovered_disk.actual_digest);
  assert.deepEqual(row.recovered.event,g.event);assert.deepEqual(row.retry.event,g.event);
  assert.equal(row.retry.pending,target===0);
  assert.equal(row.retry.result,row.operation==='ack'?(committed?'AlreadyAcked':'Acked'):!committed);
  assert.equal(disk(row.final_disk,g),target);unchanged(row.before_disk,row.final_disk,g,target);
  assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.actual_digest,row.final_disk.current_digest);
  assert.equal(row.native_inspect.own_frozen,false);assert.equal(row.native_inspect.funding_released,false);
 }
}
async function delivery(row,g) {
 signed(row.outer);signed(row.inner);assert.deepEqual(row.inner,g.event);
 const {payload:p,event_id,signature,...H}=row.outer;
 for(const key of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[key],g.event[key]);
 assert.equal(p.recipient_mailbox,g.contact.recipient_mailbox);assert.equal(p.recipient_key_id,g.contact.recipient_key_id);
 assert.equal(p.padding_mode,'bucket-1024');
 const {enc,ciphertext,...M}=p;
 const key=Buffer.alloc(32);key[31]=g.key_byte===41?22:21;
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
 const recipientKey=await suite.kem.importKey('raw',key,false);
 const ctx=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
 const plain=Buffer.from(await ctx.open(Buffer.from(ciphertext,'base64url'),jcs({header:H,encryption:M,enc})));
 const n=plain.readUInt32BE(0);assert(n<=16384&&n+4<=plain.length);assert.equal(plain.length%1024,0);
 assert(plain.subarray(n+4).every(b=>b===0));assert(jcs(g.event).equals(plain.subarray(4,n+4)));
}
async function publish(row,g) {
 assert.equal(row.operation,'publish');assert.equal(row.exit_code,85);assert.equal(row.phase,'relay_accepted_before_ack');
 assert.equal(disk(row.before_disk,g),0);assert.equal(disk(row.crashed_disk,g),0);
 unchanged(row.before_disk,row.crashed_disk,g,0);assert.equal(row.crashed_disk.pending,null);
 assert.equal(row.crashed_disk.current_digest,row.crashed_disk.actual_digest);
 assert.equal(row.marker.phase,row.phase);assert.equal(row.marker.event_id,g.event.event_id);
 assert.deepEqual(row.first_deliveries[0],row.first_deliveries[1]);assert.equal(row.first_deliveries[0].length,1);
 assert.deepEqual(row.marker.outer,row.first_deliveries[0][0].outer);
 assert.deepEqual(row.deliveries[0],row.deliveries[1]);assert.equal(row.deliveries[0].length,2);
 assert.notEqual(row.deliveries[0][0].outer.event_id,row.deliveries[0][1].outer.event_id);
 for(const entry of row.deliveries[0])await delivery(entry,g);
 assert(row.deliveries[0].some(d=>d.outer.event_id===row.marker.outer.event_id));
 assert.equal(row.recovered.pending,true);assert.deepEqual(row.recovered.event,g.event);
 assert.equal(row.retry.result,'TransportAccepted');assert.equal(row.retry.pending,false);assert.deepEqual(row.retry.event,g.event);
 assert.equal(row.repeated.result,'NoPending');assert.equal(row.repeated.pending,false);
 assert.equal(disk(row.final_disk,g),1);unchanged(row.before_disk,row.final_disk,g,1);
 assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.current_digest,row.final_disk.actual_digest);
}

const args=process.argv.slice(2),termination=args[0]==='--termination',paths=termination?args.slice(1):args;
assert.equal(paths.length,termination?4:2,'normal and reverse reports required');
const directions=new Set();let windows=0,publications=0,negatives=0,keyRefusals=0,ambiguities=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));const groups=termination?p.checkpoint_termination_controls?.dispatch:p.checkpoint_controls;
 assert.equal(groups?.length,termination?2:4,'control matrix required');
 if(termination)assert(['ABORT','ABORT_ACK'].includes(p.termination_kind));
 if(p.source===undefined) assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
    else {
     assert.equal(p.source,'electrum');
     assert.deepEqual(Object.keys(p.electrum_methods).sort(),['bitcoin','purity']);
     for(const methods of Object.values(p.electrum_methods))assert(methods.includes('blockchain.headers.subscribe'));
    }
 const direction=termination?`${p.termination_kind}/${p.reverse}`:p.reverse;assert(!directions.has(direction));directions.add(direction);
 for(const e of [p.order,p.take,p.accept])signed(e);
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(digest('Purity/Settlement/v1',p.accept.payload.settlement),p.accept.payload.agreement_id);
 assert.equal(p.accept.payload.settlement.initiator_party,p.reverse?'taker':'maker');
 const terms=p.accept.payload.settlement;
 assert.equal(terms.trade_id,p.trade_id);assert.equal(terms.order_id,p.order.event_id);assert.equal(terms.take_id,p.take.event_id);
 assert.deepEqual(terms.context,p.order.payload.context);
 assert.equal(p.order.network_context,digest('Purity/NetworkContext/v1',terms.context));
 const tag=sha(Buffer.from('Purity/Trade/v1'));
 assert.equal(p.trade_id,hash(Buffer.concat([tag,tag,Buffer.from(p.order.event_id,'hex'),Buffer.from(p.take.event_id,'hex'),Buffer.from(p.accept.nonce,'hex')])));
 const amount=BigInt(p.take.payload.fill_amount),N=BigInt(p.order.payload.price.N),D=BigInt(p.order.payload.price.D)*100000000n;
 assert.equal(amount*N%D,0n);assert.equal(p.take.payload.quote_amount,(amount*N/D).toString());
 const seen=new Set();
 for(const g of groups) {
  g.expected_transcript={order:p.order,take:p.take,accept:p.accept};
  if(termination) {
   assert.equal(g.message_type,p.termination_kind);assert.equal(p.termination.length,2);
   const entry=p.termination.find(e=>e.key_byte===g.key_byte);
   assert.deepEqual(g.event,g.message_type==='ABORT'?entry.local_abort:entry.local_abort_ack);
   g.expected_peer_abort=p.termination.find(e=>e.key_byte!==g.key_byte).local_abort;
   let a=N,b=D;while(b){[a,b]=[b,a%b];}
   g.expected_inventory={closed:false,min_fill:Number(p.order.payload.min_fill),remaining:Number(p.order.payload.amount),
    reserved:Number(amount),step:Number(D/a),trades:{[p.trade_id]:{amount:Number(amount),resolution:null,take:p.take.event_id}}};
   assert.equal(disk(entry.final_disk,g),1);signed(entry.peer_event);
   assert.deepEqual(entry.peer_event,g.message_type==='ABORT'?g.expected_peer_abort:p.termination.find(e=>e.key_byte!==g.key_byte).local_abort_ack);
   for(const field of ['funding_notice_preparations','refund_preparations','cancel_preparations',
    p.source==='electrum'?'funding_queues':'cpfp_preparations',
    'first_redeem_preparations','second_redeem_preparations'])assert.deepEqual(entry.final_cycle[field],[]);
  } else assert(['TAKE','ACCEPT','READY'].includes(g.message_type));assert([41,42].includes(g.key_byte));signed(g.event);
  const authorKey=Buffer.alloc(32);authorKey[31]=g.key_byte-40;
  assert.equal(Buffer.from(schnorr.getPublicKey(authorKey)).toString('hex'),g.event.author_pubkey);
  const id=`${g.message_type}/${g.key_byte}`;assert(!seen.has(id));seen.add(id);assert.equal(g.rows.length,9);
  assert.deepEqual(g.contact,g.key_byte===41?p.take.payload.contact:p.order.payload.contact);
  if(g.message_type==='TAKE')assert.deepEqual(g.event,p.take);
  if(g.message_type==='ACCEPT')assert.deepEqual(g.event,p.accept);
  const covered=new Set();
  for(const row of g.rows) {
   const label=`${row.operation}/${row.phase}`;assert(!covered.has(label));covered.add(label);
   if(row.operation==='publish') {await publish(row,g);publications++;
    for(const mutate of [r=>{r.marker.event_id='00'.repeat(32);},r=>{r.retry.event.nonce='00'.repeat(32);},
     r=>{r.deliveries[0][0].outer.payload.ciphertext='AAAA';}]) {
     const bad=structuredClone(row);mutate(bad);await assert.rejects(()=>publish(bad,g));negatives++;
    }
   } else {const [start,end]=row.native_window_utc;assert(start>=Number(p.order.created_at)&&start<=end&&end<Number(p.order.expires_at));check(row,g);windows++;
    keyRefusals+=row.key_refusals.length;ambiguities+=Number(row.phase==='after_prepare');
    for(const mutate of [r=>{r.exit_code=0;},r=>{r.crashed_disk.actual_digest='00'.repeat(32);},
     r=>{r.crashed_disk.sealed_rows[1][0][1]++;},r=>{r.final_disk.sealed_rows[2][0][3]=2;},
     r=>{r.before.event.nonce='00'.repeat(32);}]) {
     const bad=structuredClone(row);mutate(bad);assert.throws(()=>check(bad,g));negatives++;
    }
   }
  }
  assert.deepEqual([...covered].sort(),[...Object.keys(phases).flatMap(phase=>[`ack/${phase}`,`requeue/${phase}`]),'publish/relay_accepted_before_ack'].sort());
 }
 assert.deepEqual([...seen].sort(),termination?[`${p.termination_kind}/41`,`${p.termination_kind}/42`]:['ACCEPT/41','READY/41','READY/42','TAKE/42']);
}
if(termination)assert.deepEqual([...directions].sort(),['ABORT/false','ABORT/true','ABORT_ACK/false','ABORT_ACK/true']);
assert.equal(windows,64);assert.equal(publications,8);assert.equal(keyRefusals,32);assert.equal(ambiguities,16);assert.equal(negatives,344);
console.log(JSON.stringify({status:'passed',checkpoint_windows:windows,relay_before_ack_exits:publications,
 ambiguous_reopen_refusals:ambiguities,invalid_key_selector_refusals:keyRefusals,
 unique_signed_events:events.size,tamper_rejections:negatives}));

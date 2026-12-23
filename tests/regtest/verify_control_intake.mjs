import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex'),jcs=v=>Buffer.from(canonicalize(v));
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,jcs(v)]));};
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84},unique=new Set();
function signed(e) {
 const {event_id,signature,...body}=e;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));unique.add(event_id);
}
async function delivery(g,p) {
 const {outer,inner}=g.delivery;signed(outer);signed(inner);assert.deepEqual(inner,g.message_type==='TAKE'?p.take:p.accept);
 const contact=g.message_type==='TAKE'?p.order.payload.contact:p.take.payload.contact;
 const {payload:e,event_id,signature,...H}=outer,{enc,ciphertext,...M}=e;
 for(const f of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[f],inner[f]);
 assert.equal(e.recipient_mailbox,contact.recipient_mailbox);assert.equal(e.recipient_key_id,contact.recipient_key_id);assert.equal(e.padding_mode,'bucket-1024');
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
 const secret=Buffer.alloc(32);secret[31]=g.key_byte-20;
 const recipientKey=await suite.kem.importKey('raw',secret,false);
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
 const decode=(aad,s)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(s,'hex')));
 const states=new Map(trades.map(([id,rev,s])=>[id,decode(['state',id,rev],s)]));
 for(const state of states.values()) {
  assert.equal(state.funding_released===true,false);assert.equal(state.secret_exposure_possible===true,false);
  for(const key of ['frozen_funding','initiator_secret','local_swap_secret','secret_exposure_record'])assert.equal(state[key],undefined);
 }
 for(const [trade,id,s,sent] of outbox) {assert([0,1].includes(sent));const a=decode(['action',trade,id],s);assert.equal(a.event.event_id,id);assert.equal(a.type,a.event.message_type);signed(a.event);}
 return states;
}
function check(row,g,p) {
 const before=open(row.before_disk,g),crashed=open(row.crashed_disk,g),final=open(row.final_disk,g);
 assert.equal(row.before.event,null);assert.equal(row.before_disk.pending,null);assert.equal(row.before_disk.current_digest,row.before_disk.actual_digest);
 assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);assert.equal(row.exit_code,phases[row.phase]);
 assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:row.ordinal}});
 const committed=['after_state_commit','after_finish'].includes(row.phase),stored=row.ordinal===2||committed;
 for(const s of [row.crashed_disk,row.final_disk])assert.deepEqual(s.sealed_rows[2],row.before_disk.sealed_rows[2]);
 if(!committed&&row.ordinal===1)assert.deepEqual(row.crashed_disk.sealed_rows.slice(1),row.before_disk.sealed_rows.slice(1));
 if(['before_prepare','after_finish'].includes(row.phase)) {
  assert.equal(row.crashed_disk.pending,null);assert.equal(row.crashed_disk.current_digest,row.crashed_disk.actual_digest);
 } else {
  const [a,b]=row.crashed_disk.pending;assert.notEqual(a,b);assert.equal(a,row.crashed_disk.current_digest);assert.equal(row.crashed_disk.actual_digest,committed?b:a);
 }
 const inspect=(states,disk,hasEvent,hasDraft)=> {
  for(const old of row.before_disk.sealed_rows[1])if(old[0]!==g.storage_id)assert.deepEqual(disk.sealed_rows[1].find(r=>r[0]===old[0]),old);
  const original=before.get(g.storage_id),state=states.get(g.storage_id);
  if(g.message_type==='TAKE') {
   assert.equal(original,undefined);assert.equal(states.get(p.order.event_id),undefined);
   assert.deepEqual(state,hasEvent?{kind:'order_inbox_v1',order:p.order,takes:{[p.take.event_id]:p.take}}:undefined);
   assert.equal(states.size,Number(hasEvent));
   if(hasEvent)assert.equal(disk.sealed_rows[1].find(r=>r[0]===g.storage_id)[1],1);
  } else {
   assert(original);assert.equal(original.accept,undefined);
   assert.deepEqual(state,hasEvent?{...original,accept:p.accept}:original);
   assert.equal(disk.sealed_rows[1].find(r=>r[0]===g.storage_id)[1],row.before_disk.sealed_rows[1].find(r=>r[0]===g.storage_id)[1]+Number(hasEvent));
   assert.equal(states.size,before.size+Number(hasDraft));
   assert.deepEqual(states.get(p.trade_id),hasDraft?{signed_agreement_transcript:{version:'1',verified_at_utc:p.accept.created_at,
    future_tolerance_seconds:'0',order:p.order,take:p.take,accept:p.accept}}:undefined);
   if(hasDraft)assert.equal(disk.sealed_rows[1].find(r=>r[0]===p.trade_id)[1],1);
  }
 };
 inspect(crashed,row.crashed_disk,stored,g.message_type==='ACCEPT'&&row.ordinal===2&&committed);
 if(row.phase==='after_prepare') {
  assert.deepEqual(row.refused,{helper_conflict:true,native_rejected:true});assert.deepEqual(row.final_disk,row.crashed_disk);
  for(const f of ['recovered','recovered_disk','retry','native_inspect'])assert.equal(row[f],null);
 } else {
  const recovered=open(row.recovered_disk,g);assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
  assert.equal(row.recovered_disk.pending,null);assert.equal(row.recovered_disk.actual_digest,row.recovered_disk.current_digest);
  assert.deepEqual(row.recovered.event,stored?g.delivery.inner:null);assert.deepEqual(row.retry.event,g.delivery.inner);
  assert.equal(row.retry.pending_count,g.message_type==='TAKE'?0:row.before.pending_count);
  inspect(final,row.final_disk,true,g.message_type==='ACCEPT');
  assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.actual_digest,row.final_disk.current_digest);
  assert.equal(row.native_inspect.own_frozen,false);assert.equal(row.native_inspect.funding_released,false);
  assert.deepEqual(recovered.get(g.storage_id),crashed.get(g.storage_id));
 }
}
function checkPoll(row,g,p) {
 const before=open(row.before_disk,g),crashed=open(row.crashed_disk,g),final=open(row.final_disk,g);
 assert.equal(row.before.event,null);assert.equal(row.before_disk.pending,null);assert.equal(row.before_disk.current_digest,row.before_disk.actual_digest);
 assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);assert.equal(row.exit_code,phases[row.phase]);
 assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:row.ordinal}});
 const committed=['after_state_commit','after_finish'].includes(row.phase),stage=row.ordinal-1+Number(committed);
 const contact=g.message_type==='TAKE'?p.order.payload.contact:p.take.payload.contact;
 const source=digest('Purity/LocalRelayInbox/v1',{relay_url:g.command.relay_url,recipient_mailbox:contact.recipient_mailbox});
 assert.equal(g.command.expected_cursor,g.delivery.cursor);assert.equal(typeof g.command.boundary_cursor,'string');assert(g.command.boundary_cursor.length>0);
 const inspect=(states,disk,n)=> {
  for(const old of row.before_disk.sealed_rows[1])if(old[0]!==g.storage_id)assert.deepEqual(disk.sealed_rows[1].find(r=>r[0]===old[0]),old);
  let expected;
  if(g.message_type==='TAKE') {
   assert.equal(before.get(g.storage_id),undefined);assert.equal(states.get(p.order.event_id),undefined);
   expected=n?{kind:'order_inbox_v1',order:p.order,takes:n>=2?{[p.take.event_id]:p.take}:{}}:undefined;
   assert.equal(states.size,Number(n>=1));
  } else {
   const original=before.get(g.storage_id);assert(original);assert.equal(original.accept,undefined);
   expected=n>=1?{...original,accept:p.accept}:original;
   assert.equal(states.size,before.size+Number(n>=2));
   assert.deepEqual(states.get(p.trade_id),n>=2?{signed_agreement_transcript:{version:'1',verified_at_utc:p.accept.created_at,
    future_tolerance_seconds:'0',order:p.order,take:p.take,accept:p.accept}}:undefined);
   if(n>=2)assert.equal(disk.sealed_rows[1].find(r=>r[0]===p.trade_id)[1],1);
  }
  if(n>=3)expected.relay_inbox_cursors={[source]:n>=4?g.command.boundary_cursor:g.command.expected_cursor};
  assert.deepEqual(states.get(g.storage_id),expected);
  if(expected)assert.equal(disk.sealed_rows[1].find(r=>r[0]===g.storage_id)[1],g.message_type==='TAKE'?n:
   row.before_disk.sealed_rows[1].find(r=>r[0]===g.storage_id)[1]+Number(n>=1)+Number(n>=3)+Number(n>=4));
  assert.deepEqual(disk.sealed_rows[2],row.before_disk.sealed_rows[2]);
 };
 inspect(crashed,row.crashed_disk,stage);
 if(['before_prepare','after_finish'].includes(row.phase)) {
  assert.equal(row.crashed_disk.pending,null);assert.equal(row.crashed_disk.current_digest,row.crashed_disk.actual_digest);
 } else {
  const [a,b]=row.crashed_disk.pending;assert.notEqual(a,b);assert.equal(a,row.crashed_disk.current_digest);assert.equal(row.crashed_disk.actual_digest,committed?b:a);
 }
 if(row.phase==='after_prepare') {
  assert.deepEqual(row.refused,{helper_conflict:true,native_rejected:true});assert.deepEqual(row.final_disk,row.crashed_disk);
  for(const f of ['recovered','recovered_disk','retry','native_inspect','repeat_poll'])assert(row[f]==null);
 } else {
  const recovered=open(row.recovered_disk,g);inspect(recovered,row.recovered_disk,stage);
  assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
  assert.equal(row.recovered_disk.pending,null);assert.equal(row.recovered_disk.actual_digest,row.recovered_disk.current_digest);
  assert.deepEqual(row.recovered.event,stage>=(g.message_type==='TAKE'?2:1)?g.delivery.inner:null);
  assert.deepEqual(row.retry.event,g.delivery.inner);assert.deepEqual(row.repeat_poll.event,g.delivery.inner);
  const received=Number(stage<3),changed=Number(stage<(g.message_type==='TAKE'?2:1));
  assert.deepEqual(row.retry.poll_report,{received,changed,duplicates:received-changed,rejected:0,cursor_reset:false});
  assert.deepEqual(row.repeat_poll.poll_report,{received:0,changed:0,duplicates:0,rejected:0,cursor_reset:false});
  assert.equal(row.retry.pending_count,g.message_type==='TAKE'?0:row.before.pending_count);
  inspect(final,row.final_disk,4);assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.actual_digest,row.final_disk.current_digest);
  assert.equal(row.native_inspect.own_frozen,false);assert.equal(row.native_inspect.funding_released,false);
 }
}
function checkEmpty(row,g,p) {
 const before=open(row.before_disk,g),crashed=open(row.crashed_disk,g),final=open(row.final_disk,g);
 const contact=g.message_type==='TAKE'?p.order.payload.contact:p.take.payload.contact;
 const source=digest('Purity/LocalRelayInbox/v1',{relay_url:g.command.relay_url,recipient_mailbox:contact.recipient_mailbox});
 assert.equal(g.command.expected_cursor,g.delivery.cursor);assert.notEqual(g.command.expected_cursor,g.command.boundary_cursor);
 const original=before.get(g.storage_id);assert(original);assert.deepEqual(original.relay_inbox_cursors,{[source]:g.delivery.cursor});
 if(g.message_type==='TAKE') {
  assert.deepEqual(original,{kind:'order_inbox_v1',order:p.order,takes:{[p.take.event_id]:p.take},relay_inbox_cursors:{[source]:g.delivery.cursor}});
  assert.equal(before.size,1);assert.equal(row.before_disk.sealed_rows[2].length,0);
 } else {
  const proposal=structuredClone(p.take.payload);for(const key of ['order_id','base_amount','quote_amount'])delete proposal[key];
  assert.deepEqual(original,{kind:'local_take_v1',intent_id:g.command.intent_id,order:p.order,proposal,take:p.take,take_id:p.take.event_id,
   accept:p.accept,relay_inbox_cursors:{[source]:g.delivery.cursor}});
  assert.equal(before.size,2);assert.equal(row.before_disk.sealed_rows[2].length,1);
  assert.deepEqual(before.get(p.trade_id),{signed_agreement_transcript:{version:'1',verified_at_utc:p.accept.created_at,
   future_tolerance_seconds:'0',order:p.order,take:p.take,accept:p.accept}});
 }
 assert.deepEqual(row.before.event,g.delivery.inner);assert.equal(row.ordinal,1);
 assert.equal(row.before_disk.pending,null);assert.equal(row.before_disk.current_digest,row.before_disk.actual_digest);
 assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);assert.equal(row.exit_code,phases[row.phase]);
 assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});
 const committed=['after_state_commit','after_finish'].includes(row.phase);
 const inspect=(states,disk,updated)=> {
  assert.equal(states.size,before.size);assert.deepEqual(disk.sealed_rows[2],row.before_disk.sealed_rows[2]);
  for(const old of row.before_disk.sealed_rows[1])if(old[0]!==g.storage_id)assert.deepEqual(disk.sealed_rows[1].find(r=>r[0]===old[0]),old);
  const expected=structuredClone(original);if(updated)expected.relay_inbox_cursors[source]=g.command.boundary_cursor;
  assert.deepEqual(states.get(g.storage_id),expected);
  assert.equal(disk.sealed_rows[1].find(r=>r[0]===g.storage_id)[1],row.before_disk.sealed_rows[1].find(r=>r[0]===g.storage_id)[1]+Number(updated));
 };
 inspect(crashed,row.crashed_disk,committed);
 if(['before_prepare','after_finish'].includes(row.phase)) {
  assert.equal(row.crashed_disk.pending,null);assert.equal(row.crashed_disk.current_digest,row.crashed_disk.actual_digest);
 } else {
  const [a,b]=row.crashed_disk.pending;assert.notEqual(a,b);assert.equal(a,row.crashed_disk.current_digest);assert.equal(row.crashed_disk.actual_digest,committed?b:a);
 }
 if(row.phase==='after_prepare') {
  assert.deepEqual(row.refused,{helper_conflict:true,native_rejected:true});assert.deepEqual(row.final_disk,row.crashed_disk);
  for(const f of ['recovered','recovered_disk','retry','native_inspect','repeat_poll'])assert(row[f]==null);
 } else {
  const recovered=open(row.recovered_disk,g);inspect(recovered,row.recovered_disk,committed);
  assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
  assert.equal(row.recovered_disk.pending,null);assert.equal(row.recovered_disk.actual_digest,row.recovered_disk.current_digest);
  for(const result of [row.recovered,row.retry,row.repeat_poll])assert.deepEqual(result.event,g.delivery.inner);
  for(const result of [row.retry,row.repeat_poll]) {
   assert.deepEqual(result.poll_report,{received:0,changed:0,duplicates:0,rejected:0,cursor_reset:false});
   assert.equal(result.pending_count,row.before.pending_count);
  }
  inspect(final,row.final_disk,true);assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.actual_digest,row.final_disk.current_digest);
  assert.equal(row.native_inspect.own_frozen,false);assert.equal(row.native_inspect.funding_released,false);
 }
}
function checkPagination(g,p) {
 const labels=['A:first','A:second','A:duplicate','A:boundary','A:late','A:late-boundary','B:first','B:boundary',
  'B:second','B:late','B:final-boundary','A:restart-first','A:restart-second','A:restart-late','A:restart-boundary','B:offline'];
 const indices={'A:first':0,'A:second':1,'A:duplicate':2,'A:late':3,'B:first':0,'B:second':1,'B:late':3,
  'A:restart-first':0,'A:restart-second':1,'A:restart-late':3};
 assert.deepEqual(g.steps.map(r=>r.label),labels);assert.equal(g.messages.length,4);assert.equal(g.relay_urls.length,2);
 assert.equal(g.contact.owner_pubkey,g.message_type==='TAKE'?p.order.author_pubkey:p.take.author_pubkey);
 assert.deepEqual(g.contact,g.message_type==='TAKE'?p.order.payload.contact:p.take.payload.contact);
 assert.equal(g.restored_baseline_cache,true);assert.equal(new Set(g.messages.map(m=>m.outer.event_id)).size,4);
 const first=open(g.steps[0].before_disk,g),expected=new Map(first),revisions=new Map(g.steps[0].before_disk.sealed_rows[1].map(([id,r])=>[id,r]));
 if(g.message_type==='TAKE') {
  assert.equal(first.size,0);assert.equal(g.steps[0].before_disk.sealed_rows[2].length,0);assert.equal(g.creator_commands.length,2);assert.equal(new Set(g.messages.map(m=>m.inner.event_id)).size,3);
  for(const [i,c] of g.creator_commands.entries()) {
   assert.equal(c.command.operation,'take');assert.equal(c.command.intent_id,(i===0?'22':'33').repeat(32));
   assert.deepEqual(c.event,g.messages[i===0?1:3].inner);
  }
 } else {
  const proposal=structuredClone(p.take.payload);for(const key of ['order_id','base_amount','quote_amount'])delete proposal[key];
  assert.equal(first.size,1);assert.equal(g.steps[0].before_disk.sealed_rows[2].length,1);
  assert.deepEqual(g.steps[0].before_disk.sealed_rows[2][0].slice(0,2),[g.storage_id,p.take.event_id]);
  assert.equal(g.steps[0].before_disk.sealed_rows[2][0][3],1);assert.deepEqual(first.get(g.storage_id),{kind:'local_take_v1',intent_id:'11'.repeat(32),order:p.order,
   proposal,take:p.take,take_id:p.take.event_id});assert.equal(g.creator_commands.length,0);
 }
 let previous;
 for(const row of g.steps) {
  const before=open(row.before_disk,g),after=open(row.after_disk,g);assert.deepEqual(before,expected);
  for(const disk of [row.before_disk,row.after_disk]) {assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);}
  if(previous)assert.deepEqual(row.before_disk,previous);
  assert.equal(row.after_disk.writer_epoch,row.before_disk.writer_epoch+1);
  assert.deepEqual(row.after_disk.sealed_rows[2],row.before_disk.sealed_rows[2]);
  const [start,end]=row.native_window_utc;assert(start>=Number(p.order.created_at)&&start<=end&&end<Number(p.order.expires_at));
  const a=row.label.startsWith('A:'),url=g.relay_urls[a?0:1];assert.equal(row.relay_url,url);
  const source=digest('Purity/LocalRelayInbox/v1',{relay_url:url,recipient_mailbox:g.contact.recipient_mailbox});
  if(row.label==='B:offline') {
   assert.equal(row.transport_unavailable,true);assert.equal(row.output,undefined);assert.equal(row.wire_page,undefined);
   assert.deepEqual(row.after_disk.sealed_rows.slice(1),row.before_disk.sealed_rows.slice(1));
  } else {
   const page=row.wire_page,index=indices[row.label],hasMessage=index!==undefined;
   assert.equal(page.messages.length,Number(hasMessage));assert.equal(page.cursor_reset,row.label==='A:restart-first');
   assert.equal(page.after_cursor,expected.get(g.storage_id)?.relay_inbox_cursors?.[source]??null);
   if(hasMessage) {
    const {cursor,...wire}=page.messages[0];assert.deepEqual(wire,g.messages[index]);assert.equal(typeof cursor,'string');assert(cursor.length>0);
   }
   const sibling={'A:second':0,'A:duplicate':0,'A:boundary':0,'A:late-boundary':4,'B:boundary':6,'B:late':8,
    'B:final-boundary':8,'A:restart-second':11,'A:restart-late':11,'A:restart-boundary':11}[row.label];
   if(sibling!==undefined)assert.equal(page.boundary_cursor,g.steps[sibling].wire_page.boundary_cursor);
   if(row.label==='A:late')assert.notEqual(page.boundary_cursor,g.steps[0].wire_page.boundary_cursor);
   if(row.label==='B:second')assert.notEqual(page.boundary_cursor,g.steps[6].wire_page.boundary_cursor);
   if(row.label==='A:restart-first')assert.notEqual(page.boundary_cursor,g.steps[4].wire_page.boundary_cursor);
   let state=structuredClone(expected.get(g.storage_id)),delta=0,changed=0;
   if(!state) {state={kind:'order_inbox_v1',order:p.order,takes:{}};delta++;}
   if(hasMessage) {
    const inner=g.messages[index].inner;
    if(g.message_type==='TAKE') {
     if(!state.takes[inner.event_id]) {state.takes[inner.event_id]=inner;changed=1;delta++;}
    } else if(!state.accept) {
     state.accept=inner;changed=1;delta++;
     expected.set(p.trade_id,{signed_agreement_transcript:{version:'1',verified_at_utc:p.accept.created_at,future_tolerance_seconds:'0',
      order:p.order,take:p.take,accept:p.accept}});revisions.set(p.trade_id,1);
    }
   }
   const next=hasMessage?page.messages[0].cursor:page.boundary_cursor;
   if(state.relay_inbox_cursors?.[source]!==next) {
    state.relay_inbox_cursors={...state.relay_inbox_cursors,[source]:next};delta++;
   }
   expected.set(g.storage_id,state);revisions.set(g.storage_id,(revisions.get(g.storage_id)??0)+delta);
   assert.deepEqual(row.output.poll_report,{received:Number(hasMessage),changed,duplicates:Number(hasMessage)-changed,rejected:0,cursor_reset:page.cursor_reset});
   assert.deepEqual(row.output.event,g.messages[0].inner);assert.equal(row.output.storage_id,g.storage_id);
   assert.equal(row.output.pending_count,0);assert.equal(row.output.draft_present,g.message_type==='ACCEPT');
   assert.equal(row.output.own_frozen,false);assert.equal(row.output.funding_released,false);
  }
  assert.deepEqual(after,expected);assert.deepEqual(new Map(row.after_disk.sealed_rows[1].map(([id,r])=>[id,r])),revisions);
  for(const old of row.before_disk.sealed_rows[1])if(old[0]!==g.storage_id)assert.deepEqual(row.after_disk.sealed_rows[1].find(r=>r[0]===old[0]),old);
  previous=row.after_disk;
 }
 assert.equal(Object.keys(expected.get(g.storage_id).relay_inbox_cursors).length,2);
 if(g.message_type==='TAKE') {assert.equal(Object.keys(expected.get(g.storage_id).takes).length,3);assert.equal(expected.has(p.order.event_id),false);}
}
const pagination=process.argv[2]==='--relay-pagination';
const empty=process.argv[2]==='--relay-empty';
const polling=empty||pagination||process.argv[2]==='--relay-poll';
const paths=process.argv.slice(polling?3:2);assert.equal(paths.length,2);
const directions=new Set();let windows=0,ambiguities=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));const matrix=pagination?p.relay_pagination:empty?p.checkpoint_empty_inbox:polling?p.checkpoint_inbox:p.checkpoint_intake;assert.equal(matrix?.length,2,'intake matrix required');
 if(p.source===undefined) assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
    else {
     assert.equal(p.source,'electrum');
     assert.deepEqual(Object.keys(p.electrum_methods).sort(),['bitcoin','purity']);
     for(const methods of Object.values(p.electrum_methods))assert(methods.includes('blockchain.headers.subscribe'));
    }assert(!directions.has(p.reverse));directions.add(p.reverse);
 for(const event of [p.order,p.take,p.accept,...p.ready.map(r=>r.final.ready_event)])signed(event);
 assert.equal(p.trade_id,p.accept.payload.trade_id);assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',p.accept.payload.settlement));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 const tag=sha(Buffer.from('Purity/Trade/v1'));
 assert.equal(p.trade_id,hash(Buffer.concat([tag,tag,Buffer.from(p.order.event_id,'hex'),Buffer.from(p.take.event_id,'hex'),Buffer.from(p.accept.nonce,'hex')])));
 const ids=new Set();
 for(const g of matrix) {
  assert.deepEqual(g.order,p.order);const id=`${g.message_type}/${g.key_byte}`;assert(!ids.has(id));ids.add(id);await delivery(g,p);
  if(pagination) {
   const body=g.message_type==='TAKE'?{order_id:p.order.event_id}:{order_id:p.order.event_id,intent_id:'11'.repeat(32)};
   assert.equal(g.storage_id,digest(g.message_type==='TAKE'?'Purity/LocalOrderInbox/v1':'Purity/LocalTake/v1',body));
   for(const item of g.messages) {
    assert.deepEqual(item.inner.payload,g.message_type==='TAKE'?p.take.payload:p.accept.payload);
    assert.equal(item.inner.author_pubkey,g.message_type==='TAKE'?p.take.author_pubkey:p.accept.author_pubkey);
    await delivery({...g,delivery:item},{...p,...(g.message_type==='TAKE'?{take:item.inner}:{accept:item.inner})});
   }
   checkPagination(g,p);windows+=g.steps.length;
   for(let i=0;i<g.steps.length;i++)for(const mutate of [r=>{r.label='invalid';},r=>{r.after_disk.actual_digest='00'.repeat(32);},
    r=>{r.after_disk.writer_epoch++;},r=>{r.before_disk.current_digest='00'.repeat(32);},r=>{r.after_disk.sealed_rows[0]++;}]) {
    const bad=structuredClone(g);mutate(bad.steps[i]);assert.throws(()=>checkPagination(bad,p));negatives++;
   }
   continue;
  }
  const count=empty?1:polling?3:g.message_type==='TAKE'?1:2,labels=new Set();assert.equal(g.rows.length,count*4);
  const body=g.message_type==='TAKE'?{order_id:p.order.event_id}:{order_id:p.order.event_id,intent_id:g.command.intent_id};
  assert.equal(g.storage_id,digest(g.message_type==='TAKE'?'Purity/LocalOrderInbox/v1':'Purity/LocalTake/v1',body));
  for(const row of g.rows) {
   const label=`${row.ordinal}/${row.phase}`;assert(!labels.has(label));labels.add(label);
   const [a,b]=row.native_window_utc;assert(a>=Number(p.order.created_at)&&a<=b&&b<Number(p.order.expires_at));
   (empty?checkEmpty:polling?checkPoll:check)(row,g,p);windows++;ambiguities+=Number(row.phase==='after_prepare');
   for(const mutate of [r=>{r.exit_code=0;},r=>{r.marker.ordinal=empty?2:polling?4:3;},r=>{r.crashed_disk.actual_digest='00'.repeat(32);},r=>{r.final_disk.sealed_rows[0]++;},r=>{r.before.event={};}]) {
    const bad=structuredClone(row);mutate(bad);assert.throws(()=>(empty?checkEmpty:polling?checkPoll:check)(bad,g,p));negatives++;
   }
  }
  assert.deepEqual([...labels].sort(),Array.from({length:count},(_,i)=>Object.keys(phases).map(phase=>`${i+1}/${phase}`)).flat().sort());
 }
 assert.deepEqual([...ids].sort(),['ACCEPT/42','TAKE/41']);
}
assert.equal(windows,pagination?64:empty?16:polling?48:24);assert.equal(ambiguities,pagination?0:empty?4:polling?12:6);assert.equal(negatives,pagination?320:empty?80:polling?240:120);
console.log(JSON.stringify({status:'passed',...(pagination?{relay_pagination_steps:windows}:empty?{empty_inbox_checkpoint_windows:windows}:polling?{relay_poll_checkpoint_windows:windows}:{intake_checkpoint_windows:windows}),ambiguous_reopen_refusals:ambiguities,
 unique_signed_events:unique.size,tamper_rejections:negatives}));

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';

const sha=b=>createHash('sha256').update(b).digest();
const hash=b=>sha(b).toString('hex');
const jcs=v=>Buffer.from(canonicalize(v));
const tagged=(tag,b)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,b]));};
const digest=(tag,v)=>tagged(tag,jcs(v));
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const unique=new Set();
function signed(event) {
 const {event_id,signature,...body}=event;
 assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
 unique.add(event_id);
}
function visit(v) {
 if(v===null||typeof v!=='object')return;
 if(v.signature!==undefined&&v.event_id!==undefined)signed(v);
 for(const child of Object.values(v))visit(child);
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
  for(const name of ['frozen_funding','initiator_secret','local_swap_secret','secret_exposure_record'])assert.equal(state[name],undefined);
 }
 const actions=outbox.map(([trade,id,sealed,sent])=>{
  const action=decode(['action',trade,id],sealed);assert([0,1].includes(sent));
  assert(['TAKE','ACCEPT','READY','ABORT','ABORT_ACK'].includes(action.type));assert.equal(action.event.event_id,id);assert.equal(action.event.message_type,action.type);signed(action.event);
  return {trade,id,sent,...action};
 });
 const target=states.get(g.storage_id);
 const event=g.message_type==='TAKE'?target?.take:g.message_type==='ACCEPT'?target?.accepted?.[g.command.take_id]:target?.[g.message_type==='ABORT'?'local_abort_event':g.message_type==='ABORT_ACK'?'local_abort_ack_event':'ready_event'];
 if(event) {
  const rows=actions.filter(a=>a.trade===g.storage_id&&a.id===event.event_id);assert.equal(rows.length,1);assert.equal(rows[0].sent,0);
 }
 return {states,actions,target,event:event??null};
}
function validateEvent(event,g,p) {
 signed(event);assert.equal(event.message_type,g.message_type);assert.equal(event.network_context,p.order.network_context);
 const key=Buffer.alloc(32);key[31]=g.key_byte-40;assert.equal(event.author_pubkey,Buffer.from(schnorr.getPublicKey(key)).toString('hex'));
 if(g.message_type==='TAKE')assert.deepEqual(event.payload,p.take.payload);
 else if(g.message_type==='ACCEPT') {
  const {trade_id,...body}=event.payload.settlement;
  const {trade_id:baselineTrade,...expected}=p.accept.payload.settlement;
  assert.deepEqual(body,expected);assert.equal(event.payload.take_id,p.take.event_id);assert.equal(event.payload.order_id,p.order.event_id);
  assert.equal(event.payload.trade_id,trade_id);assert.equal(event.payload.fill_amount,p.take.payload.fill_amount);
  assert.deepEqual(event.payload.price,p.order.payload.price);assert.equal(event.payload.reservation_deadline,String(g.command.reservation_deadline));
  assert.equal(event.payload.agreement_id,digest('Purity/Settlement/v1',event.payload.settlement));
  assert.equal(trade_id,tagged('Purity/Trade/v1',Buffer.concat([Buffer.from(p.order.event_id,'hex'),Buffer.from(p.take.event_id,'hex'),Buffer.from(event.nonce,'hex')])));
 } else if(['ABORT','ABORT_ACK'].includes(g.message_type)) {
  assert.equal(event.payload.trade_id,p.trade_id);assert.equal(event.payload.agreement_id,p.accept.payload.agreement_id);
  assert.equal(Number(event.expires_at)-Number(event.created_at),g.command.lifetime_seconds);
  if(g.message_type==='ABORT')assert.deepEqual(event.payload,{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,
   phase:g.command.phase,reason_code:g.command.reason_code,known_transactions:[]});
  else {assert.deepEqual(event.payload.stopped_actions,[]);assert.equal(event.payload.abort_id,open(g.rows[0].before_disk,g).target.peer_abort_event_id);}
 } else {
  assert.equal(event.payload.trade_id,p.trade_id);assert.equal(event.payload.agreement_id,p.accept.payload.agreement_id);
  assert.equal(event.payload.sender_role,(g.key_byte===41)===(p.reverse===false)?'Initiator':'Participant');
 }
}
function check(row,g,p) {
 const before=open(row.before_disk,g),crashed=open(row.crashed_disk,g),final=open(row.final_disk,g);
 assert.equal(row.before.event,null);assert.equal(before.event,null);
 if(['ABORT','ABORT_ACK'].includes(g.message_type)) {
  assert.equal(g.storage_id,p.trade_id);assert.equal(g.command.trade_id,p.trade_id);
  const s=before.target;
  assert.equal(s.ready_sent,true);assert.equal(s.watch_installed,true);
  for(const name of ['order','take','accept'])assert.deepEqual(s.signed_agreement_transcript[name],p[name]);
  const own=p.ready.find(e=>e.final.ready_event.author_pubkey===(g.key_byte===41?p.order.author_pubkey:p.take.author_pubkey)).final.ready_event;
  const peer=p.ready.find(e=>e.final.ready_event.author_pubkey!==own.author_pubkey).final.ready_event;
  assert.deepEqual(s.ready_event,own);assert.equal(s.ready_event_id,own.event_id);
  assert.deepEqual(s.peer_ready_event,peer);assert.equal(s.peer_ready_event_id,peer.event_id);
  assert.equal(s.watch_plan.agreement_id,p.accept.payload.agreement_id);
  for(const leg of ['first','second']) {
   const terms=p.accept.payload.settlement;
   assert.equal(s.watch_plan[leg].chain_profile,terms[leg].chain_profile);
   assert.equal(s.watch_plan[leg].script_pubkey,`0020${hash(htlcScript(terms[leg],terms.secret_hash))}`);
  }
  if(g.message_type==='ABORT_ACK') {
   assert.deepEqual(s.local_abort_event,p.termination.find(e=>e.key_byte===g.key_byte).local_abort);
   assert.deepEqual(s.peer_abort_event,p.termination.find(e=>e.key_byte!==g.key_byte).local_abort);
   assert.equal(s.peer_abort_event_id,s.peer_abort_event.event_id);assert.equal(s.local_abort_event_id,s.local_abort_event.event_id);
  }
  const maker=before.states.get(p.order.event_id);
  if(maker) {
   let a=BigInt(p.order.payload.price.N),b=BigInt(p.order.payload.price.D)*100000000n;while(b){[a,b]=[b,a%b];}
   assert.deepEqual(maker.inventory,{closed:false,min_fill:Number(p.order.payload.min_fill),remaining:Number(p.order.payload.amount),
    reserved:Number(p.take.payload.fill_amount),step:Number(BigInt(p.order.payload.price.D)*100000000n/a),
    trades:{[p.trade_id]:{amount:Number(p.take.payload.fill_amount),resolution:null,take:p.take.event_id}}});
  }
 }
 assert.equal(row.before_disk.pending,null);assert.equal(row.before_disk.current_digest,row.before_disk.actual_digest);
 assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);
 assert.equal(row.exit_code,phases[row.phase]);assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:row.ordinal}});
 const committed=['after_state_commit','after_finish'].includes(row.phase);
 assert.equal(Boolean(crashed.event),row.ordinal===2||committed);
 if(row.ordinal===1&&!committed)assert.deepEqual(row.crashed_disk.sealed_rows.slice(1),row.before_disk.sealed_rows.slice(1));
 for(const old of row.before_disk.sealed_rows[1]) {
  if(old[0]===g.storage_id)continue;
  assert.deepEqual(row.crashed_disk.sealed_rows[1].find(r=>r[0]===old[0]),old);
 }
 for(const old of row.before_disk.sealed_rows[2])assert.deepEqual(row.crashed_disk.sealed_rows[2].find(r=>r[0]===old[0]&&r[1]===old[1]),old);
 if(['before_prepare','after_finish'].includes(row.phase)) {
  assert.equal(row.crashed_disk.pending,null);assert.equal(row.crashed_disk.current_digest,row.crashed_disk.actual_digest);
 } else {
  const [previous,next]=row.crashed_disk.pending;assert.notEqual(previous,next);
  assert.equal(previous,row.crashed_disk.current_digest);assert.equal(row.crashed_disk.actual_digest,committed?next:previous);
 }
 const inspect=(view,snapshot)=> {
  for(const old of row.before_disk.sealed_rows[1]) {
   if(old[0]!==g.storage_id)assert.deepEqual(snapshot.sealed_rows[1].find(r=>r[0]===old[0]),old);
  }
  for(const old of row.before_disk.sealed_rows[2])assert.deepEqual(snapshot.sealed_rows[2].find(r=>r[0]===old[0]&&r[1]===old[1]),old);
  if(view.event) {
   validateEvent(view.event,g,p);
   const current=snapshot.sealed_rows[1].find(r=>r[0]===g.storage_id);
   const prior=row.before_disk.sealed_rows[1].find(r=>r[0]===g.storage_id);
   assert.equal(current[1],(prior?.[1]??0)+1);
   if(g.message_type==='ACCEPT') {
    const scaled=BigInt(p.order.payload.price.D)*100000000n;
    let a=BigInt(p.order.payload.price.N),b=scaled;while(b){[a,b]=[b,a%b];}
    assert.deepEqual(view.target,{kind:'maker_order_v1',order_id:p.order.event_id,
     accepted:{[p.take.event_id]:view.event},takes:{[p.take.event_id]:p.take},
     inventory:{closed:false,min_fill:Number(p.order.payload.min_fill),remaining:Number(p.order.payload.amount),
      reserved:Number(p.take.payload.fill_amount),step:Number(scaled/a),
      trades:{[view.event.payload.trade_id]:{amount:Number(p.take.payload.fill_amount),resolution:null,take:p.take.event_id}}}});
    const draft=view.states.get(view.event.payload.trade_id);
    if(draft) {
     assert.deepEqual(draft.signed_agreement_transcript,{version:'1',verified_at_utc:view.event.created_at,
      future_tolerance_seconds:'0',order:p.order,take:p.take,accept:view.event});
     assert.equal(snapshot.sealed_rows[1].find(r=>r[0]===view.event.payload.trade_id)[1],1);
    }
   } else if(g.message_type==='TAKE') {
    assert.equal(g.storage_id,digest('Purity/LocalTake/v1',{order_id:p.order.event_id,intent_id:g.command.intent_id}));
    const proposal=structuredClone(p.take.payload);for(const key of ['order_id','base_amount','quote_amount'])delete proposal[key];
    assert.deepEqual(view.target,{kind:'local_take_v1',intent_id:g.command.intent_id,order:p.order,proposal,take:view.event,take_id:view.event.event_id});
   } else if(['ABORT','ABORT_ACK'].includes(g.message_type)) {
    const field=g.message_type==='ABORT'?'local_abort_event':'local_abort_ack_event';
    assert.deepEqual(view.target,{...before.target,[field]:view.event,[`${field}_id`]:view.event.event_id});
    assert.equal(view.target.ready_sent,true);assert.equal(view.target.watch_installed,true);
    for(const name of ['order','take','accept'])assert.deepEqual(view.target.signed_agreement_transcript[name],p[name]);
    assert.equal(view.target.watch_plan.agreement_id,p.accept.payload.agreement_id);
    if(g.message_type==='ABORT_ACK')assert.deepEqual(view.target.peer_abort_event,p.termination.find(e=>e.key_byte!==g.key_byte).local_abort);
   } else {
    const s=view.target,terms=p.accept.payload.settlement;
    assert.equal(s.ready_sent,true);assert.equal(s.watch_installed,true);assert.equal(s.ready_event_id,view.event.event_id);
    for(const name of ['order','take','accept'])assert.deepEqual(s.signed_agreement_transcript[name],p[name]);
    assert.equal(s.watch_plan.agreement_id,p.accept.payload.agreement_id);
    for(const leg of ['first','second']) {
     assert.equal(s.watch_plan[leg].chain_profile,terms[leg].chain_profile);
     assert.equal(s.watch_plan[leg].script_pubkey,`0020${hash(htlcScript(terms[leg],terms.secret_hash))}`);
    }
    const original={...s};for(const field of ['ready_sent','watch_installed','ready_event_id','ready_event','watch_plan'])delete original[field];
    assert.deepEqual(original,before.target);
   }
  }
  const additions=snapshot.sealed_rows[2].filter(r=>!row.before_disk.sealed_rows[2].some(old=>old[0]===r[0]&&old[1]===r[1]));
  assert.equal(additions.length,view.event?1:0);
  const addedStates=snapshot.sealed_rows[1].filter(r=>!row.before_disk.sealed_rows[1].some(old=>old[0]===r[0]));
  const hasDraft=g.message_type==='ACCEPT'&&view.event&&view.states.has(view.event.payload.trade_id);
  assert.equal(addedStates.length,['READY','ABORT','ABORT_ACK'].includes(g.message_type)?0:Number(Boolean(view.event))+Number(Boolean(hasDraft)));
 };
 inspect(crashed,row.crashed_disk);
 if(g.message_type==='ACCEPT')assert.equal(crashed.event?crashed.states.has(crashed.event.payload.trade_id):false,row.ordinal===2&&committed);
 if(row.phase==='after_prepare') {
  assert.deepEqual(row.refused,{helper_conflict:true,native_rejected:true});assert.deepEqual(row.final_disk,row.crashed_disk);
  for(const field of ['recovered','recovered_disk','retry','native_inspect'])assert.equal(row[field],null);
 } else {
  assert.equal(row.refused,null);const recovered=open(row.recovered_disk,g);
  assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
  assert.equal(row.recovered_disk.pending,null);assert.equal(row.recovered_disk.current_digest,row.recovered_disk.actual_digest);
  assert.deepEqual(row.recovered.event,crashed.event);assert.deepEqual(recovered.event,crashed.event);
  assert.deepEqual(row.retry.event,final.event);assert(final.event);inspect(final,row.final_disk);
  if(crashed.event)assert.deepEqual(final.event,crashed.event);
  assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.current_digest,row.final_disk.actual_digest);
  assert.equal(row.native_inspect.own_frozen,false);assert.equal(row.native_inspect.funding_released,false);
  if(g.message_type==='ACCEPT')assert(final.states.has(final.event.payload.trade_id));
 }
}

const args=process.argv.slice(2),termination=args[0]==='--termination',paths=termination?args.slice(1):args;
assert.equal(paths.length,termination?4:2);
const directions=new Set();let windows=0,ambiguities=0,negatives=0;
for(const path of paths) {
 const p=JSON.parse(readFileSync(path));const groups=termination?p.checkpoint_termination_controls?.creation:p.checkpoint_creation;
 assert.equal(groups?.length,termination?2:4,'creation matrix required');
 if(termination)assert(['ABORT','ABORT_ACK'].includes(p.termination_kind));
 if(p.source===undefined) assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
    else {
     assert.equal(p.source,'electrum');
     assert.deepEqual(Object.keys(p.electrum_methods).sort(),['bitcoin','purity']);
     for(const methods of Object.values(p.electrum_methods))assert(methods.includes('blockchain.headers.subscribe'));
    }const direction=termination?`${p.termination_kind}/${p.reverse}`:p.reverse;assert(!directions.has(direction));directions.add(direction);
 for(const e of [p.order,p.take,p.accept,...p.ready.map(r=>r.final.ready_event)])signed(e);
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',p.accept.payload.settlement));
 const amount=BigInt(p.take.payload.fill_amount),N=BigInt(p.order.payload.price.N),D=BigInt(p.order.payload.price.D)*100000000n;
 assert.equal(amount*N%D,0n);assert.equal(p.take.payload.quote_amount,(amount*N/D).toString());
 assert.equal(p.trade_id,p.accept.payload.trade_id);
 const seen=new Set();
 for(const g of groups) {
  if(termination)assert.equal(g.message_type,p.termination_kind);
  const id=`${g.message_type}/${g.key_byte}`;assert(!seen.has(id));seen.add(id);assert.deepEqual(g.order,p.order);
  const labels=new Set();const count=g.message_type==='ACCEPT'?2:1;
  assert.equal(g.rows.length,count*4);
  for(const row of g.rows) {
   const label=`${row.ordinal}/${row.phase}`;assert(!labels.has(label));labels.add(label);
   const [start,end]=row.native_window_utc;assert(start>=Number(p.order.created_at)&&start<=end&&end<Number(p.order.expires_at));
   check(row,g,p);windows++;ambiguities+=Number(row.phase==='after_prepare');
   for(const mutate of [r=>{r.exit_code=0;},r=>{r.marker.ordinal=3;},r=>{r.crashed_disk.actual_digest='00'.repeat(32);},
    r=>{r.final_disk.sealed_rows[0]++;},r=>{r.before.event={};}]) {
    const bad=structuredClone(row);mutate(bad);assert.throws(()=>check(bad,g,p));negatives++;
   }
  }
  assert.deepEqual([...labels].sort(),Array.from({length:count},(_,i)=>Object.keys(phases).map(phase=>`${i+1}/${phase}`)).flat().sort());
 }
 assert.deepEqual([...seen].sort(),termination?[`${p.termination_kind}/41`,`${p.termination_kind}/42`]:['ACCEPT/41','READY/41','READY/42','TAKE/42']);
}
if(termination)assert.deepEqual([...directions].sort(),['ABORT/false','ABORT/true','ABORT_ACK/false','ABORT_ACK/true']);
assert.equal(windows,termination?32:40);assert.equal(ambiguities,termination?8:10);assert.equal(negatives,termination?160:200);
console.log(JSON.stringify({status:'passed',creation_checkpoint_windows:windows,ambiguous_reopen_refusals:ambiguities,
 unique_signed_events:unique.size,tamper_rejections:negatives}));

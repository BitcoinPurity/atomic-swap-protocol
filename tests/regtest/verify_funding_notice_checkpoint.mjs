import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {verifyFunding,htlcScript} from './verify_funding_preparation.mjs';

const hash=b=>createHash('sha256').update(b).digest(),hex=b=>hash(b).toString('hex'),jcs=v=>Buffer.from(canonicalize(v));
const digest=(tag,v)=>{const h=hash(Buffer.from(tag));return hex(Buffer.concat([h,h,jcs(v)]));};
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const signatures=new Set(),secrets=new Set();let windows=0,ambiguous=0,publications=0,negatives=0;
function signed(e) {
 const {event_id,signature,...body}=e;
 assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures.add(event_id);
}
function walk(v,p) {
 if(v===null||typeof v!=='object')return;
 if(v.signature!==undefined&&v.event_id!==undefined)signed(v);
 if(v.secret_hex!==undefined) {
  assert.match(v.secret_hex,/^[0-9a-f]{64}$/);assert.equal(hex(Buffer.from(v.secret_hex,'hex')),p.accept.payload.settlement.secret_hash);
  assert.equal(v.secret_hash,p.accept.payload.settlement.secret_hash);secrets.add(v.secret_hex);
 }
 for(const child of Object.values(v))walk(child,p);
}
function open(s,g,p) {
 assert.equal(hex(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 const [epoch,trades,actions]=s.sealed_rows;assert.equal(s.writer_epoch,epoch);assert(Number.isSafeInteger(epoch)&&epoch>0);
 assert.deepEqual(s.trades,trades.map(([id,revision,sealed])=>({id,revision,sealed_digest:hex(Buffer.from(sealed))})));
 assert.deepEqual(s.outbox,actions.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hex(Buffer.from(sealed))})));
 const decode=(aad,raw)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(raw,'hex')));
 const states=new Map(trades.map(([id,rev,raw])=>[id,decode(['state',id,rev],raw)]));
 for(const state of states.values()) {walk(state,p);assert.equal(state.secret_exposure_possible===true,false);assert.equal(state.observed_secret,undefined);}
 let pendingFunds=0;
 for(const [trade,id,raw,sent] of actions) {
  const a=decode(['action',trade,id],raw);assert([0,1].includes(sent));
  if(a.event) {signed(a.event);assert.equal(a.type,a.event.message_type);assert.equal(a.event.event_id,id);}
  else {assert.equal(a.type,'BROADCAST_FUNDING');if(trade===p.trade_id&&sent===0)pendingFunds++;}
 }
 const state=states.get(p.trade_id);assert(state);assert.equal(g.storage_id,p.trade_id);
 assert.equal(state.ready_sent,true);assert.equal(state.watch_installed,true);assert.equal(state.funding_released===true,false);
 for(const name of ['order','take','accept'])assert.deepEqual(state.signed_agreement_transcript[name],p[name]);
 const party=g.key_byte-41,own=p.final[party].ready_event,peer=p.final[1-party].ready_event,terms=p.accept.payload.settlement;
 assert.deepEqual(state.ready_event,own);assert.deepEqual(state.peer_ready_event,peer);assert.equal(state.ready_event_id,own.event_id);assert.equal(state.peer_ready_event_id,peer.event_id);
 const leg=g.key_byte===(p.reverse?42:41)?'first':'second';assert.equal(g.leg,leg);
 assert.equal(state.watch_plan.agreement_id,p.accept.payload.agreement_id);
 for(const name of ['first','second'])assert.equal(state.watch_plan[name].script_pubkey,`0020${hex(htlcScript(terms[name],terms.secret_hash))}`);
 const proof=p.funding_preparation[leg];assert.deepEqual(state.frozen_funding,proof.frozen_funding);
 assert.deepEqual(state.funding_input_locators,proof.funding_input_locators);assert.equal(state.staged_at_utc,proof.staged_at_utc);
 verifyFunding({...state,funding_released:state.funding_released===true,pending_funds:pendingFunds},BigInt(terms[leg].amount),htlcScript(terms[leg],terms.secret_hash));
 const maker=states.get(p.order.event_id);
 if(party===0) {
  assert(maker);assert.equal(maker.inventory.reserved,Number(p.take.payload.fill_amount));assert.equal(maker.inventory.trades[p.trade_id].resolution,null);
  assert.deepEqual(maker.accepted[p.take.event_id],p.accept);
 } else assert.equal(maker,undefined);
 if(leg==='first') {assert(state.initiator_secret);assert.equal(state.initiator_secret.secret_hash,terms.secret_hash);}
 else {assert.equal(state.initiator_secret,undefined);assert.equal(state.first_funding_notice_event.payload.txid,p.funding_preparation.first.frozen_funding.txid);}
 return {states,state,event:state.local_funding_notice_event??null};
}
function notice(e,g,p,s) {
 signed(e);const terms=p.accept.payload.settlement,leg=g.leg;
 assert.equal(e.message_type,'FUNDING_NOTICE');assert.equal(e.protocol,'purity-swap');assert.equal(e.protocol_version,'1');
 assert.equal(e.author_pubkey,s.ready_event.author_pubkey);assert.equal(e.network_context,p.order.network_context);
 assert.deepEqual(e.payload,{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,leg,
  txid:s.frozen_funding.txid,vout:'0',amount:terms[leg].amount,
  script_hash:hex(htlcScript(terms[leg],terms.secret_hash)),
  ready_events:leg==='first'?[s.ready_event,s.peer_ready_event]:[s.peer_ready_event,s.ready_event]});
 assert(Number(e.created_at)>=Number(s.staged_at_utc));assert(Number(e.created_at)<Number(terms.deadlines[`${leg}_funding_utc`]));
 assert.equal(Number(e.expires_at)-Number(e.created_at),300);
}
function checkpoint(row) {
 assert.equal(row.exit_code,phases[row.phase]);assert.equal(row.crashed_disk.writer_epoch,row.before_disk.writer_epoch+1);
 if(['before_prepare','after_finish'].includes(row.phase)) {
  assert.equal(row.crashed_disk.pending,null);assert.equal(row.crashed_disk.current_digest,row.crashed_disk.actual_digest);
 } else {
  const [a,b]=row.crashed_disk.pending;assert.notEqual(a,b);assert.equal(a,row.crashed_disk.current_digest);
  assert.equal(row.crashed_disk.actual_digest,row.phase==='after_prepare'?a:b);
 }
 if(row.phase==='after_prepare') {
  assert.deepEqual(row.refused,{helper_conflict:true,native_rejected:true});assert.deepEqual(row.final_disk,row.crashed_disk);
  for(const key of ['recovered','retry','native_inspect','recovered_disk'])assert.equal(row[key],null);
 } else {
  assert.equal(row.refused,null);assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.current_digest,row.final_disk.actual_digest);
  assert.equal(row.recovered_disk.pending,null);assert.equal(row.recovered_disk.current_digest,row.recovered_disk.actual_digest);
  assert.deepEqual(row.recovered_disk.sealed_rows.slice(1),row.crashed_disk.sealed_rows.slice(1));
  assert.equal(row.native_inspect.own_frozen,true);assert.equal(row.native_inspect.funding_released,false);
 }
}
function created(before,after,g,p,event,native=null) {
 const a=open(before,g,p),b=open(after,g,p);
 const expectedState=structuredClone(a.state);
 if(native) {
  const [start,end]=native.native_window_utc;
  assert(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start<=end);
  assert(start>=Number(p.order.created_at)&&end<Number(p.order.expires_at));
  assert(end<Number(p.accept.payload.settlement.deadlines[`${g.leg}_funding_utc`]));
  for(const leg of ['first','second']) {
   const old=a.state.watch_cursors[leg],next=b.state.watch_cursors[leg],tip=native.native_chain_tips[leg];
   assert.equal(old.tip_hash,tip.hash);assert.equal(Number(old.tip_height),tip.height);
   assert.equal(Number(old.next_height),tip.height+1);
   const observed=Number(next.observed_at_utc);
   assert(Number.isSafeInteger(observed)&&observed>=start&&observed<=end&&observed>=Number(old.observed_at_utc));
   assert.deepEqual(next,{...old,observed_at_utc:String(observed)});
   expectedState.watch_cursors[leg]=next;
  }
 }
 if(event) {notice(event,g,p,b.state);assert.deepEqual(b.state,{...expectedState,local_funding_notice_event:event,local_funding_notice_event_id:event.event_id});}
 else assert.deepEqual(b.state,a.state);
 assert.equal(after.sealed_rows[1].length,before.sealed_rows[1].length);
 for(const row of before.sealed_rows[1]) {
  const next=after.sealed_rows[1].find(r=>r[0]===row[0]);
  if(row[0]!==p.trade_id||!event)assert.deepEqual(next,row);
  else assert.equal(next[1],row[1]+(native?3:1));
 }
 const expected=structuredClone(before.sealed_rows[2]);
 if(event) {
  const extra=after.sealed_rows[2].filter(r=>!expected.some(a=>a[0]===r[0]&&a[1]===r[1]));assert.equal(extra.length,1);
  const row=extra[0];assert.equal(row[0],p.trade_id);assert.equal(row[1],event.event_id);assert.equal(row[3],0);
  const action=JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(['action',row[0],row[1]])),Buffer.from(row[2],'hex')));
  assert.deepEqual(action,{type:'FUNDING_NOTICE',event});expected.push(row);expected.sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
 }
 assert.deepEqual(after.sealed_rows[2],expected);
}
function creation(row,g,p) {
 assert.equal(row.ordinal,1);assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});
 const before=open(row.before_disk,g,p),crashed=open(row.crashed_disk,g,p),final=open(row.final_disk,g,p);assert.equal(before.event,null);assert.equal(row.before.event,null);
 const committed=['after_state_commit','after_finish'].includes(row.phase);assert.equal(Boolean(crashed.event),committed);
 created(row.before_disk,row.crashed_disk,g,p,crashed.event);checkpoint(row);
 if(row.phase!=='after_prepare') {
  assert.deepEqual(row.recovered.event,crashed.event);assert.deepEqual(row.retry.event,final.event);assert(final.event);
  if(committed)assert.deepEqual(final.event,crashed.event);
  created(row.before_disk,row.final_disk,g,p,final.event);
 }
}
function outbox(before,after,g,p,sent) {
 open(before,g,p);open(after,g,p);assert.deepEqual(after.sealed_rows[1],before.sealed_rows[1]);
 const expected=structuredClone(before.sealed_rows[2]);
 const target=expected.find(r=>r[0]===p.trade_id&&r[1]===g.event.event_id);assert(target);target[3]=sent;
 assert.deepEqual(after.sealed_rows[2],expected);
}
function ack(row,g,p) {
 const before=open(row.before_disk,g,p);assert.deepEqual(before.event,g.event);notice(g.event,g,p,before.state);
 const initial=row.operation==='ack'?0:1,target=1-initial,committed=['after_state_commit','after_finish'].includes(row.phase);
 assert.equal(row.before.pending,initial===0);assert.deepEqual(row.before.event,g.event);
 assert.deepEqual(row.marker,{fixture_checkpoint_exit:{phase:row.phase,ordinal:1}});
 outbox(row.before_disk,row.crashed_disk,g,p,committed?target:initial);checkpoint(row);
 if(row.phase!=='after_prepare') {
  assert.deepEqual(row.recovered.event,g.event);assert.equal(row.recovered.pending,(committed?target:initial)===0);
  assert.deepEqual(row.retry.event,g.event);assert.equal(row.retry.pending,target===0);
  assert.equal(row.retry.result,row.operation==='ack'?(committed?'AlreadyAcked':'Acked'):!committed);
  outbox(row.before_disk,row.final_disk,g,p,target);
 }
}
async function delivery(d,g) {
 signed(d.inner);signed(d.outer);assert.deepEqual(d.inner,g.event);
 const {event_id,signature,payload:e,...H}=d.outer,{enc,ciphertext,...M}=e;
 for(const key of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[key],g.event[key]);
 assert.equal(e.padding_mode,'bucket-1024');assert.equal(e.recipient_mailbox,g.contact.recipient_mailbox);assert.equal(e.recipient_key_id,g.contact.recipient_key_id);
 const key=Buffer.alloc(32);key[31]=g.key_byte===41?22:21;
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
 const recipientKey=await suite.kem.importKey('raw',key,false);
 const ctx=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
 const plain=Buffer.from(await ctx.open(Buffer.from(ciphertext,'base64url'),jcs({header:H,encryption:M,enc}))),n=plain.readUInt32BE();
 assert(n<=16384&&n+4<=plain.length&&plain.length%1024===0);assert(plain.subarray(n+4).every(b=>b===0));assert(jcs(g.event).equals(plain.subarray(4,n+4)));
}
async function publish(row,g,p) {
 assert.equal(row.exit_code,85);assert.equal(row.phase,'relay_accepted_before_ack');assert.equal(row.before.pending,true);
 outbox(row.before_disk,row.crashed_disk,g,p,0);assert.equal(row.crashed_disk.pending,null);
 assert.equal(row.crashed_disk.current_digest,row.crashed_disk.actual_digest);
 assert.deepEqual(row.first_deliveries[0],row.first_deliveries[1]);assert.equal(row.first_deliveries[0].length,1);
 assert.deepEqual(row.marker.outer,row.first_deliveries[0][0].outer);assert.equal(row.marker.event_id,g.event.event_id);
 assert.deepEqual(row.deliveries[0],row.deliveries[1]);assert.equal(row.deliveries[0].length,2);
 assert.notEqual(row.deliveries[0][0].outer.event_id,row.deliveries[0][1].outer.event_id);
 for(const d of row.deliveries[0])await delivery(d,g);
 assert.equal(row.recovered.pending,true);assert.deepEqual(row.recovered.event,g.event);
 assert.equal(row.retry.pending,false);assert.equal(row.retry.result,'TransportAccepted');assert.equal(row.repeated.result,'NoPending');
 outbox(row.before_disk,row.final_disk,g,p,1);assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.current_digest,row.final_disk.actual_digest);
}
function clean(v) {
 if(v===null||typeof v!=='object')return v;
 assert.equal(v.secret_hex,undefined);
 if(Array.isArray(v))return v.map(clean);
 return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='sealed_rows').map(([k,v])=>[k,clean(v)]));
}
try {
 if(process.argv[2]==='--public-reports') {
  const paths=process.argv.slice(3);assert.equal(paths.length,2);const directions=new Set();let rows=0;
  for(const path of paths) {
   const p=JSON.parse(readFileSync(path));assert.equal(typeof p.reverse,'boolean');assert(!directions.has(p.reverse));directions.add(p.reverse);
   assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});assert.equal(p.checkpoint_funding_notice.length,2);walk(p,p);
   assert.deepEqual(clean(p),p);assert(!JSON.stringify(p).includes('sealed_rows'));assert.equal(secrets.size,0);
   const proof=p.funding_notice_local_verification;assert.equal(proof.status,'passed');assert.match(proof.private_input_sha256,/^[0-9a-f]{64}$/);
   assert.equal(proof.checkpoint_windows,24);assert.equal(proof.relay_before_ack_exits,2);assert.equal(proof.ambiguous_reopen_refusals,6);assert.equal(proof.tamper_rejections,82);
   assert.equal(proof.secret_records_kept_local,true);
   assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',p.accept.payload.settlement));
   assert.equal(p.accept.payload.trade_id,p.trade_id);assert.equal(p.accept.payload.take_id,p.take.event_id);assert.equal(p.take.payload.order_id,p.order.event_id);
   const legs=new Set();
   for(const entry of p.checkpoint_funding_notice) {
    assert(!legs.has(entry.leg));legs.add(entry.leg);
    const term=p.accept.payload.settlement[entry.leg],source=p.funding_preparation[entry.leg];
    verifyFunding(source,BigInt(term.amount),htlcScript(term,p.accept.payload.settlement.secret_hash));
    assert.equal(entry.event.payload.txid,source.frozen_funding.txid);assert.equal(entry.event.payload.leg,entry.leg);
    assert.equal(entry.event.payload.amount,term.amount);assert.equal(entry.event.payload.trade_id,p.trade_id);assert.equal(entry.event.payload.agreement_id,p.accept.payload.agreement_id);
    assert.equal(entry.event.payload.script_hash,hex(htlcScript(term,p.accept.payload.settlement.secret_hash)));assert.equal(entry.event.payload.vout,'0');
    const index=entry.leg===(p.reverse?'second':'first')?0:1;
    assert.equal(entry.event.author_pubkey,p.final[index].ready_event.author_pubkey);
    assert.deepEqual(entry.event.payload.ready_events,entry.leg==='first'?[p.final[index].ready_event,p.final[1-index].ready_event]:[p.final[1-index].ready_event,p.final[index].ready_event]);
    assert.equal(entry.creation.rows.length,4);assert.equal(entry.dispatch.rows.length,9);
    assert.deepEqual(entry.dispatch.event,entry.event);
    for(const g of [entry.creation,entry.dispatch])for(const row of g.rows) {
     rows++;assert.equal(row.exit_code,row.operation==='publish'?85:phases[row.phase]);
     assert.equal(row.before_disk.sealed_rows,undefined);assert.equal(row.final_disk.sealed_rows,undefined);
     if(row.native_window_utc)assert(row.native_window_utc[1]<Number(p.order.expires_at)&&row.native_window_utc[1]<Number(p.accept.payload.settlement.deadlines[`${entry.leg}_funding_utc`]));
    }
   }
   assert.deepEqual([...legs].sort(),['first','second']);
  }
  assert.equal(rows,52);console.log(JSON.stringify({status:'passed',public_windows:rows,unique_public_signed_events:signatures.size,
   limits:'Public transactions/signatures and local verification receipts checked; private snapshots require rerunning the node fixture.'}));
  process.exit(0);
 }
 assert.equal(process.argv[2],'--local-input');
 const p=JSON.parse(readFileSync(0,'utf8')),privateDigest=hex(jcs(p));assert.equal(p.checkpoint_funding_notice?.length,2,'both native funded legs required');
 assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});walk(p,p);assert.equal(digest('Purity/Settlement/v1',p.accept.payload.settlement),p.accept.payload.agreement_id);
 const legs=new Set();
 for(const entry of p.checkpoint_funding_notice) {
  assert(!legs.has(entry.leg));legs.add(entry.leg);
  for(const g of [entry.creation,entry.dispatch]) {
   g.leg=entry.leg;assert.equal(g.message_type,'FUNDING_NOTICE');assert.equal(g.storage_id,p.trade_id);
   assert([41,42].includes(g.key_byte));
   if(g.rows.length===4) {
    assert.equal(g.command.operation,'funding_notice');assert.equal(g.command.trade_id,p.trade_id);assert.equal(g.command.lifetime_seconds,300);
    const labels=new Set();
    for(const row of g.rows) {
     assert(!labels.has(row.phase));labels.add(row.phase);creation(row,g,p);windows++;ambiguous+=Number(row.phase==='after_prepare');
     for(const mutate of [r=>{r.exit_code=0;},r=>{r.crashed_disk.actual_digest='00'.repeat(32);},r=>{r.final_disk.sealed_rows[0]++;}]) {
      const bad=structuredClone(row);mutate(bad);assert.throws(()=>creation(bad,g,p));negatives++;
     }
    }
    assert.deepEqual([...labels].sort(),Object.keys(phases).sort());
   } else {
    assert.equal(g.rows.length,9);assert.deepEqual(g.event,entry.event);
    assert.deepEqual(g.contact,g.key_byte===41?p.take.payload.contact:p.order.payload.contact);
    created(entry.native_before_disk,entry.native_after_disk,g,p,entry.event,entry);
    for(const mutate of [e=>{e.native_chain_tips.first.hash='00'.repeat(32);},
      e=>{e.native_chain_tips.second.height++;},e=>{e.native_window_utc[1]=e.native_window_utc[0]-1;}]) {
     const bad=structuredClone(entry);mutate(bad);
     assert.throws(()=>created(bad.native_before_disk,bad.native_after_disk,g,p,bad.event,bad));negatives++;
    }
    const labels=new Set();
    for(const row of g.rows) {
     const label=`${row.operation}/${row.phase}`;assert(!labels.has(label));labels.add(label);
     if(row.operation==='publish') {
      await publish(row,g,p);publications++;
      for(const mutate of [r=>{r.marker.event_id='00'.repeat(32);},r=>{r.deliveries[0][0].outer.payload.ciphertext='AAAA';}]) {
       const bad=structuredClone(row);mutate(bad);await assert.rejects(()=>publish(bad,g,p));negatives++;
      }
     } else {
      assert(['ack','requeue'].includes(row.operation));ack(row,g,p);windows++;ambiguous+=Number(row.phase==='after_prepare');
      for(const mutate of [r=>{r.exit_code=0;},r=>{r.crashed_disk.actual_digest='00'.repeat(32);},r=>{r.final_disk.sealed_rows[0]++;}]) {
       const bad=structuredClone(row);mutate(bad);assert.throws(()=>ack(bad,g,p));negatives++;
      }
     }
    }
    assert.deepEqual([...labels].sort(),[...Object.keys(phases).flatMap(phase=>[`ack/${phase}`,`requeue/${phase}`]),'publish/relay_accepted_before_ack'].sort());
   }
   for(const row of g.rows)if(row.native_window_utc) {
    const [a,b]=row.native_window_utc;assert(a>=Number(p.order.created_at)&&a<=b&&b<Number(p.order.expires_at));
    assert(b<Number(p.accept.payload.settlement.deadlines[`${entry.leg}_funding_utc`]));
   }
  }
 }
 assert.deepEqual([...legs].sort(),['first','second']);assert.equal(windows,24);assert.equal(ambiguous,6);assert.equal(publications,2);assert.equal(negatives,82);
 const publicReport=clean(p),encoded=JSON.stringify(publicReport);assert(!encoded.includes('sealed_rows'));
 for(const secret of secrets)assert(!encoded.includes(secret));
 publicReport.funding_notice_local_verification={status:'passed',private_input_sha256:privateDigest,
  checkpoint_windows:windows,relay_before_ack_exits:publications,ambiguous_reopen_refusals:ambiguous,
  unique_signed_events:signatures.size,tamper_rejections:negatives,secret_records_kept_local:true,
  limits:'Private snapshots independently checked in this local process; public report cannot reconstruct private journal ciphertexts. No production full supervision claim.'};
 console.log(JSON.stringify(publicReport));
} catch(error) {
 console.error(JSON.stringify({status:'rejected',name:error.name,code:error.code??null,
  location:String(error.stack).split('\n').find(s=>s.trim().startsWith('at '))??null}));process.exitCode=1;
}

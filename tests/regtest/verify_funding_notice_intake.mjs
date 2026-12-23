import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';

const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex'),jcs=v=>Buffer.from(canonicalize(v));
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,jcs(v)]));};
const secrets=new Set();
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84},unique=new Set();
function signed(e) {
 const {event_id,signature,...body}=e;
 assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));unique.add(event_id);
}
function visit(v,p) {
 if(v===null||typeof v!=='object')return;
 if(v.signature!==undefined&&v.event_id!==undefined)signed(v);
 if(v.secret_hex!==undefined) {assert.match(v.secret_hex,/^[0-9a-f]{64}$/);assert.equal(hash(Buffer.from(v.secret_hex,'hex')),p.accept.payload.settlement.secret_hash);assert.equal(v.secret_hash,p.accept.payload.settlement.secret_hash);secrets.add(v.secret_hex);}
 for(const child of Object.values(v))visit(child,p);
}

async function delivery(g,p) {
 const {outer,inner}=g.delivery;signed(outer);signed(inner);
 const terms=p.accept.payload.settlement,leg=g.leg,peer=p.final[42-g.key_byte].ready_event;
 assert.equal(inner.message_type,'FUNDING_NOTICE');assert.equal(inner.author_pubkey,peer.author_pubkey);
 assert.equal(inner.protocol,'purity-swap');assert.equal(inner.protocol_version,'1');
 assert.equal(inner.network_context,p.order.network_context);
 assert.deepEqual(inner.payload,{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,
  leg,txid:p.funding_preparation[leg].frozen_funding.txid,vout:'0',amount:terms[leg].amount,
  script_hash:hash(htlcScript(terms[leg],terms.secret_hash)),
  ready_events:[p.final[p.reverse?1:0].ready_event,p.final[p.reverse?0:1].ready_event]});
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
function open(s,g,p) {
 assert.equal(hash(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 const [epoch,trades,outbox]=s.sealed_rows;assert.equal(epoch,s.writer_epoch);assert(Number.isSafeInteger(epoch)&&epoch>0);
 assert.deepEqual(s.trades,trades.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const decode=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(trades.map(([id,rev,sealed])=>[id,decode(['state',id,rev],sealed)]));
 for(const state of states.values()) {visit(state,p);assert.equal(state.secret_exposure_possible===true,false);assert.equal(state.observed_secret,undefined);}
 for(const [trade,id,sealed,sent] of outbox) {
  const a=decode(['action',trade,id],sealed);assert([0,1].includes(sent));
  if(a.event) {assert.equal(a.event.event_id,id);assert.equal(a.type,a.event.message_type);signed(a.event);}
  else assert.equal(a.type,'BROADCAST_FUNDING');
 }
 return states;
}
function fields(leg,event) {
 const outpoint={txid:event.payload.txid,vout:event.payload.vout};
 return leg==='first'?{first_funding_notice_event:event,first_funding_notice_event_id:event.event_id,first_funding_outpoint:outpoint}:
  {peer_second_funding_notice:event,peer_second_funding_notice_id:event.event_id,peer_second_funding_outpoint:outpoint};
}
function check(row,g,p) {
 const before=open(row.before_disk,g,p),original=before.get(p.trade_id);assert(original);
 const leg=g.leg,expectedKey=(leg==='first')===(p.reverse===false)?42:41;
 assert.equal(g.key_byte,expectedKey);assert.equal(g.storage_id,p.trade_id);assert.equal(g.command.trade_id,p.trade_id);assert.equal(g.message_type,'FUNDING_NOTICE');
 assert.equal(g.command.leg,leg);assert.equal(g.command.operation,(g.mode==='direct'?'receive_':'poll_')+'funding_notice');
 assert.equal(g.command.empty_page===true,g.mode==='empty');assert.deepEqual(g.order,p.order);
 const source=digest('Purity/LocalRelayInbox/v1',{relay_url:g.command.relay_url,recipient_mailbox:g.contact.recipient_mailbox});
 const local=p.final[g.key_byte-41].ready_event,peer=p.final[42-g.key_byte].ready_event;
 assert.deepEqual(original.ready_event,local);assert.equal(original.ready_event_id,local.event_id);
 assert.equal(original.ready_sent,true);assert.equal(original.watch_installed,true);
 assert.equal(local.payload.sender_role,leg==='first'?'Participant':'Initiator');
 assert.deepEqual(original.peer_ready_event,peer);assert.equal(original.peer_ready_event_id,peer.event_id);
 const hasFunds=leg==='second';assert.equal(original.funding_released===true,hasFunds);
 if(hasFunds) {
  assert.deepEqual(original.frozen_funding,p.funding_preparation.first.frozen_funding);
  assert.deepEqual(original.funding_input_locators,p.funding_preparation.first.funding_input_locators);
  assert.equal(original.staged_at_utc,p.funding_preparation.first.staged_at_utc);assert(original.initiator_secret);
 } else {assert.equal(original.frozen_funding,undefined);assert.equal(original.initiator_secret,undefined);}
 for(const field of ['order','take','accept'])assert.deepEqual(original.signed_agreement_transcript[field],p[field]);
 assert.equal(original.watch_plan.agreement_id,p.accept.payload.agreement_id);
 for(const name of ['first','second']) {
  const terms=p.accept.payload.settlement[name],start=local.payload.observation_start.find(s=>s.chain_profile===terms.chain_profile);
  assert.equal(original.watch_plan[name].chain_profile,terms.chain_profile);
  assert.equal(original.watch_plan[name].script_pubkey,`0020${hash(htlcScript(terms,p.accept.payload.settlement.secret_hash))}`);
  assert.equal(original.watch_plan[name].from_height,start.height);assert.equal(original.watch_plan[name].from_block_hash,start.block_hash);
 }
 const maker=before.get(p.order.event_id);
 if(g.key_byte===41) {
  assert.equal(maker.inventory.reserved,Number(p.take.payload.fill_amount));assert.deepEqual(maker.accepted[p.take.event_id],p.accept);
  assert.equal(maker.inventory.trades[p.trade_id].resolution,null);
 } else assert.equal(maker,undefined);
 const additions=fields(leg,g.delivery.inner);
 const empty=g.mode==='empty',polling=g.mode!=='direct';
 if(empty) {
  for(const [k,v] of Object.entries(additions))assert.deepEqual(original[k],v);
  assert.equal(original.relay_inbox_cursors[source],g.command.expected_cursor);assert.deepEqual(row.before.event,g.delivery.inner);
 } else {
  for(const k of Object.keys(additions))assert.equal(original[k],undefined);
  assert.equal(original.relay_inbox_cursors?.[source],undefined);assert.equal(row.before.event,null);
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
  const states=open(disk,g,p);assert.equal(states.size,before.size);assert.deepEqual(disk.sealed_rows[2],row.before_disk.sealed_rows[2]);
  for(const old of row.before_disk.sealed_rows[1])if(old[0]!==p.trade_id)assert.deepEqual(disk.sealed_rows[1].find(r=>r[0]===old[0]),old);
  const expected=structuredClone(original);
  if(empty) {if(n)expected.relay_inbox_cursors[source]=g.command.boundary_cursor;}
  else {
   if(n>=1)Object.assign(expected,additions);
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
  assert.deepEqual(row.recovered.event,empty||stage>=1?g.delivery.inner:null);assert.deepEqual(row.retry.event,g.delivery.inner);
  assert.equal(row.retry.pending_count,row.before.pending_count);
  if(polling) {
   const received=Number(!empty&&stage<2),changed=Number(!empty&&stage<1);
   assert.deepEqual(row.retry.poll_report,{received,changed,duplicates:received-changed,rejected:0,cursor_reset:false});
   assert.deepEqual(row.repeat_poll.poll_report,{received:0,changed:0,duplicates:0,rejected:0,cursor_reset:false});
   assert.deepEqual(row.repeat_poll.event,g.delivery.inner);assert.equal(row.repeat_poll.pending_count,row.before.pending_count);
  }
  inspect(row.final_disk,empty?1:polling?3:1);
  assert.equal(row.final_disk.pending,null);assert.equal(row.final_disk.current_digest,row.final_disk.actual_digest);
  assert.equal(row.native_inspect.own_frozen,hasFunds);assert.equal(row.native_inspect.funding_released,hasFunds);
  assert.deepEqual(row.native_inspect.ready_event,local);assert.equal(row.native_inspect.peer_ready_event_id,peer.event_id);
 }
}
function clean(v) {
 if(v===null||typeof v!=='object')return v;
 assert.equal(Object.hasOwn(v,'secret_hex'),false);
 if(Array.isArray(v))return v.map(clean);
 return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='sealed_rows').map(([k,v])=>[k,clean(v)]));
}
try {
 if(process.argv[2]==='--public-reports') {
  const paths=process.argv.slice(3);assert.equal(paths.length,4);const directions=new Set();let windows=0;
  for(const path of paths) {
   const p=JSON.parse(readFileSync(path)),e=p.checkpoint_funding_notice_intake;
   assert(['first','second'].includes(e?.leg));assert.equal(typeof p.reverse,'boolean');
   const label=`${e.leg}/${p.reverse}`;assert(!directions.has(label));directions.add(label);
   assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});assert.deepEqual(clean(p),p);visit(p,p);
   assert.equal(secrets.size,0);assert(!JSON.stringify(p).includes('sealed_rows'));
   const proof=p.funding_notice_intake_local_verification;assert.equal(proof.status,'passed');
   assert.equal(proof.checkpoint_windows,16);assert.equal(proof.ambiguous_reopen_refusals,4);assert.equal(proof.tamper_rejections,80);
   assert.equal(proof.secret_records_kept_local,true);assert.match(proof.private_input_sha256,/^[0-9a-f]{64}$/);
   assert.equal(e.groups.length,3);const modes=new Set();
   for(const g of e.groups) {
    assert(!modes.has(g.mode));modes.add(g.mode);await delivery(g,p);
    assert.equal(g.rows.length,g.mode==='poll'?8:4);
    for(const row of g.rows) {
     assert.equal(row.exit_code,phases[row.phase]);windows++;
     const [start,end]=row.native_window_utc;assert(start<=end&&end<Number(p.order.expires_at));
     assert(end<Number(p.accept.payload.settlement.deadlines[`${e.leg}_funding_utc`]));
    }
   }
   assert.deepEqual([...modes].sort(),['direct','empty','poll']);
   for(const name of ['first','second'])verifyFunding(p.funding_preparation[name],BigInt(p.accept.payload.settlement[name].amount),htlcScript(p.accept.payload.settlement[name],p.accept.payload.settlement.secret_hash));
  }
  assert.equal(windows,64);console.log(JSON.stringify({status:'passed',public_checkpoint_windows:windows,unique_public_signed_events:unique.size,
   limits:'Public events, HPKE, transactions and local receipts checked; private journal proofs require rerunning node fixtures.'}));process.exit(0);
 }
 assert.equal(process.argv[2],'--local-input');const p=JSON.parse(readFileSync(0,'utf8')),privateDigest=hash(jcs(p)),e=p.checkpoint_funding_notice_intake;
 assert(['first','second'].includes(e?.leg),'native funding notice intake matrix required');assert.equal(e.groups.length,3);
 assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});visit(p,p);
 assert.equal(p.trade_id,p.accept.payload.trade_id);assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',p.accept.payload.settlement));
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 const tag=sha(Buffer.from('Purity/Trade/v1'));
 assert.equal(p.trade_id,hash(Buffer.concat([tag,tag,Buffer.from(p.order.event_id,'hex'),Buffer.from(p.take.event_id,'hex'),Buffer.from(p.accept.nonce,'hex')])));
 const sourceGroup=e.groups.find(g=>g.mode==='direct');assert(sourceGroup);const source=open(e.source_before_disk,sourceGroup,p);
 assert.deepEqual(e.source_after_disk,e.source_before_disk);assert.equal(e.native_deliveries.length,2);
 for(const d of e.native_deliveries)await delivery({...sourceGroup,delivery:d},p);
 assert.deepEqual(e.native_deliveries[0].inner,e.native_deliveries[1].inner);
 let windows=0,ambiguities=0,negatives=0;const modes=new Set();
 for(const g of e.groups) {
  assert.equal(g.leg,e.leg);assert(!modes.has(g.mode));modes.add(g.mode);
  assert.deepEqual(g.contact,g.key_byte===41?p.order.payload.contact:p.take.payload.contact);await delivery(g,p);
  const count=g.mode==='poll'?2:1,labels=new Set();assert.equal(g.rows.length,count*4);
  for(const row of g.rows) {
   const label=`${row.ordinal}/${row.phase}`;assert(!labels.has(label));labels.add(label);
   const [start,end]=row.native_window_utc;assert(start>=Number(p.order.created_at)&&start<=end&&end<Number(p.order.expires_at));
   assert(end<Number(p.accept.payload.settlement.deadlines[`${e.leg}_funding_utc`]));
   if(g.mode!=='empty')assert.deepEqual(row.before_disk.sealed_rows.slice(1),e.source_before_disk.sealed_rows.slice(1));
   check(row,g,p);windows++;ambiguities+=Number(row.phase==='after_prepare');
   for(const mutate of [r=>{r.exit_code=0;},r=>{r.marker.ordinal=3;},r=>{r.crashed_disk.actual_digest='00'.repeat(32);},
    r=>{r.final_disk.sealed_rows[0]++;},r=>{r.before.event=42;}]) {
    const bad=structuredClone(row);mutate(bad);assert.throws(()=>check(bad,g,p));negatives++;
   }
  }
  assert.deepEqual([...labels].sort(),Array.from({length:count},(_,i)=>Object.keys(phases).map(phase=>`${i+1}/${phase}`)).flat().sort());
 }
 assert.deepEqual([...modes].sort(),['direct','empty','poll']);assert.equal(windows,16);assert.equal(ambiguities,4);assert.equal(negatives,80);
 const finalStates=open(e.source_final_disk,sourceGroup,p),final=finalStates.get(p.trade_id),original=source.get(p.trade_id);
 assert.equal(e.source_final_disk.pending,null);assert.equal(e.source_final_disk.current_digest,e.source_final_disk.actual_digest);
 for(const [k,v] of Object.entries(fields(e.leg,sourceGroup.delivery.inner)))assert.deepEqual(final[k],v);
 for(const k of ['signed_agreement_transcript','ready_event','peer_ready_event','watch_plan','initiator_secret'])assert.deepEqual(final[k],original[k]);
 assert.equal(final.funding_released===true,e.leg==='second');
 assert.deepEqual(final.frozen_funding,p.funding_preparation[e.leg==='first'?'second':'first'].frozen_funding);
 if(sourceGroup.key_byte===41)for(const k of ['inventory','accepted'])assert.deepEqual(finalStates.get(p.order.event_id)[k],source.get(p.order.event_id)[k]);
 for(const name of ['first','second'])verifyFunding(p.funding_preparation[name],BigInt(p.accept.payload.settlement[name].amount),htlcScript(p.accept.payload.settlement[name],p.accept.payload.settlement.secret_hash));
 const publicReport=clean(p),encoded=JSON.stringify(publicReport);for(const secret of secrets)assert(!encoded.includes(secret));
 publicReport.funding_notice_intake_local_verification={status:'passed',private_input_sha256:privateDigest,
  checkpoint_windows:windows,ambiguous_reopen_refusals:ambiguities,tamper_rejections:negatives,
  unique_signed_events:unique.size,secret_records_kept_local:true,
  limits:'Private SQLite snapshots independently checked locally before removal; public report cannot reconstruct private proofs. Public helper exits do not prove native full supervision.'};
 console.log(JSON.stringify(publicReport));
} catch(error) {
 console.error(JSON.stringify({status:'rejected',name:error.name,code:error.code??null,
  location:String(error.stack).split('\n').find(s=>s.trim().startsWith('at '))??null}));process.exitCode=1;
}

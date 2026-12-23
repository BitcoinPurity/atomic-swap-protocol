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
import {verifyNativeReadyDispatch} from './verify_native_ready_dispatch.mjs';

const sha=value=>createHash('sha256').update(value).digest();
const hash=value=>sha(value).toString('hex'),jcs=value=>Buffer.from(canonicalize(value));
const secrets=new Set(),signatures=new Set();
function signed(event) {
 const {event_id,signature,...body}=event,tag=sha(Buffer.from(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`));
 assert.equal(hash(Buffer.concat([tag,tag,jcs(body)])),event_id);
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
 signatures.add(event_id);
}
function walk(value,p) {
 if(value===null||typeof value!=='object')return;
 if(value.event_id!==undefined&&value.signature!==undefined)signed(value);
 if(value.secret_hex!==undefined) {
  assert.match(value.secret_hex,/^[0-9a-f]{64}$/);
  assert.equal(hash(Buffer.from(value.secret_hex,'hex')),p.accept.payload.settlement.secret_hash);
  assert.equal(value.secret_hash,p.accept.payload.settlement.secret_hash);secrets.add(value.secret_hex);
 }
 for(const child of Object.values(value))walk(child,p);
}
function notice(event,g,p,state) {
 signed(event);const terms=p.accept.payload.settlement,leg=g.leg;
 assert.equal(event.message_type,'FUNDING_NOTICE');assert.equal(event.protocol,'purity-swap');assert.equal(event.protocol_version,'1');
 assert.equal(event.author_pubkey,state.ready_event.author_pubkey);assert.equal(event.network_context,p.order.network_context);
 assert.deepEqual(event.payload,{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,leg,
  txid:state.frozen_funding.txid,vout:'0',amount:terms[leg].amount,
  script_hash:hash(htlcScript(terms[leg],terms.secret_hash)),
  ready_events:leg==='first'?[state.ready_event,state.peer_ready_event]:[state.peer_ready_event,state.ready_event]});
 assert(Number(event.created_at)>=Number(state.staged_at_utc));
 assert(Number(event.created_at)<Number(terms.deadlines[`${leg}_funding_utc`]));
 assert.equal(Number(event.expires_at)-Number(event.created_at),300);
}
function frozen(disk,g,p,{states,decode,signed:verifySigned}) {
 const terms=p.accept.payload.settlement,state=states.get(p.trade_id),party=g.key_byte-41;
 assert(state);assert.equal(g.leg,(g.key_byte===41)!==p.reverse?'first':'second');
 for(const record of states.values()) {
  walk(record,p);assert.notEqual(record.funding_released,true);assert.notEqual(record.secret_exposure_possible,true);
  assert.equal(record.observed_secret,undefined);
  if(record.kind==='maker_order_v1') {
   assert.equal(record.order_id,p.order.event_id);assert.deepEqual(record.accepted[p.take.event_id],p.accept);
   assert.equal(record.inventory.closed,false);assert.equal(record.inventory.remaining,Number(p.order.payload.amount));
   assert.equal(record.inventory.reserved,Number(p.take.payload.fill_amount));
   assert.deepEqual(record.inventory.trades[p.trade_id],{amount:Number(p.take.payload.fill_amount),resolution:null,take:p.take.event_id});
  }
 }
 assert.equal(state.ready_sent,true);assert.equal(state.watch_installed,true);
 assert.deepEqual(state.ready_event,p.final[party].ready_event);assert.deepEqual(state.peer_ready_event,p.final[1-party].ready_event);
 assert.equal(state.ready_event_id,state.ready_event.event_id);assert.equal(state.peer_ready_event_id,state.peer_ready_event.event_id);
 assert.deepEqual(state.signed_agreement_transcript,{version:'1',verified_at_utc:p.accept.created_at,future_tolerance_seconds:'0',order:p.order,take:p.take,accept:p.accept});
 assert.equal(state.watch_plan.agreement_id,p.accept.payload.agreement_id);
 for(const leg of ['first','second']) {
  const start=state.ready_event.payload.observation_start.find(x=>x.chain_profile===terms[leg].chain_profile);
  assert.equal(state.watch_plan[leg].chain_profile,terms[leg].chain_profile);
  assert.equal(state.watch_plan[leg].script_pubkey,`0020${hash(htlcScript(terms[leg],terms.secret_hash))}`);
  assert.equal(state.watch_plan[leg].from_height,'0');assert.equal(state.watch_plan[leg].from_block_hash,start.block_hash);
 }
 const source=p.funding_preparation[g.leg];
 for(const field of ['frozen_funding','funding_input_locators','staged_at_utc'])assert.deepEqual(state[field],source[field]);
 verifyFunding({...state,funding_released:false,pending_funds:0},BigInt(terms[g.leg].amount),htlcScript(terms[g.leg],terms.secret_hash));
 if(g.leg==='first') {assert(state.initiator_secret);assert.equal(state.initiator_secret.secret_hash,terms.secret_hash);}
 else {assert.equal(state.initiator_secret,undefined);assert.deepEqual(state.first_funding_notice_event,source.peer_first_funding_notice);assert.equal(state.first_funding_notice_event.payload.txid,p.funding_preparation.first.frozen_funding.txid);}
 for(const [trade,id,sealed,sent] of disk.sealed_rows[2]) {
  const action=decode(['action',trade,id],sealed);assert([0,1].includes(sent));
  assert(['TAKE','ACCEPT','READY','FUNDING_NOTICE'].includes(action.type));
  assert.equal(action.type,action.event.message_type);assert.equal(action.event.event_id,id);verifySigned(action.event);
 }
 const target=disk.sealed_rows[2].filter(x=>x[0]===p.trade_id&&x[1]===g.event.event_id);assert(target.length<=1);
 if(target.length) {
  assert.deepEqual(state.local_funding_notice_event,g.event);assert.equal(state.local_funding_notice_event_id,g.event.event_id);
  assert.deepEqual(decode(['action',p.trade_id,g.event.event_id],target[0][2]),{type:'FUNDING_NOTICE',event:g.event});
  notice(g.event,g,p,state);
 } else {assert.equal(state.local_funding_notice_event,undefined);assert.equal(state.local_funding_notice_event_id,undefined);}
 return {states,state,sent:target.length?target[0][3]:null};
}
function open(disk,g,p) {
 assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
 assert.equal(disk.current_digest,disk.actual_digest);assert.equal(disk.pending,null);
 const [epoch,trades,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);assert(Number.isSafeInteger(epoch)&&epoch>0);
 assert.deepEqual(disk.trades,trades.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(disk.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const decode=(aad,sealed)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,g.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 return frozen(disk,g,p,{states:new Map(trades.map(([id,revision,sealed])=>[id,decode(['state',id,revision],sealed)])),decode,signed});
}
function preparation(g,p) {
 const before=open(g.native_before_disk,g,p),after=open(g.native_after_disk,g,p),expected=structuredClone(before.state);
 assert.equal(before.sent,null);assert.equal(after.sent,0);assert.deepEqual(g.native_after_disk,g.source_before);
 assert.deepEqual(g.native_prepared.funding_notice_preparations,[{trade_id:p.trade_id,status:'prepared'}]);
 for(const field of ['funding_dispatches','refund_dispatches','cancel_dispatches','cpfp_dispatches','first_redeem_dispatches','second_redeem_dispatches'])assert.deepEqual(g.native_prepared[field],[]);
 const [start,end]=g.native_window_utc;assert(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start<=end);
 assert(start>=Number(p.order.created_at)&&end<Number(p.order.expires_at)&&end<Number(p.accept.payload.settlement.deadlines[`${g.leg}_funding_utc`]));
 for(const leg of ['first','second']) {
  const chain=p.accept.payload.settlement[leg].chain_profile===p.order.payload.context.base_chain_profile?'purity':'bitcoin';
  const tip=g.native_chain_tips[chain],old=before.state.watch_cursors[leg],next=after.state.watch_cursors[leg],observed=Number(next.observed_at_utc);
  assert.equal(old.tip_hash,tip.hash);assert.equal(Number(old.tip_height),tip.height);assert.equal(Number(old.next_height),tip.height+1);
  assert(Number.isSafeInteger(observed)&&observed>=start&&observed<=end&&observed>=Number(old.observed_at_utc));
  assert.deepEqual(next,{...old,observed_at_utc:String(observed)});expected.watch_cursors[leg]=next;
 }
 assert.deepEqual(after.state,{...expected,local_funding_notice_event:g.event,local_funding_notice_event_id:g.event.event_id});
 for(const old of g.native_before_disk.sealed_rows[1]) {
  const next=g.native_after_disk.sealed_rows[1].find(x=>x[0]===old[0]);
  if(old[0]===p.trade_id)assert.equal(next[1],old[1]+3);else assert.deepEqual(next,old);
 }
 const old=g.native_before_disk.sealed_rows[2],fresh=g.native_after_disk.sealed_rows[2].filter(x=>!old.some(y=>y[0]===x[0]&&y[1]===x[1]));
 assert.equal(fresh.length,1);assert.equal(fresh[0][1],g.event.event_id);assert.equal(fresh[0][3],0);
 const expectedOutbox=[...old,fresh[0]].sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
 assert.deepEqual(g.native_after_disk.sealed_rows[2],expectedOutbox);
}
function clean(value) {
 if(value===null||typeof value!=='object')return value;
 assert.equal(value.secret_hex,undefined);
 if(Array.isArray(value))return value.map(clean);
 return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='sealed_rows').map(([key,child])=>[key,clean(child)]));
}
async function verifyPrivate(p) {
 assert.equal(p.native_funding_notice_dispatch.length,2);const legs=new Set();
 for(const g of p.native_funding_notice_dispatch){assert(!legs.has(g.leg));legs.add(g.leg);preparation(g,p);}
 assert.deepEqual([...legs].sort(),['first','second']);
 return verifyNativeReadyDispatch([{...p,ready:p.final.map(final=>({final}))}],'FUNDING_NOTICE',frozen);
}
function publicBody(p) {
 assert.deepEqual(clean(p),p);assert(!JSON.stringify(p).includes('sealed_rows'));walk(p,p);assert.equal(secrets.size,0);
 const {funding_notice_native_verification:proof,...body}=p;
 assert.equal(hash(jcs(body)),proof.public_input_sha256);assert.match(proof.private_input_sha256,/^[0-9a-f]{64}$/);
 assert.equal(proof.status,'passed');assert.equal(proof.secret_records_kept_local,true);
 const expected={directions:1,network_windows:6,supervised_kills:2,completed_native_cycles:14,delivered_ciphertexts:16,message_type:'FUNDING_NOTICE'};
 for(const [key,value] of Object.entries(expected))assert.equal(proof.transport_check[key],value);
 assert.equal(proof.tamper_rejections,46);assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
 assert.equal(p.native_funding_notice_dispatch.length,2);
 const legs=new Set();
 for(const g of p.native_funding_notice_dispatch) {
  assert(!legs.has(g.leg));legs.add(g.leg);assert.equal(g.event.message_type,'FUNDING_NOTICE');
  const term=p.accept.payload.settlement[g.leg],source=p.funding_preparation[g.leg],party=g.key_byte-41;
  verifyFunding(source,BigInt(term.amount),htlcScript(term,p.accept.payload.settlement.secret_hash));
  notice(g.event,g,p,{...source,ready_event:p.final[party].ready_event,peer_ready_event:p.final[1-party].ready_event});
  assert.equal(g.rows.length,3);
  for(const row of g.rows)assert(row.window_utc[1]<Number(p.order.expires_at)&&row.window_utc[1]<Number(term===p.accept.payload.settlement.first?p.accept.payload.settlement.deadlines.first_funding_utc:p.accept.payload.settlement.deadlines.second_funding_utc));
 }
 assert.deepEqual([...legs].sort(),['first','second']);
}
async function publicDeliveries(p) {
 let count=0;
 for(const g of p.native_funding_notice_dispatch)for(const row of g.rows)for(const entries of row.deliveries)for(const entry of entries) {
  assert.deepEqual(entry.inner,g.event);signed(entry.inner);signed(entry.outer);
  const {event_id,signature,payload:M0,...header}=entry.outer,{enc,ciphertext,...encryption}=M0;
  assert.equal(header.message_type,'PRIVATE');
  for(const field of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(header[field],g.event[field]);
  assert.equal(encryption.recipient_mailbox,g.contact.recipient_mailbox);assert.equal(encryption.recipient_key_id,g.contact.recipient_key_id);
  assert.equal(encryption.padding_mode,'bucket-1024');
  const key=Buffer.alloc(32);key[31]=g.key_byte===41?22:21;
  const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
  const recipientKey=await suite.kem.importKey('raw',key,false);
  const context=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),
   info:jcs({domain:'Purity/Private/v1',network_context:header.network_context,...encryption})});
  const plain=Buffer.from(await context.open(Buffer.from(ciphertext,'base64url'),jcs({header,encryption,enc}))),n=plain.readUInt32BE();
  assert(n<=16384&&n+4<=plain.length&&plain.length%1024===0);assert(plain.subarray(n+4).every(x=>x===0));
  assert(jcs(g.event).equals(plain.subarray(4,n+4)));count++;
 }
 assert.equal(count,16);return count;
}
try {
 if(process.argv[2]==='--local-input') {
  const p=JSON.parse(readFileSync(0,'utf8')),privateDigest=hash(jcs(p));walk(p,p);
  const result=await verifyPrivate(p);assert.equal(secrets.size,1);let negatives=0;
  for(let group=0;group<2;group++)for(let row=0;row<3;row++)for(const mutate of [
   x=>{x.rows[row].invocations.at(-1).cycle.relay_outbox[0].status.accepted_relays=1;},
   x=>{x.rows[row].chain_tips.purity.hash='00'.repeat(32);},
   x=>{x.rows[row].invocations[0].after_disk.outbox[0].sent=9;},
   x=>{x.rows[row].deliveries[0][0].outer.signature='00'.repeat(64);},
   x=>{x.rows[row].window_utc[1]=Number(x.event.expires_at);},
   x=>{x.rows[row].proxies[0].find(y=>y.event==='upstream_ack').disposition='invented';}]) {
   const bad=structuredClone(p);mutate(bad.native_funding_notice_dispatch[group]);await assert.rejects(verifyPrivate(bad));negatives++;
  }
  for(let group=0;group<2;group++)for(const mutate of [
   x=>{x.native_prepared.funding_dispatches=[{}];},x=>{x.native_window_utc[1]=x.native_window_utc[0]-1;},
   x=>{x.event.payload.txid='00'.repeat(32);},x=>{x.native_after_disk.sealed_rows[0]++;},
   x=>{x.source_after.actual_digest='00'.repeat(32);}]) {
   const bad=structuredClone(p);mutate(bad.native_funding_notice_dispatch[group]);await assert.rejects(verifyPrivate(bad));negatives++;
  }
  assert.equal(negatives,46);
  const saved=clean(p),encoded=JSON.stringify(saved);assert(!encoded.includes('sealed_rows'));
  for(const secret of secrets)assert(!encoded.includes(secret));
  saved.funding_notice_native_verification={status:'passed',private_input_sha256:privateDigest,public_input_sha256:hash(jcs(saved)),
   transport_check:result,tamper_rejections:negatives,secret_records_kept_local:true,
   limits:'Full private snapshots verified locally over stdin, then removed. Public proof cannot reconstruct private states; rerun the node fixture. No full Phase 5 gate or mainnet approval.'};
  console.log(JSON.stringify(saved));
 } else {
  assert.equal(process.argv[2],'--public-reports');const reports=process.argv.slice(3).map(path=>JSON.parse(readFileSync(path)));assert.equal(reports.length,2);
  const directions=new Set();let negatives=0,publications=0,ciphertextNegatives=0;
  for(const p of reports) {
   assert.equal(typeof p.reverse,'boolean');assert(!directions.has(p.reverse));directions.add(p.reverse);publicBody(p);
   publications+=await publicDeliveries(p);
   for(const mutate of [x=>{x.native_funding_notice_dispatch[0].event.payload.amount='1';},
    x=>{x.funding_notice_native_verification.transport_check.supervised_kills=0;},
    x=>{x.native_funding_notice_dispatch[0].rows[0].source_before={sealed_rows:[]};},
    x=>{x.funding_preparation.first.frozen_funding.txid='00'.repeat(32);}]) {
    const bad=structuredClone(p);mutate(bad);assert.throws(()=>publicBody(bad));negatives++;
   }
   for(let group=0;group<2;group++) {
    const proved=new Set(signatures),bad=structuredClone(p),g=bad.native_funding_notice_dispatch[group];
    const outer=g.rows[0].deliveries[0][0].outer,bytes=Buffer.from(outer.payload.ciphertext,'base64url');
    bytes[bytes.length-1]^=1;outer.payload.ciphertext=bytes.toString('base64url');
    const {event_id,signature,...body}=outer,tag=sha(Buffer.from(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`));
    outer.event_id=hash(Buffer.concat([tag,tag,jcs(body)]));const key=Buffer.alloc(32);key[31]=g.key_byte-40;
    outer.signature=Buffer.from(schnorr.sign(Buffer.from(outer.event_id,'hex'),key)).toString('hex');
    await assert.rejects(publicDeliveries(bad));negatives++;ciphertextNegatives++;
    signatures.clear();for(const id of proved)signatures.add(id);
   }
  }
  console.log(JSON.stringify({status:'passed',directions:directions.size,network_windows:12,supervised_kills:4,
   delivered_ciphertexts:publications,independent_hpke_decryptions:publications,unique_public_signed_events:signatures.size,
   public_tamper_rejections:negatives,authenticated_ciphertext_tamper_rejections:ciphertextNegatives,
   limits:'Public signatures, frozen funding transactions and local receipts verified. Private state requires rerunning both node fixtures; not a full Phase 5 gate.'}));
 }
} catch(error) {
 console.error(JSON.stringify({status:'rejected',name:error.name,code:error.code??null,
  location:String(error.stack).split('\n').find(line=>line.trim().startsWith('at '))??null}));process.exitCode=1;
}

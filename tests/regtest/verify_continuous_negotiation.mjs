import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {verifyFunding,htlcScript,verifyRedeem} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const tagged=(tag,b)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,b]));};
const digest=(tag,v)=>tagged(tag,Buffer.from(canonicalize(v))).toString('hex');
let signatures=0,fundingSignatures=0,redeemSignatures=0,tamperedFunding=0,tamperedRedeem=0;const unique=new Set();const reports=[];
function walk(value) {
 if(!value || typeof value!=='object')return;
 assert(!Object.hasOwn(value,'secret_hex'),'private preimage must not appear in a public report');
 if(value.event_id && value.signature && value.message_type) {
  const {event_id,signature,...body}=value;
  assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
  signatures++;unique.add(event_id);
 }
 for(const v of Object.values(value))walk(v);
}
const sources=process.argv.slice(2);
assert(sources.length>0,'provide saved continuous negotiation reports');
for(const path of sources) {
 const p=JSON.parse(readFileSync(path));
 assert.equal(typeof p.reverse,'boolean');
 const {order,take,accept}=p;
 assert.equal(take.payload.order_id,order.event_id);assert.equal(accept.payload.order_id,order.event_id);assert.equal(accept.payload.take_id,take.event_id);
 assert.equal(accept.author_pubkey,order.author_pubkey);assert.equal(accept.payload.settlement.taker_pubkey,take.author_pubkey);
 const terms=accept.payload.settlement;
 assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 const trade=tagged('Purity/Trade/v1',Buffer.concat([Buffer.from(order.event_id,'hex'),Buffer.from(take.event_id,'hex'),Buffer.from(accept.nonce,'hex')])).toString('hex');
 assert.equal(p.trade_id,trade);assert.equal(terms.trade_id,trade);assert.equal(terms.order_id,order.event_id);assert.equal(terms.take_id,take.event_id);
 assert.equal(terms.initiator_party,p.reverse?'taker':'maker');
 assert.equal(take.network_context,order.network_context);assert.equal(accept.network_context,order.network_context);
 assert.deepEqual(terms.context,order.payload.context);assert.equal(order.network_context,digest('Purity/NetworkContext/v1',terms.context));
 const fill=BigInt(take.payload.fill_amount),N=BigInt(order.payload.price.N),D=BigInt(order.payload.price.D)*100000000n;
 assert.equal((fill*N)%D,0n);assert.equal(take.payload.base_amount,fill.toString());assert.equal(take.payload.quote_amount,(fill*N/D).toString());
 assert.equal(accept.payload.fill_amount,take.payload.fill_amount);
 assert.deepEqual(p.maker_draft.transcript,p.taker_draft.transcript);
 if(p.native_secret) {
  const secret=p.native_secret,creator=p.reverse?1:0;
  assert.equal(secret.creator_party,terms.initiator_party);
  assert.equal(secret.reference_id,p.reverse?'11'.repeat(32):take.event_id);
  assert.match(secret.handle.secret_hash,/^[0-9a-f]{64}$/);
  assert.equal(secret.handle.secret_hash,terms.secret_hash);
  assert.equal(secret.fixture_hash_replaced,true);
  assert.notEqual(secret.handle.secret_hash,sha(Buffer.alloc(32,7)).toString('hex'));
  const storage=digest('Purity/LocalSwapSecret/v1',{
   order_id:order.event_id,network_context:order.network_context,
   creator_party:terms.initiator_party,creator_pubkey:p.reverse?take.author_pubkey:order.author_pubkey,
   reference_id:secret.reference_id,
  });
  assert.equal(secret.handle.storage_id,storage);
  assert.equal(secret.vault.local_secret_hash,terms.secret_hash);
  assert.deepEqual(secret.after_withdrawal_vault,secret.vault);
  for(const pair of [[p.maker_draft,p.taker_draft],p.final,p.after_withdrawal]) {
   assert.equal(pair[creator].initiator_secret_hash,terms.secret_hash);
   assert.equal(pair[creator].local_secret_storage_id,storage);
   assert.equal(pair[1-creator].initiator_secret_hash,null);
  }
  if(p.reverse)assert.equal(take.payload.secret_hash,terms.secret_hash);
  let handles=0;
  for(const stage of p.stages)for(let party=0;party<2;party++)for(const row of stage.cycles[party])
   for(const item of row.order_negotiations)if(item.operation==='prepare_secret' && typeof item.status==='object') {
    assert.equal(party,creator);assert.deepEqual(item.status,secret.handle);handles++;
   }
  assert(handles>=2,'restart must reuse the original public handle');
 }
 const stages=['create-take-only','withdraw-take-creation','deliver-take-passive-maker','approve-accept-no-send','withdraw-accept-approval','deliver-original-accept','independent-ready-creation-only','send-original-ready','withdraw-restart-keep-observing'];
 assert.deepEqual(p.stages.map(s=>s.stage),stages);
 let cycles=0;const seen=new Set();
 for(const stage of p.stages) for(const rows of stage.cycles) {
  assert(rows.length>=3);
  for(const row of rows) {
   cycles++;assert.equal(row.backend_errors,0);
   const network=row.order_negotiations.filter(i=>['receive','send_take','send_accept','receive_control','send_ready'].includes(i.operation));
   assert(network.length<=1);
   for(const item of network) {seen.add(item.relay_index);if(typeof item.status==='object')assert((item.status.attempts??0)<=1);}
   for(const item of row.order_negotiations) if(item.operation==='prepare_take' && typeof item.status==='object')assert.equal(item.status.take_id,take.event_id);
   for(const item of row.order_negotiations) if(item.operation==='prepare_accept' && typeof item.status==='object') {assert.equal(item.status.accept_id,accept.event_id);assert.equal(item.status.trade_id,trade);}
   for(const field of ['funding_dispatches','second_redeem_dispatches','first_redeem_dispatches','refund_dispatches','cancel_dispatches','cpfp_dispatches'])assert.deepEqual(row[field],[]);
   if(['create-take-only','withdraw-take-creation','approve-accept-no-send','withdraw-accept-approval'].includes(stage.stage))assert(!network.some(i=>i.operation==='send_accept'));
   if(stage.stage==='independent-ready-creation-only' || stage.stage==='withdraw-restart-keep-observing')assert(!network.some(i=>i.operation==='send_ready'));
  }
 }
 assert.deepEqual([...seen].sort(),[0,1,2]);
 for(let i=0;i<2;i++) {
  const f=p.final[i],after=p.after_withdrawal[i];
  assert(f.peer_ready_event_id);assert.equal(f.peer_ready_event_id,p.final[1-i].ready_event.event_id);
  assert.deepEqual(f.ready_event,after.ready_event);assert.equal(f.own_frozen,false);assert.equal(f.funding_released,false);assert.equal(after.own_frozen,false);assert.equal(after.funding_released,false);
  assert.deepEqual(f.transcript.order,order);assert.deepEqual(f.transcript.take,take);assert.deepEqual(f.transcript.accept,accept);
 }
 for(const relay of p.relay_deliveries)for(const party of ['maker','taker'])for(const delivery of relay[party]) {
  const {inner,outer}=delivery;
  for(const field of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(outer[field],inner[field]);
 }
 if(p.funding_preparation) {
  const f=p.funding_preparation;assert(p.native_secret);
  assert.equal(f.creator_index,p.reverse?1:0);assert.equal(f.second_mempool_empty,true);
  for(const leg of ['first','second']) {
   const term=terms[leg];const script=htlcScript(term,terms.secret_hash);
   verifyFunding(f[leg],BigInt(term.amount),script);
   fundingSignatures++;
   const changed=structuredClone(f[leg]);changed.frozen_funding.prevouts[0].amount_sat=(BigInt(changed.frozen_funding.prevouts[0].amount_sat)+1n).toString();
   assert.throws(()=>verifyFunding(changed,BigInt(term.amount),script),/BIP143 funding signature/);
   tamperedFunding++;
  }
  for(const leg of ['first','second']) {
   assert.deepEqual(f[leg].frozen_funding,f[`${leg}_restarted`].frozen_funding);
   assert.equal(f[leg].staged_at_utc,f[`${leg}_restarted`].staged_at_utc);
  }
  assert.equal(f.first.initiator_secret_hash,terms.secret_hash);
  assert.equal(f.second.initiator_secret_hash,null);
  const stages=['funding-preparation-disabled','funding-preparation-fee-cap','first-funding-prepared',
   'first-preparation-withdrawn','first-preparation-restarted','first-funding-queued-and-noticed',
   'participant-funding-prepared','participant-preparation-withdrawn','participant-preparation-restarted'];
  if(p.checkpoint_funding_notice_intake?.leg==='first') {
   stages.splice(6,0,'first-notice-intake-resumed');
   const resumed=f.stages.find(s=>s.stage==='first-notice-intake-resumed');assert(resumed);
   for(const rows of resumed.cycles)for(const row of rows)assert.deepEqual(row.funding_preparations,[]);
   assert(resumed.cycles[1-f.creator_index].some(row=>
    row.relay_inbox.some(item=>item.status?.changed>0)||
    row.order_negotiations.some(item=>item.operation==='receive_control'&&item.status?.changed>0)));
  }
  assert.deepEqual(f.stages.map(s=>s.stage),stages);
  let frozenFirst=false,frozenSecond=false,firstBroadcast=false;
  for(const stage of f.stages)for(let party=0;party<2;party++)for(const row of stage.cycles[party]) {
   assert.equal(row.backend_errors,0);
   if(!stages.slice(5).includes(stage.stage)) {
    assert.deepEqual(row.funding_queues,[]);assert.deepEqual(row.funding_dispatches,[]);
   }
   if(party!==f.creator_index) {assert.deepEqual(row.funding_queues,[]);assert.deepEqual(row.funding_dispatches,[]);}
   for(const item of row.funding_preparations) {
    assert.equal(item.trade_id,trade);
    if(item.status?.Frozen) {
     const expected=party===f.creator_index?f.first:f.second;
     assert.equal(item.status.Frozen.txid,expected.frozen_funding.txid);
     if(party===f.creator_index)frozenFirst=true;else frozenSecond=true;
    }
    if(item.status?.AlreadyFrozen)assert.equal(item.status.AlreadyFrozen.txid,(party===f.creator_index?f.first:f.second).frozen_funding.txid);
   }
   if(row.funding_dispatches.some(item=>item.status==='broadcast_accepted'))firstBroadcast=true;
   for(const field of ['second_redeem_dispatches','first_redeem_dispatches','refund_dispatches','cancel_dispatches','cpfp_dispatches'])assert.deepEqual(row[field],[]);
  }
  assert(frozenFirst && frozenSecond && firstBroadcast);
  assert.equal(f.second.peer_first_funding_notice.payload.txid,f.first.frozen_funding.txid);
  assert.equal(f.second.peer_first_funding_notice.payload.trade_id,trade);
 }
 if(p.settlement) {
  const s=p.settlement;const f=p.funding_preparation;const creator=s.creator_index;const participant=1-creator;
  assert.equal(creator,f.creator_index);assert.equal(s.secret_source,'bound_encrypted_journal');assert.deepEqual(s.private_secret_files,[]);
  assert.equal(s.before_reveal.secret_exposure_possible,false);assert.equal(s.prepared_reveal.secret_exposure_possible,true);
  assert.equal(s.prepared_reveal.queued_second_redeem_txid,s.restarted_reveal.queued_second_redeem_txid);
  assert.equal(s.second_redeem.txid,s.prepared_reveal.queued_second_redeem_txid);
  assert.equal(s.first_redeem.txid,s.confirmed[participant].queued_first_redeem_txid);
  assert(s.confirmed[creator].second_redeem_confirmation);assert(s.confirmed[participant].first_redeem_confirmation);
  const secondSecret=verifyRedeem(s.second_redeem,terms.second,f.second.frozen_funding.txid,terms.secret_hash);
  assert.equal(verifyRedeem(s.first_redeem,terms.first,f.first.frozen_funding.txid,terms.secret_hash),secondSecret);
  redeemSignatures+=2;
  for(const [raw,term,id] of [[s.first_redeem,terms.first,f.first.frozen_funding.txid],[s.second_redeem,terms.second,f.second.frozen_funding.txid]]) {
   const changed={...term,amount:(BigInt(term.amount)+1n).toString()};
   assert.throws(()=>verifyRedeem(raw,changed,id,terms.secret_hash),/BIP143 redeem signature/);
   tamperedRedeem++;
  }
  assert.deepEqual(s.stages.map(x=>x.stage),['second-funding-queued-without-broadcast','second-funding-broadcast-and-noticed',
   'second-funding-confirmed-reveal-disabled','native-second-redeem-prepared-without-broadcast',
   'native-second-redeem-preparation-withdrawn','native-second-redeem-preparation-restarted',
   'native-second-redeem-broadcast-secret-observed','native-first-redeem-broadcast','native-both-redeems-confirmed']);
  let firstBroadcast=false,secondBroadcast=false;
  for(const stage of s.stages)for(let party=0;party<2;party++)for(const row of stage.cycles[party]) {
   assert.equal(row.backend_errors,0);
   for(const field of ['refund_dispatches','cancel_dispatches','cpfp_dispatches'])assert.deepEqual(row[field],[]);
   if(row.first_redeem_dispatches.some(x=>x.status==='broadcast_accepted'))firstBroadcast=true;
   if(row.second_redeem_dispatches.some(x=>x.status==='broadcast_accepted'))secondBroadcast=true;
   if(!['native-second-redeem-broadcast-secret-observed','native-first-redeem-broadcast','native-both-redeems-confirmed'].includes(stage.stage)) {
    assert(!row.second_redeem_dispatches.some(x=>x.status==='broadcast_accepted'));
    assert(!row.first_redeem_dispatches.some(x=>x.status==='broadcast_accepted'));
   }
  }
  assert(firstBroadcast && secondBroadcast);
 }
 walk(p);reports.push({path,cycles,funding_cycles:p.funding_preparation?.stages.reduce((n,stage)=>n+stage.cycles.reduce((sum,rows)=>sum+rows.length,0),0)??0,settlement_cycles:p.settlement?.stages.reduce((n,stage)=>n+stage.cycles.reduce((sum,rows)=>sum+rows.length,0),0)??0,assertions:'passed'});
}
const result={reports,signature_checks:signatures,unique_events:unique.size,funding_signatures:fundingSignatures,
 redeem_signatures:redeemSignatures,tampered_funding_rejections:tamperedFunding,tampered_redeem_rejections:tamperedRedeem,
 duplicate_checks_not_independent_tests:true};
console.log(JSON.stringify(result));

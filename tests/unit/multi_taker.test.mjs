import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {fixtureInputs, verifyNegotiations, verifyLocalProposals} from '../regtest/verify_multi_taker.mjs';

const events=JSON.parse(readFileSync('test-vectors/events.json'));
const hash=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=hash(Buffer.from(tag));return hash(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
function signed(type,payload,key,nonce,order) {
 const body={protocol:'purity-order',protocol_version:'1',message_type:type,
  network_context:order.network_context,author_pubkey:Buffer.from(schnorr.getPublicKey(key)).toString('hex'),
  created_at:order.created_at,expires_at:order.expires_at,nonce,extensions:[],payload};
 const event_id=digest(`Purity/purity-order/1/${type}`,body);
 return {...body,event_id,signature:Buffer.from(schnorr.sign(Buffer.from(event_id,'hex'),key)).toString('hex')};
}
function example(selectedEvents=events) {
 const {order,proposals,terms}=fixtureInputs(selectedEvents);
 const trades=proposals.map((p,i)=>{
  const key=Buffer.alloc(32);key[31]=i+2;
  const take=signed('TAKE',{...p,order_id:order.event_id,base_amount:'50000000',quote_amount:'50000',...(order.payload.initiator_party==='taker'?{secret_hash:`${i+6}`.repeat(64)}:{})},key,`${i+1}`.repeat(64),order);
  const nonce=`${i+4}`.repeat(64);
  const h=hash(Buffer.from('Purity/Trade/v1'));
  const trade_id=hash(Buffer.concat([h,h,Buffer.from(order.event_id+take.event_id+nonce,'hex')])).toString('hex');
  const settlement={...terms[i],secret_hash:`${i+6}`.repeat(64),trade_id,order_id:order.event_id,
   take_id:take.event_id,context:order.payload.context,maker_pubkey:order.author_pubkey,taker_pubkey:take.author_pubkey};
  const makerKey=Buffer.alloc(32);makerKey[31]=1;
  const accept=signed('ACCEPT',{order_id:order.event_id,take_id:take.event_id,trade_id,
   fill_amount:'50000000',price:order.payload.price,settlement,agreement_id:digest('Purity/Settlement/v1',settlement),
   reservation_deadline:String(Number(order.created_at)+250)},makerKey,nonce,order);
  return {take,accept};
 });
 return {order,trades};
}
test('two independent takers bind half fills to distinct identities, keys and secrets',()=>{
 verifyNegotiations(example());
});
test('a second intent from the same taker cannot prove an independent counterparty',()=>{
 const p=example();p.trades[1]=structuredClone(p.trades[0]);
 assert.throws(()=>verifyNegotiations(p));
});
test('valid signatures do not replace amount and agreement binding checks',()=>{
 for(const mutate of [p=>{p.trades[1].accept.payload.agreement_id='00'.repeat(32);},
  p=>{p.trades[1].take.payload.quote_amount='50001';},
  p=>{p.trades[1].accept.payload.settlement.taker_pubkey=p.trades[0].take.author_pubkey;}]) {
  const p=example();mutate(p);
  // Re-sign the mutated bytes so rejection must come from protocol bindings.
  for(const field of ['take','accept']) {
   const e=p.trades[1][field],key=Buffer.alloc(32);key[31]=field==='take'?3:1;
   p.trades[1][field]=signed(e.message_type,e.payload,key,e.nonce,p.order);
  }
  assert.throws(()=>verifyNegotiations(p));
 }
});

test('private receipt proposals bind independent signatures, actual chain positions and creation-only consent',()=>{
 const p=JSON.parse(readFileSync('tests/fixtures/protocol-history/phase6-live-receipt-artifacts-2026-10-07/forward.json'));
 p.local_receipt_proposals=[];
 const negatives=['deny','wrong_id','wrong_identity','invalid_ttl','recovery','advance_first','advance_second'];
 for(let index=0;index<2;index++)for(const party of [0,1]) {
  for(const kind of negatives)p.local_receipt_proposals.push({trade_index:index,party,kind,
   receipt:{error:'State'},outbox_before:'aa',outbox_after:'aa',public_receipt_signing_or_publication:false,
   local_receipt_proposals:null,pending_proposals:[],approval_calls:['wrong_identity','invalid_ttl','recovery'].includes(kind)?0:1,
   ...(kind.startsWith('advance_')?{advanced_chain:'purity',approval_boundary_fired:true,
    tip_before:p.chains.purity.profile.identity.genesis_hash,tip_after:p.chains.purity.profile.identity.anchor_hash}: {})});
  const candidate=p.live_receipts[index*2+party].receipt,key=Buffer.alloc(32);key[31]=party===0?1:index+2;
  const body={protocol:'purity-swap',protocol_version:'1',message_type:'RECEIPT_PROPOSE',network_context:p.order.network_context,
   author_pubkey:Buffer.from(schnorr.getPublicKey(key)).toString('hex'),created_at:p.order.created_at,expires_at:p.order.expires_at,
   nonce:String(index*2+party+1).repeat(64),extensions:[],payload:{trade_id:candidate.receipt_body.trade_id,
   agreement_id:candidate.receipt_body.agreement_id,receipt_id:candidate.receipt_id,receipt_body:candidate.receipt_body}};
  const event_id=digest('Purity/purity-swap/1/RECEIPT_PROPOSE',body);
  const e={...body,event_id,signature:Buffer.from(schnorr.sign(Buffer.from(event_id,'hex'),key)).toString('hex')};
  const made={trade_index:index,party,kind:'created',receipt:{proposal_event:e},approval_calls:1,
   signing_or_publication:true,public_receipt_signing_or_publication:false,local_receipt_proposals:[{event:e,approved_at_utc:e.created_at,
   first_tip:Buffer.from(candidate.review.first.tip).toString('hex'),second_tip:Buffer.from(candidate.review.second.tip).toString('hex')}],
   pending_proposals:[{id:event_id,payload:{type:'RECEIPT_PROPOSE',event:e}}],revision_before:1,revision_after:2,
   state_without_local_proposals_before:'aa',state_without_local_proposals_after:'aa',ordinary_outbox_before:'aa',ordinary_outbox_after:'aa'};
  p.local_receipt_proposals.push(made,{...structuredClone(made),kind:'restart_reuse',approval_calls:0,
   state_before:'bb',state_after:'bb',outbox_before:'cc',outbox_after:'cc'});
 }
 assert.deepEqual(verifyLocalProposals(p),{local_proposals:4,proposal_rejections:28,proposal_restart_reuse:4});
 for(const mutate of [e=>{e.author_pubkey=p.trades[0].take.author_pubkey;},
  e=>{e.payload.receipt_body.quote_amount='1';},e=>{e.payload.receipt_body.first.block_mtp='1';},
  e=>{e.payload.receipt_body.first.redeem_txid='ab'.repeat(32);},e=>{e.payload.receipt_body.price.N='1';}]) {
  const copy=structuredClone(p),row=copy.local_receipt_proposals.find(r=>r.kind==='created');
  const {signature,event_id,...body}=row.receipt.proposal_event;mutate(body);
  body.payload.receipt_id=digest('Purity/Receipt/v1',body.payload.receipt_body);
  const key=Buffer.alloc(32);key[31]=body.author_pubkey===p.order.author_pubkey?1:2;
  const id=digest('Purity/purity-swap/1/RECEIPT_PROPOSE',body),e={...body,event_id:id,signature:Buffer.from(schnorr.sign(Buffer.from(id,'hex'),key)).toString('hex')};
  row.receipt.proposal_event=e;row.local_receipt_proposals[0].event=e;row.pending_proposals=[{id,payload:{type:'RECEIPT_PROPOSE',event:e}}];
  const again=copy.local_receipt_proposals.find(r=>r.kind==='restart_reuse');again.receipt.proposal_event=e;
  assert.throws(()=>verifyLocalProposals(copy));
 }
});


function directionExample(side,initiator) {
 const output=mkdtempSync(join(tmpdir(),'purity-direction-unit-'));
 execFileSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...process.env,
  PURITY_VECTOR_OUTPUT_DIR:output,PURITY_REGTEST_BUY_ORDER:side==='BUY'?'1':'0',
  PURITY_REGTEST_REVERSE_LEGS:initiator==='taker'?'1':'0'}});
 return example(JSON.parse(readFileSync(join(output,'events.json'))));
}

test('both sides and initiator choices keep asset amounts and maker/taker funding directions independent',()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']) {
  const p=directionExample(side,initiator);verifyNegotiations(p);
  assert.equal(p.order.payload.side,side);assert.equal(p.order.payload.initiator_party,initiator);
  for(const trade of p.trades) {
   const terms=trade.accept.payload.settlement,base=(side==='SELL')===(initiator==='maker');
   assert.equal(terms.first.chain_profile,terms.context[base?'base_chain_profile':'quote_chain_profile']);
   assert.equal(terms.first.amount,base?trade.take.payload.base_amount:trade.take.payload.quote_amount);
   assert(BigInt(terms.first.refund_locktime)>BigInt(terms.second.refund_locktime));
  }
 }
});

test('valid ACCEPT signatures cannot silently swap the assets funded by maker and taker',()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']) {
  const p=directionExample(side,initiator),e=p.trades[0].accept;
  const terms=e.payload.settlement,old=structuredClone(terms.first);
  terms.first={...terms.second,refund_locktime:terms.first.refund_locktime};
  terms.second={...old,refund_locktime:terms.second.refund_locktime};
  e.payload.agreement_id=digest('Purity/Settlement/v1',terms);
  const key=Buffer.alloc(32);key[31]=1;
  p.trades[0].accept=signed('ACCEPT',e.payload,key,e.nonce,p.order);
  assert.throws(()=>verifyNegotiations(p));
 }
});


test('the accepted secret commitment must come from the fixed secret creator',()=>{
 for(const side of ['BUY','SELL']) {
  const p=directionExample(side,'taker'),trade=p.trades[0],old=trade.take;
  old.payload.secret_hash='aa'.repeat(32);
  const key=Buffer.alloc(32);key[31]=2;
  trade.take=signed('TAKE',old.payload,key,old.nonce,p.order);
  const accept=trade.accept,terms=accept.payload.settlement;
  const h=hash(Buffer.from('Purity/Trade/v1'));
  const id=hash(Buffer.concat([h,h,Buffer.from(p.order.event_id+trade.take.event_id+accept.nonce,'hex')])).toString('hex');
  terms.take_id=trade.take.event_id;terms.trade_id=id;
  accept.payload.take_id=trade.take.event_id;accept.payload.trade_id=id;accept.payload.agreement_id=digest('Purity/Settlement/v1',terms);
  const maker=Buffer.alloc(32);maker[31]=1;
  trade.accept=signed('ACCEPT',accept.payload,maker,accept.nonce,p.order);
  assert.throws(()=>verifyNegotiations(p));
 }
});

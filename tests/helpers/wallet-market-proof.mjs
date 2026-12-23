import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
const sha=bytes=>createHash('sha256').update(bytes).digest();
const tagged=(tag,data)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,data])).toString('hex');};
export function verifyMarketProof(proof,side,initiator,expectedOrderAmount='100000000'){
 const {order,take,accept}=proof.market_transcript,m=proof.market_ui;
 assert.equal(m.independent_contexts,true);assert.equal(m.public_read_only_oracles,true);
 for(const [kind,event] of [['ORDER',order],['TAKE',take],['ACCEPT',accept]]){
  const {signature,event_id,...body}=event;assert.equal(body.message_type,kind);assert.equal(body.protocol,'purity-order');assert.equal(body.protocol_version,'1');
  assert.equal(event_id,tagged(`Purity/${body.protocol}/${body.protocol_version}/${kind}`,Buffer.from(canonicalize(body))));assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
  assert.equal(m[kind==='ORDER'?'order_id':kind==='TAKE'?'take_id':'accept_id'],event_id);
 }
 assert.equal(order.payload.amount,expectedOrderAmount); assert.equal(order.payload.side,side);assert.equal(order.payload.initiator_party,initiator);assert.equal(take.payload.order_id,order.event_id);assert.equal(accept.author_pubkey,order.author_pubkey);assert.equal(accept.payload.order_id,order.event_id);assert.equal(accept.payload.take_id,take.event_id);
 const terms=accept.payload.settlement;assert.deepEqual(terms,proof.settlement);assert.equal(terms.order_id,order.event_id);assert.equal(terms.take_id,take.event_id);assert.equal(terms.maker_pubkey,order.author_pubkey);assert.equal(terms.taker_pubkey,take.author_pubkey);assert.equal(terms.initiator_party,initiator);assert.deepEqual(terms.context,order.payload.context);assert.equal(order.network_context,tagged('Purity/NetworkContext/v1',Buffer.from(canonicalize(terms.context))));assert.equal(take.network_context,order.network_context);assert.equal(accept.network_context,order.network_context);
 assert.equal(terms.trade_id,tagged('Purity/Trade/v1',Buffer.from(order.event_id+take.event_id+accept.nonce,'hex')));assert.equal(accept.payload.trade_id,terms.trade_id);assert.equal(accept.payload.agreement_id,tagged('Purity/Settlement/v1',Buffer.from(canonicalize(terms))));
 assert.equal(take.payload.fill_amount,'100000000');assert.equal(accept.payload.fill_amount,take.payload.fill_amount);assert.deepEqual(accept.payload.price,order.payload.price);
 return true;
}
export function verifyMarketReceiptProof(proof,expected){
 const receiptId=tagged('Purity/Receipt/v1',Buffer.from(canonicalize(expected))),network=tagged('Purity/NetworkContext/v1',Buffer.from(canonicalize(expected.context)));assert.deepEqual(Object.keys(proof.actors).sort(),['maker','taker']);
 for(const name of ['maker','taker']){
  const a=proof.actors[name],now=BigInt(a.pair.checked_at_utc);assert.equal(a.pair.receipt_id,receiptId);assert.deepEqual(a.pair.receipt_body,expected);
  for(const [field,protocol,type] of [['private_event','purity-swap','RECEIPT_PROPOSE'],['public_event','purity-order','TRADE_RECEIPT']]){
   const {event_id,signature,...body}=a[field];assert.equal(body.protocol,protocol);assert.equal(body.protocol_version,'1');assert.equal(body.message_type,type);assert.equal(body.network_context,network);assert.equal(body.author_pubkey,expected[name+'_pubkey']);
   assert.equal(event_id,tagged(`Purity/${protocol}/1/${type}`,Buffer.from(canonicalize(body))));assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));assert.equal(body.payload.receipt_id,receiptId);assert.deepEqual(body.payload.receipt_body,expected);assert(BigInt(body.created_at)<=now&&now<BigInt(body.expires_at));
  }
  assert.equal(a.pair.maker_event_id,proof.actors.maker.public_event.event_id);assert.equal(a.pair.taker_event_id,proof.actors.taker.public_event.event_id);assert.notEqual(a.pair.maker_event_id,a.pair.taker_event_id);
  for(const key of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(a.pair[key],false);
 }
 return true;
}

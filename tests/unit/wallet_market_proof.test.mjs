import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyMarketProof,verifyMarketReceiptProof} from '../helpers/wallet-market-proof.mjs';
const events=JSON.parse(readFileSync('test-vectors/events.json')).map(v=>v.event),get=kind=>events.find(e=>e.message_type===kind),order=get('ORDER'),take=get('TAKE'),accept=get('ACCEPT');
const proof=()=>({market_ui:{order_id:order.event_id,take_id:take.event_id,accept_id:accept.event_id,independent_contexts:true,public_read_only_oracles:true},market_transcript:{order,take,accept},settlement:accept.payload.settlement});
test('independent JCS and Noble verification accepts the linked market transcript',()=>assert.equal(verifyMarketProof(proof(),order.payload.side,order.payload.initiator_party),true));
test('independent market oracle rejects changed signature, signed amount and identifier',()=>{
 for(const mutate of [p=>p.market_transcript.take.signature='00'.repeat(64),p=>p.market_transcript.order.payload.amount='1',p=>p.market_ui.accept_id='00'.repeat(32)]){const p=structuredClone(proof());mutate(p);assert.throws(()=>verifyMarketProof(p,order.payload.side,order.payload.initiator_party));}
});
test('market oracle binds Core terms, side and role to the signed acceptance',()=>{
 const p=structuredClone(proof());p.settlement.first.amount='1';assert.throws(()=>verifyMarketProof(p,order.payload.side,order.payload.initiator_party));assert.throws(()=>verifyMarketProof(proof(),order.payload.side==='BUY'?'SELL':'BUY',order.payload.initiator_party));assert.throws(()=>verifyMarketProof(proof(),order.payload.side,order.payload.initiator_party==='maker'?'taker':'maker'));
});
test('market oracle requires independent contexts and explicit UI provenance',()=>{for(const key of ['independent_contexts','public_read_only_oracles']){const p=structuredClone(proof());p.market_ui[key]=false;assert.throws(()=>verifyMarketProof(p,order.payload.side,order.payload.initiator_party));}});

import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
function receiptFixture(){
 const publicEvents=events.filter(e=>e.message_type==='TRADE_RECEIPT').map(e=>structuredClone(e)),privateMaker=structuredClone(get('RECEIPT_PROPOSE')),body=privateMaker.payload.receipt_body,clone=structuredClone(privateMaker);delete clone.signature;delete clone.event_id;clone.author_pubkey=body.taker_pubkey;clone.nonce='fd'.repeat(32);clone.payload.sender_role='Participant';
 const tag=createHash('sha256').update('Purity/purity-swap/1/RECEIPT_PROPOSE').digest(),id=createHash('sha256').update(tag).update(tag).update(canonicalize(clone)).digest(),privateTaker={...clone,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,Buffer.from('00'.repeat(31)+'02','hex'),Buffer.alloc(32))).toString('hex')};
 const actors={};for(const [i,name] of ['maker','taker'].entries())actors[name]={private_event:i===0?privateMaker:privateTaker,public_event:publicEvents[i],pair:{receipt_id:privateMaker.payload.receipt_id,receipt_body:body,maker_event_id:publicEvents[0].event_id,taker_event_id:publicEvents[1].event_id,checked_at_utc:String(BigInt(publicEvents[0].created_at)+1n),funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false}};
 return {proof:{actors},body};
}
test('receipt oracle independently verifies private and public signatures against a chain-derived body',()=>{const f=receiptFixture();assert.equal(verifyMarketReceiptProof(f.proof,f.body),true);});
test('receipt oracle rejects valid signed receipts for a different Core transaction or MTP',()=>{for(const field of ['redeem_txid','block_mtp']){const f=receiptFixture(),body=structuredClone(f.body);body.first[field]=field==='block_mtp'?String(BigInt(body.first[field])+1n):'00'.repeat(32);assert.throws(()=>verifyMarketReceiptProof(f.proof,body));}});
test('receipt oracle rejects mismatched pair, forged signature and funding authority',()=>{for(const mutate of [p=>p.actors.maker.pair.taker_event_id='00'.repeat(32),p=>p.actors.taker.public_event.signature='00'.repeat(64),p=>p.actors.maker.pair.funds_authorized=true]){const f=receiptFixture();mutate(f.proof);assert.throws(()=>verifyMarketReceiptProof(f.proof,f.body));}});

test('a forged receipt sample cannot taint a subsequent independent valid sample',()=>{
 const bad=receiptFixture();bad.proof.actors.taker.public_event.signature='00'.repeat(64);assert.throws(()=>verifyMarketReceiptProof(bad.proof,bad.body));const good=receiptFixture();assert.equal(verifyMarketReceiptProof(good.proof,good.body),true);
});

function partialMarketProof(){
 const p=structuredClone(proof()),t=p.market_transcript;
 const tagged=(tag,data)=>{const h=createHash('sha256').update(tag).digest();return createHash('sha256').update(h).update(h).update(data).digest();};
 const sign=(event,key)=>{const {signature,event_id,...body}=event,id=tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,Buffer.from(canonicalize(body)));return {...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,Buffer.from('00'.repeat(31)+key,'hex'),Buffer.alloc(32))).toString('hex')};};
 t.order.payload.amount='200000000';t.order=sign(t.order,'01');t.take.payload.order_id=t.order.event_id;t.take=sign(t.take,'02');
 const a=t.accept,terms=a.payload.settlement;terms.order_id=a.payload.order_id=t.order.event_id;terms.take_id=a.payload.take_id=t.take.event_id;terms.trade_id=a.payload.trade_id=tagged('Purity/Trade/v1',Buffer.from(t.order.event_id+t.take.event_id+a.nonce,'hex')).toString('hex');a.payload.agreement_id=tagged('Purity/Settlement/v1',Buffer.from(canonicalize(terms))).toString('hex');t.accept=sign(a,'01');p.settlement=t.accept.payload.settlement;
 for(const [kind,name] of [['ORDER','order'],['TAKE','take'],['ACCEPT','accept']])p.market_ui[kind==='ORDER'?'order_id':kind==='TAKE'?'take_id':'accept_id']=t[name].event_id;
 return p;
}
test('partial market oracle accepts independently signed two BTC1 order with one BTC1 fill',()=>{const p=partialMarketProof();assert.equal(verifyMarketProof(p,p.market_transcript.order.payload.side,p.market_transcript.order.payload.initiator_party,'200000000'),true);});
test('partial market oracle rejects a valid partial transcript when full order size was expected',()=>{const p=partialMarketProof();assert.throws(()=>verifyMarketProof(p,p.market_transcript.order.payload.side,p.market_transcript.order.payload.initiator_party,'100000000'));});
test('partial market oracle rejects a valid full transcript when partial order size was expected',()=>assert.throws(()=>verifyMarketProof(proof(),order.payload.side,order.payload.initiator_party,'200000000')));

import {verifyMultiTakerMarketProof} from '../helpers/wallet-market-multi-proof.mjs';
import {secp256k1} from '@noble/curves/secp256k1.js';
const marketTag=(tag,data)=>{const h=createHash('sha256').update(tag).digest();return createHash('sha256').update(h).update(h).update(data).digest();};
const marketKey=n=>Buffer.from('00'.repeat(31)+n.toString(16).padStart(2,'0'),'hex');
const marketPub=n=>Buffer.from(secp256k1.getPublicKey(marketKey(n),true)).toString('hex');
const marketScript=n=>'0014'+createHash('ripemd160').update(createHash('sha256').update(Buffer.from(marketPub(n),'hex')).digest()).digest('hex');
function marketSign(event,n){
 const {event_id,signature,...body}=event,id=marketTag(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,Buffer.from(canonicalize(body)));
 return {...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,marketKey(n),Buffer.alloc(32))).toString('hex')};
}
function twoTakerMarketProof(options={}){
 const shared=structuredClone(order);shared.payload.amount='200000000';const firstOrder=marketSign(shared,1),trades=[];
 for(let i=0;i<2;i++){
  const makerKey=options.reused_keys?10:10+i*2,takerKey=6+i*2,identity=i===1&&options.same_taker?2:2+i;
  let currentOrder=firstOrder;if(i===1&&options.other_order){const changed=structuredClone(shared);changed.nonce='ef'.repeat(32);currentOrder=marketSign(changed,1);}
  let currentTake=structuredClone(take);currentTake.nonce=(i===0?'a1':'a2').repeat(32);currentTake.author_pubkey=Buffer.from(schnorr.getPublicKey(marketKey(identity))).toString('hex');currentTake.payload.order_id=currentOrder.event_id;
  for(const [j,keyset] of currentTake.payload.keysets.entries()){keyset.redeem_pubkey=keyset.refund_pubkey=marketPub(takerKey+j);const d=currentTake.payload.destinations.find(d=>d.chain_profile===keyset.chain_profile);d.payout_script=d.refund_script=marketScript(takerKey+j);}
  const secret=createHash('sha256').update(Buffer.alloc(32,options.reused_secret?20:20+i)).digest('hex');if(currentOrder.payload.initiator_party==='taker')currentTake.payload.secret_hash=secret;currentTake=marketSign(currentTake,identity);
  let currentAccept=structuredClone(accept);currentAccept.nonce=(i===0?'b1':'b2').repeat(32);const p=currentAccept.payload,t=p.settlement;p.order_id=t.order_id=currentOrder.event_id;p.take_id=t.take_id=currentTake.event_id;t.taker_pubkey=currentTake.author_pubkey;t.secret_hash=secret;
  p.trade_id=t.trade_id=marketTag('Purity/Trade/v1',Buffer.from(currentOrder.event_id+currentTake.event_id+currentAccept.nonce,'hex')).toString('hex');
  for(const [leg,name] of ['first','second'].entries()){
   const target=t[name],index=currentTake.payload.keysets.findIndex(k=>k.chain_profile===target.chain_profile),makerOwn=makerKey+index,takerOwn=takerKey+index,initiatorMaker=currentOrder.payload.initiator_party==='maker',makerRedeems=(leg===1)===initiatorMaker,redeem=makerRedeems?makerOwn:takerOwn,refund=makerRedeems?takerOwn:makerOwn;
   target.redeem_pubkey=marketPub(redeem);target.refund_pubkey=marketPub(refund);target.payout_script=marketScript(redeem);target.refund_script=marketScript(refund);
  }
  p.agreement_id=marketTag('Purity/Settlement/v1',Buffer.from(canonicalize(t))).toString('hex');currentAccept=marketSign(currentAccept,1);
  trades.push({market_ui:{order_id:currentOrder.event_id,take_id:currentTake.event_id,accept_id:currentAccept.event_id,independent_contexts:true,public_read_only_oracles:true},market_transcript:{order:currentOrder,take:currentTake,accept:currentAccept},settlement:currentAccept.payload.settlement});
 }
 if(options.duplicate_trade)trades[1]=structuredClone(trades[0]);
 const states=trades.map((_,i)=>{
  const selected=trades.slice(0,i+1),reserved=BigInt(i+1)*100000000n,ledger={format:'purity-browser-maker-ledger-v1',order_id:firstOrder.event_id,maker_pubkey:firstOrder.author_pubkey,order_json:JSON.stringify(firstOrder),asset_limits_json:'{}',entries:selected.map(p=>({kind:'Accept',take_json:JSON.stringify(p.market_transcript.take),accept_json:JSON.stringify(p.market_transcript.accept),recorded_at_utc:p.market_transcript.accept.created_at})),remaining_amount:'200000000',reserved_amount:String(reserved),available_amount:String(200000000n-reserved),closed:false};
  return {ledger_json:JSON.stringify(ledger),outbox:selected.map((p,j)=>({session_id:(j===0?'21':'22').repeat(32),action_id:p.market_transcript.accept.event_id+':ACCEPT',event_json:JSON.stringify(p.market_transcript.accept),transport_authorized:false})),funds_authorized:false};
 });
 return {format:'purity-wallet-market-two-takers-v1',trades,maker_states:states,first_accept_after:structuredClone(trades[0].market_transcript.accept),cold_maker_state:structuredClone(states[1])};
}
const twoTakerArgs=p=>[p,p.trades[0].market_transcript.order.payload.side,p.trades[0].market_transcript.order.payload.initiator_party];
test('two-taker oracle accepts one signed order, independent trades and complete ordered reservations',()=>{const p=twoTakerMarketProof();assert.equal(verifyMultiTakerMarketProof(...twoTakerArgs(p)),true);});
for(const [name,options] of [['distinct orders',{other_order:true}],['duplicate trade',{duplicate_trade:true}],['same taker identity',{same_taker:true}],['reused secret commitment',{reused_secret:true}],['reused maker settlement keys',{reused_keys:true}]])test(`two-taker oracle rejects individually signed evidence with ${name}`,()=>{
 const p=twoTakerMarketProof(options);for(const t of p.trades)assert.equal(verifyMarketProof(t,...twoTakerArgs(p).slice(1),'200000000'),true);assert.throws(()=>verifyMultiTakerMarketProof(...twoTakerArgs(p)));
});
test('two-taker oracle rejects incomplete and incorrect current reservation accounting',()=>{
 for(const [field,value] of [['remaining_amount','100000000'],['reserved_amount','100000000'],['available_amount','100000000']]){const p=twoTakerMarketProof(),l=JSON.parse(p.maker_states[1].ledger_json);l[field]=value;p.maker_states[1].ledger_json=JSON.stringify(l);p.cold_maker_state=structuredClone(p.maker_states[1]);assert.throws(()=>verifyMultiTakerMarketProof(...twoTakerArgs(p)));}
});
test('two-taker oracle rejects omission of the original signed accept from either current ledger or outbox',()=>{
 for(const field of ['ledger','outbox']){const p=twoTakerMarketProof();if(field==='ledger'){const l=JSON.parse(p.maker_states[1].ledger_json);l.entries.shift();p.maker_states[1].ledger_json=JSON.stringify(l);}else p.maker_states[1].outbox.shift();p.cold_maker_state=structuredClone(p.maker_states[1]);assert.throws(()=>verifyMultiTakerMarketProof(...twoTakerArgs(p)));}
});
test('two-taker oracle rejects changed original acceptance and authenticated older cold state',()=>{
 for(const mode of ['accept','cold']){const p=twoTakerMarketProof();if(mode==='accept')p.first_accept_after=structuredClone(p.trades[1].market_transcript.accept);else p.cold_maker_state=structuredClone(p.maker_states[0]);assert.throws(()=>verifyMultiTakerMarketProof(...twoTakerArgs(p)));}
});
test('two-taker oracle never interprets reservation evidence as transport or funding authority',()=>{
 for(const mode of ['funds','transport']){const p=twoTakerMarketProof();if(mode==='funds')p.maker_states[1].funds_authorized=true;else p.maker_states[1].outbox[0].transport_authorized=true;p.cold_maker_state=structuredClone(p.maker_states[1]);assert.throws(()=>verifyMultiTakerMarketProof(...twoTakerArgs(p)));}
});
test('two-taker oracle requires both original reserved trades and both current snapshots',()=>{for(const field of ['trades','maker_states']){const p=twoTakerMarketProof();p[field].pop();assert.throws(()=>verifyMultiTakerMarketProof(...twoTakerArgs(p)));}});

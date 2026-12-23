import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {signerCase} from '../helpers/wallet-signer.mjs';
import {BrowserOrderDiscovery} from '../../web/dist/order-discovery.js';

const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),json=JSON.stringify;
const maker=new Uint8Array(32).fill(17),taker=new Uint8Array(32).fill(18),now='1800000001';
const parent='a1'.repeat(32),child='a2'.repeat(32),tn='b1'.repeat(32),random={nonce:'37'.repeat(32),aux:'38'.repeat(32)};
function fixture(){
  const r=signetFundingFixture(true),market=JSON.parse(w.public_signet_market_profile());
  const order=w.sign_signet_maker_order(maker,parent,'Initiator',json({side:'SELL',price:{N:'100000',D:'1'},
    amount:'100000000',min_fill:'10000000',expires_at:'1800000600'}),json(random),now);
  const take=w.sign_signet_take(taker,tn,order,'[]',json({observed_revision:'0',fill_amount:'100000000',
    expires_at:'1800000300',constraints:r.context.take.payload.constraints}),json(random),now);
  const terms=r.context.accept.payload.settlement,ledger=w.create_browser_order_ledger(order,json(market.asset_limits),JSON.parse(order).author_pubkey,now);
  const accept=w.sign_signet_accept(maker,parent,child,ledger,take,json({expires_at:'1800000300',
    reservation_deadline:r.context.accept.payload.reservation_deadline,first_locktime:terms.first.refund_locktime,
    second_locktime:terms.second.refund_locktime,...terms.deadlines}),json(random),now);
  const context=(party,includeTake=true)=>json({order_json:order,asset_limits_json:json(market.asset_limits),
    local_author_pubkey:JSON.parse(party==='maker'?order:take).author_pubkey,...(includeTake?{take_json:take}:{})});
  return {market,order,take,accept,context};
}

test('native Signet projection and static discovery retain the pinned market and historical expiration',()=>{
  assert.equal(typeof w.project_signet_order,'function');const f=fixture();
  const view=JSON.parse(w.project_signet_order(f.order,'[]',now));assert.equal(view.selectable,true);assert.equal(view.funds_authorized,false);
  assert.equal(JSON.parse(w.project_signet_order(f.order,'[]','1800000601')).status,'EXPIRED');
  assert.throws(()=>w.project_signet_order(json(signetFundingFixture(false).context.order),'[]',now));
  assert.equal(typeof BrowserOrderDiscovery.signet,'function');
  const discovery=BrowserOrderDiscovery.signet(['ws://127.0.0.1:1/ws','ws://127.0.0.1:2/ws'],w,{clock:()=>now});
  assert.deepEqual(discovery.orders(),[]);discovery.close();
});

test('Signet discovery accepts one selected relay while ordinary discovery retains its minimum',()=>{
  const url='ws://127.0.0.1:18877/ws';
  const discovery=BrowserOrderDiscovery.signet([url],w,{clock:()=>now,socket:()=>({extensions:'permessage-deflate; client_no_context_takeover',send(){},close(){}})});
  try{
    discovery.start();
    assert.deepEqual(discovery.sources().map(source=>source.url),[url]);
  }finally{discovery.close();}
  const f=signerCase();
  assert.throws(()=>new BrowserOrderDiscovery([url],json(f.profiles),json(f.context.asset_limits),w),/2–8/);
  for(const urls of [[],[url,url],Array.from({length:9},(_,i)=>`ws://127.0.0.1:${18000+i}/ws`),['ws://remote.example/ws']])
    assert.throws(()=>BrowserOrderDiscovery.signet(urls,w,{clock:()=>now}));
});

test('Signet negotiation envelopes derive both owned mailboxes without exposing private material',()=>{
  assert.equal(typeof w.seal_signet_order_message,'function');const f=fixture(),entropy=new Uint8Array(96).fill(41);
  const outer=w.seal_signet_order_message(taker,tn,f.context('taker'),f.take,entropy,now);
  const inbox=JSON.parse(w.signet_order_mailbox(maker,parent,f.context('maker',false),now));
  assert.equal(inbox.recipient_mailbox,JSON.parse(f.order).payload.contact.recipient_mailbox);
  assert.equal(inbox.peer_pubkey,null);
  const received=JSON.parse(w.open_signet_order_message(maker,parent,f.context('maker',false),outer,now));
  assert.equal(received.inner_event_id,JSON.parse(f.take).event_id);assert.equal(received.funds_authorized,false);
  const reply=w.seal_signet_order_message(maker,parent,f.context('maker'),f.accept,entropy,now);
  const accepted=JSON.parse(w.open_signet_order_message(taker,tn,f.context('taker'),reply,now));
  assert.equal(accepted.inner_event_id,JSON.parse(f.accept).event_id);
  assert.equal(JSON.parse(accepted.signed_context_json).accept.event_id,JSON.parse(f.accept).event_id);
  for(const raw of [outer,reply,json(inbox)])for(const field of ['private_key','secret_hex','maker_identity_nonce'])assert(!raw.includes(field));
  assert.deepEqual(maker,new Uint8Array(32).fill(17));assert.deepEqual(taker,new Uint8Array(32).fill(18));
});

test('Signet transport rejects wrong roots, role nonce, network, inner event and expired context',()=>{
  assert.equal(typeof w.open_signet_order_message,'function');const f=fixture(),entropy=new Uint8Array(96).fill(42);
  const outer=w.seal_signet_order_message(taker,tn,f.context('taker'),f.take,entropy,now);
  for(const invoke of [
    ()=>w.open_signet_order_message(taker,parent,f.context('maker',false),outer,now),
    ()=>w.open_signet_order_message(maker,child,f.context('maker',false),outer,now),
    ()=>w.open_signet_order_message(maker,parent,f.context('maker',false),outer,'1800000700'),
    ()=>w.open_signet_order_message(maker,parent,f.context('maker',false),outer.replace('"PRIVATE"','"TAKE"'),now),
    ()=>w.seal_signet_order_message(maker,child,f.context('maker'),f.accept,entropy,now),
    ()=>w.seal_signet_order_message(taker,tn,f.context('taker'),f.order,entropy,now),
    ()=>w.seal_signet_order_message(taker,tn,f.context('taker'),f.take,new Uint8Array(95),now),
  ])assert.throws(invoke);
});

test('transport history rejects added fields, altered ACK binding, oversized approval and dishonest unknown result',async()=>{
  const {validateSignetOutbox,validateSignetDelivery}=await import('../../web/dist/signet-order-transport.js'),f=fixture(),inner=JSON.parse(f.take);
  const source={route:'take',session_nonce:tn,identity_nonce:tn,inner_json:f.take,context_json:f.context('taker'),order_id:JSON.parse(f.order).event_id,
    take_id:inner.event_id,peer_pubkey:JSON.parse(f.order).author_pubkey,recipient_mailbox:JSON.parse(f.order).payload.contact.recipient_mailbox};
  const publication_json=w.seal_signet_order_message(taker,tn,source.context_json,f.take,new Uint8Array(96).fill(41),now);
  const row={format:'purity-signet-order-outbox-v1',wallet_id:'71'.repeat(32),route:'take',session_nonce:tn,inner_event_id:inner.event_id,
    event_id:JSON.parse(publication_json).event_id,publication_json,created_at_utc:now,funds_authorized:false,broadcast_authorized:false};
  const attempt={format:'purity-signet-order-attempt-v1',wallet_id:row.wallet_id,route:'take',session_nonce:tn,attempt_id:'72'.repeat(32),request_id:'73'.repeat(32),
    event_id:row.event_id,inner_event_id:inner.event_id,relay_url:'wss://relay.example/ws',approved_at_utc:now,started_at_utc:now,
    approval_deadline_utc:'1800000031',funds_authorized:false,broadcast_authorized:false};
  const result={format:'purity-signet-order-result-v1',attempt_id:attempt.attempt_id,reported_at_utc:now,
    ack_json:json({type:'ACK',request_id:attempt.request_id,event_id:row.event_id,accepted:true,code:'Stored'}),status:'accepted'};
  assert.equal(validateSignetOutbox(source,row,row.wallet_id,w,now).event_id,row.event_id);
  assert.equal(validateSignetDelivery(source,row,attempt,result,row.wallet_id,w,now).status,'accepted');
  assert.equal(validateSignetDelivery(source,row,attempt,null,row.wallet_id,w,now).status,'unknown');
  for(const altered of [{...row,extra:true},{...row,funds_authorized:true},{...row,created_at_utc:'01800000001'}])assert.throws(()=>validateSignetOutbox(source,altered,row.wallet_id,w,now));
  for(const altered of [{...attempt,extra:true},{...attempt,approval_deadline_utc:'1800000032'},{...attempt,relay_url:'ws://relay.example/ws'},
    {...attempt,started_at_utc:'1800000031'}])assert.throws(()=>validateSignetDelivery(source,row,altered,result,row.wallet_id,w,now));
  for(const altered of [{...result,extra:true},{...result,status:'unknown'},{...result,ack_json:result.ack_json.replace(attempt.request_id,'74'.repeat(32))},
    {...result,status:'rejected'}])assert.throws(()=>validateSignetDelivery(source,row,attempt,altered,row.wallet_id,w,now));
});

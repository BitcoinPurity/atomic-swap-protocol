import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';

test('Signet Native actions keep mixed control history, reservations and private rejection through Web WASM',async({page})=>{
 const fixtures=[];for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){const context=signetFundingFixture(true,side,initiator==='taker').context;
  for(const fee of context.take.payload.constraints.fees)fee.min_net_amount=fee.chain_profile===context.order.payload.context.quote_chain_profile?'49000':'49999000';
  fixtures.push({side,initiator,context});}
 await loadTradingPage(page);
 const result=await page.evaluate(async fixtures=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();if(typeof w.sign_signet_order_control!=='function')throw Error('missing Signet Native actions');
  const maker=crypto.getRandomValues(new Uint8Array(32)),taker=crypto.getRandomValues(new Uint8Array(32)),parent='a1'.repeat(32),tn='b1'.repeat(32),now='1800000001',j=JSON.stringify;
  const e={nonce:'37'.repeat(32),aux:'38'.repeat(32)},rows=[];
  try{
   for(const f of fixtures){
    const market=JSON.parse(w.public_signet_market_profile());
    const order=w.sign_signet_maker_order(maker,parent,f.initiator==='maker'?'Initiator':'Participant',j({side:f.side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:'1800000600'}),j(e),now);
    const initial=w.create_browser_order_ledger(order,j(market.asset_limits),JSON.parse(order).author_pubkey,now);
    const take=w.sign_signet_take(taker,tn,order,'[]',j({observed_revision:'0',fill_amount:'50000000',expires_at:'1800000300',constraints:f.context.take.payload.constraints}),j(e),now);
    const rejectedTake=w.sign_signet_take(taker,'b2'.repeat(32),order,'[]',j({observed_revision:'0',fill_amount:'50000000',expires_at:'1800000300',constraints:f.context.take.payload.constraints}),j(e),now);
    const rejected=w.sign_signet_reject(maker,parent,initial,rejectedTake,j({reason_code:'MAKER_DECLINED',expires_at:'1800000101'}),j(e),now);
    const context=party=>j({order_json:order,take_json:rejectedTake,asset_limits_json:j(market.asset_limits),local_author_pubkey:JSON.parse(party==='maker'?order:rejectedTake).author_pubkey});
    const outer=w.seal_signet_order_message(maker,parent,context('maker'),rejected,new Uint8Array(96).fill(41),now);
    const opened=JSON.parse(w.open_signet_order_message(taker,'b2'.repeat(32),context('taker'),outer,now));
    const t=f.context.accept.payload.settlement;
    const accepted=w.sign_signet_accept(maker,parent,'a2'.repeat(32),initial,take,j({expires_at:'1800000300',reservation_deadline:f.context.accept.payload.reservation_deadline,first_locktime:t.first.refund_locktime,second_locktime:t.second.refund_locktime,...t.deadlines}),j(e),now);
    const reserved=JSON.parse(w.prepare_browser_order_accept(initial,take,accepted,now)).ledger_json;
    const updated=w.sign_signet_order_control(maker,parent,reserved,j({message_type:'ORDER_UPDATE',expires_at:'1800000101'}),j(e),now);
    const after=JSON.parse(w.prepare_browser_order_control(reserved,updated,now)).ledger_json;
    const cancelled=w.sign_signet_order_control(maker,parent,after,j({message_type:'CANCEL',reason_code:'USER_CANCEL',expires_at:'1800000101'}),j({...e,nonce:'39'.repeat(32)}),now);
    const closed=JSON.parse(w.prepare_browser_order_control(after,cancelled,now)).ledger_json;
    const history=JSON.parse(w.validate_browser_order_ledger(closed,'1800000700'));
    let denied=0;
    for(const invoke of [()=>w.prepare_signet_reject(maker,parent,reserved,take,j({reason_code:'NO',expires_at:'1800000101'}),e.nonce,now),
      ()=>w.prepare_signet_order_control(taker,parent,initial,j({message_type:'ORDER_UPDATE',expires_at:'1800000101'}),e.nonce,now),
      ()=>w.prepare_signet_order_control(maker,parent,closed,j({message_type:'ORDER_UPDATE',expires_at:'1800000101'}),e.nonce,now)])try{invoke();}catch{denied++;}
    rows.push({types:history.entries.map(r=>r.kind),closed:history.closed,reserved:history.reserved_amount,
      remaining:history.remaining_amount,revision:JSON.parse(cancelled).payload.revision,previous:JSON.parse(cancelled).payload.previous_update_id===JSON.parse(updated).event_id,
      rejected:opened.message_type,inner:opened.inner_event_json===rejected,denied});
   }
   return rows;
  }finally{maker.fill(0);taker.fill(0);}
 },fixtures);
 expect(result).toEqual(Array(4).fill({types:['Accept','Control','Control'],closed:true,reserved:'50000000',remaining:'100000000',revision:'2',previous:true,rejected:'REJECT',inner:true,denied:3}));
});

test('Signet Native cancellation propagates across two real relays and prevents local order selection',async({page})=>{
 await loadTradingPage(page);
 const result=await page.evaluate(async()=>{
  const [w,{sendMakerOrder},{BrowserOrderDiscovery:D}]=await Promise.all([import('/wasm/purity_wasm.js'),import('/dist/wallet-maker.js'),import('/dist/order-discovery.js')]);await w.default();
  if(typeof w.sign_signet_order_control!=='function')throw Error('missing Signet Native actions');
  const seed=crypto.getRandomValues(new Uint8Array(32)),parent='a1'.repeat(32),now=String(Math.floor(Date.now()/1000)),e={nonce:'37'.repeat(32),aux:'38'.repeat(32)},j=JSON.stringify;
  const relays=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'],discovery=D.signet(relays,w);let acks=0;
  try{
   const market=JSON.parse(w.public_signet_market_profile()),order=w.sign_signet_maker_order(seed,parent,'Initiator',j({side:'SELL',price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:String(BigInt(now)+600n)}),j(e),now);
   const ledger=w.create_browser_order_ledger(order,j(market.asset_limits),JSON.parse(order).author_pubkey,now);
   const cancel=w.sign_signet_order_control(seed,parent,ledger,j({message_type:'CANCEL',reason_code:'USER_CANCEL',expires_at:String(BigInt(now)+60n)}),j({...e,nonce:'39'.repeat(32)}),now);
   for(const raw of [order,cancel])for(const relay of relays){const id=JSON.parse(raw).event_id,ack=await sendMakerOrder(raw,relay,id,w,async()=>{},()=>{},new AbortController().signal);if(JSON.parse(ack??'null')?.accepted)acks++;}
   discovery.start();const id=JSON.parse(order).event_id;
   for(let n=0;n<200;n++){if(discovery.sources().every(s=>s.state==='ready')&&discovery.orders().find(r=>r.order_id===id)?.status==='CANCELLED')break;await new Promise(r=>setTimeout(r,10));}
   const row=discovery.orders().find(r=>r.order_id===id);let selected=false;try{discovery.select(id);selected=true;}catch{}
   return {acks,status:row?.status,selectable:row?.selectable,sources:row?.sources.length,selected};
  }finally{seed.fill(0);discovery.close();}
 });
 expect(result).toEqual({acks:4,status:'CANCELLED',selectable:false,sources:2,selected:false});
});

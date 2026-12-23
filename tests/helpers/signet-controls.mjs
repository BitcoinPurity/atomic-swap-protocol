import {createRequire} from 'node:module';
import {signetFundingFixture} from './signet-funding-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function signetControlFixture(side='SELL',initiator='maker',at=1800000000,demoWindow=false){
 const r=signetFundingFixture(true,side,initiator==='taker',at),market=JSON.parse(w.public_signet_market_profile()),now=String(at+1);
 const seeds={maker:new Uint8Array(32).fill(17),taker:new Uint8Array(32).fill(18)},parent='a1'.repeat(32),nonces={maker:'a2'.repeat(32),taker:'b1'.repeat(32)},entropy={nonce:'37'.repeat(32),aux:'38'.repeat(32)};
 const order=JSON.parse(w.sign_signet_maker_order(seeds.maker,parent,initiator==='maker'?'Initiator':'Participant',JSON.stringify({side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:String(at+(demoWindow?14400:600))}),JSON.stringify(entropy),now));
 const ledger=w.create_browser_order_ledger(JSON.stringify(order),JSON.stringify(market.asset_limits),order.author_pubkey,now);
 const t=r.context.accept.payload.settlement,constraints=r.context.take.payload.constraints;
 if(demoWindow){
  t.deadlines={first_funding_utc:String(at+7201),second_funding_utc:String(at+9001),latest_reveal_utc:String(at+9541)};
  t.first.refund_locktime=String(at+9541+21600);t.second.refund_locktime=String(at+9541+7200);
  Object.assign(constraints,{latest_first_funding_utc:t.deadlines.first_funding_utc,latest_second_funding_utc:t.deadlines.second_funding_utc,
    latest_reveal_utc:t.deadlines.latest_reveal_utc,max_lock_gap:'14400'});
 }
 const expiry=String(demoWindow?at+901:at+300);
 const take=JSON.parse(w.sign_signet_take(seeds.taker,nonces.taker,JSON.stringify(order),'[]',JSON.stringify({observed_revision:'0',fill_amount:'100000000',expires_at:expiry,constraints}),JSON.stringify(entropy),now));
 const accept=JSON.parse(w.sign_signet_accept(seeds.maker,parent,nonces.maker,ledger,JSON.stringify(take),JSON.stringify({expires_at:expiry,reservation_deadline:r.context.accept.payload.reservation_deadline,first_locktime:t.first.refund_locktime,second_locktime:t.second.refund_locktime,...t.deadlines}),JSON.stringify(entropy),now));
 const context={order,take,accept,asset_limits:market.asset_limits,now_utc:now};
 return {seeds,nonces,contexts:{maker:{...context,maker_identity_nonce:parent},taker:context},now,at,
  draft:{message_type:'ABORT',phase:'NEGOTIATED',reason_code:'USER_ABORT',known_transactions:[],expires_at:String(at+101)},event_nonce:'39'.repeat(32)};
}

import {createRequire} from 'node:module';
import {signetFundingFixture} from './signet-funding-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function signetAcceptRecovery(side='SELL',initiator='maker'){
 const seed=new Uint8Array(32).fill(17),taker=new Uint8Array(32).fill(18),parent='a1'.repeat(32),child='a2'.repeat(32),takeNonce='b1'.repeat(32),at='1800000001',entropy={nonce:'37'.repeat(32),aux:'38'.repeat(32)},market=JSON.parse(w.public_signet_market_profile());
 const ref=signetFundingFixture(true,side,initiator==='taker'),terms=ref.context.accept.payload.settlement,constraints=structuredClone(ref.context.take.payload.constraints);
 for(const fee of constraints.fees)fee.min_net_amount=fee.chain_profile===market.context.quote_chain_profile?'49000':'49999000';
 const order=w.sign_signet_maker_order(seed,parent,initiator==='maker'?'Initiator':'Participant',JSON.stringify({side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:'1800000600'}),JSON.stringify(entropy),at);
 const ledger=w.create_browser_order_ledger(order,JSON.stringify(market.asset_limits),JSON.parse(order).author_pubkey,at),takeDraft={observed_revision:'0',fill_amount:'50000000',expires_at:'1800000300',constraints};
 const take=w.sign_signet_take(taker,takeNonce,order,'[]',JSON.stringify(takeDraft),JSON.stringify(entropy),at),draft={expires_at:'1800000300',reservation_deadline:ref.context.accept.payload.reservation_deadline,first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines};
 const prepared=w.prepare_signet_accept(seed,parent,child,ledger,take,JSON.stringify(draft),entropy.nonce,at),event=w.sign_signet_accept(seed,parent,child,ledger,take,JSON.stringify(draft),JSON.stringify(entropy),at);
 return {seed:Array.from(seed),taker:Array.from(taker),parent,child,takeNonce,at,entropy,market,order,ledger,take,takeDraft,draft,prepared,event};
}

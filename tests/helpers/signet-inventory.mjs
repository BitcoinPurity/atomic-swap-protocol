import {createRequire} from 'node:module';
import {signetFundingFixture} from './signet-funding-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const json=JSON.stringify;
export function signetInventoryFixture(side='SELL',initiator='maker'){
  const maker=new Uint8Array(32).fill(17),taker=new Uint8Array(32).fill(18);
  const orderNonce='a1'.repeat(32),fillNonce='a2'.repeat(32),takeNonce='b1'.repeat(32),walletId='71'.repeat(32),now='1800000001';
  const reference=signetFundingFixture(true,side,initiator==='taker'),market=JSON.parse(w.public_signet_market_profile());
  const entropy=json({nonce:'37'.repeat(32),aux:'38'.repeat(32)});
  const order=w.sign_signet_maker_order(maker,orderNonce,initiator==='maker'?'Initiator':'Participant',json({side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:'1800000600'}),entropy,now);
  const constraints=structuredClone(reference.context.take.payload.constraints);
  for(const fee of constraints.fees)fee.min_net_amount=fee.chain_profile===market.context.quote_chain_profile?'49000':'49999000';
  const take=w.sign_signet_take(taker,takeNonce,order,'[]',json({observed_revision:'0',fill_amount:'50000000',expires_at:'1800000300',constraints}),entropy,now);
  const ledger=w.create_browser_order_ledger(order,json(market.asset_limits),JSON.parse(order).author_pubkey,now);
  const terms=reference.context.accept.payload.settlement;
  const accept=w.sign_signet_accept(maker,orderNonce,fillNonce,ledger,take,json({expires_at:'1800000300',reservation_deadline:reference.context.accept.payload.reservation_deadline,
    first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines}),entropy,now);
  const context=json({order:JSON.parse(order),take:JSON.parse(take),accept:JSON.parse(accept),asset_limits:market.asset_limits,now_utc:now,maker_identity_nonce:orderNonce});
  return {context,maker:Array.from(maker),taker:Array.from(taker),walletId,orderNonce,fillNonce,takeNonce};
}

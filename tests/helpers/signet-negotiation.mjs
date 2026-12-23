import {createRequire} from 'node:module';
import {createCipheriv,hkdfSync,randomBytes} from 'node:crypto';
import {signetFundingFixture} from './signet-funding-fixture.mjs';

const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function signetNegotiation(side,initiator){
  const anchor=Math.floor(Date.now()/1000)-1,now=String(anchor+1);
  const reference=signetFundingFixture(true,side,initiator==='taker',anchor),market=JSON.parse(w.public_signet_market_profile());
  const seeds={maker:randomBytes(32),taker:randomBytes(32)},nonces={maker:'a2'.repeat(32),taker:'b1'.repeat(32)},parent='a1'.repeat(32);
  const entropy={nonce:'37'.repeat(32),aux:'38'.repeat(32)};
  const order=JSON.parse(w.sign_signet_maker_order(seeds.maker,parent,initiator==='maker'?'Initiator':'Participant',
    JSON.stringify({side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:String(anchor+600)}),JSON.stringify(entropy),now));
  const ledger=w.create_browser_order_ledger(JSON.stringify(order),JSON.stringify(market.asset_limits),order.author_pubkey,now);
  const take=JSON.parse(w.sign_signet_take(seeds.taker,nonces.taker,JSON.stringify(order),'[]',JSON.stringify({
    observed_revision:'0',fill_amount:'100000000',expires_at:String(anchor+300),constraints:reference.context.take.payload.constraints,
  }),JSON.stringify(entropy),now));
  const terms=reference.context.accept.payload.settlement;
  const accept=JSON.parse(w.sign_signet_accept(seeds.maker,parent,nonces.maker,ledger,JSON.stringify(take),JSON.stringify({
    expires_at:String(anchor+300),reservation_deadline:reference.context.accept.payload.reservation_deadline,
    first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines,
  }),JSON.stringify(entropy),now));
  const plain={order,take,accept,asset_limits:market.asset_limits,now_utc:now};
  const backups={},identities={};
  try{
    for(const [party,seed] of Object.entries(seeds)){
      const identity=JSON.parse(w.derive_browser_signet_wallet_public(seed));identities[party]=identity;
      const id=(party==='maker'?'71':'72').repeat(32),format='purity-signet-wallet-backup-v1',domain='Purity/SignetWallet/v1';
      const key=Buffer.from(hkdfSync('sha256',Buffer.alloc(32,41),Buffer.from(id,'hex'),domain+'/'+format,32));
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
      const anchors={bitcoin_anchor:identity.bitcoin.activation_block_hash,purity_anchor:identity.purity.activation_block_hash};
      cipher.setAAD(Buffer.from(JSON.stringify([domain,format,id,anchors.bitcoin_anchor,anchors.purity_anchor])));
      backups[party]={format,id,...anchors,iv:iv.toString('hex'),ciphertext:Buffer.concat([cipher.update(seed),cipher.final(),cipher.getAuthTag()]).toString('hex')};
      key.fill(0);
    }
  }finally{for(const seed of Object.values(seeds))seed.fill(0);}
  return {backups,identities,contexts:{maker:{...plain,maker_identity_nonce:parent},taker:plain},nonces,now};
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';

const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const maker=new Uint8Array(32).fill(17),taker=new Uint8Array(32).fill(18);
const orderNonce='a1'.repeat(32),tradeNonce='a2'.repeat(32),takeNonce='b1'.repeat(32);
const entropy={nonce:'37'.repeat(32),aux:'38'.repeat(32)},now='1800000001';
const sha=data=>createHash('sha256').update(data).digest();
const tagged=(tag,data)=>{const t=sha(tag);return sha(Buffer.concat([t,t,data])).toString('hex');};
const json=JSON.stringify;

function fixture(side='SELL',initiator='maker'){
  const reference=signetFundingFixture(true,side,initiator==='taker'),market=JSON.parse(w.public_signet_market_profile());
  const orderDraft={side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:'1800000600'};
  const order=w.sign_signet_maker_order(maker,orderNonce,initiator==='maker'?'Initiator':'Participant',json(orderDraft),json(entropy),now);
  const constraints=structuredClone(reference.context.take.payload.constraints);
  for(const fee of constraints.fees)fee.min_net_amount=fee.chain_profile===market.context.quote_chain_profile?'49000':'49999000';
  const takeDraft={observed_revision:'0',fill_amount:'50000000',expires_at:'1800000300',constraints};
  const terms=reference.context.accept.payload.settlement;
  const acceptDraft={expires_at:'1800000300',reservation_deadline:reference.context.accept.payload.reservation_deadline,
    first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines};
  const ledger=w.create_browser_order_ledger(order,json(market.asset_limits),JSON.parse(order).author_pubkey,now);
  return {market,order,ledger,takeDraft,acceptDraft};
}
function independent(raw){
  const e=JSON.parse(raw),body={...e};delete body.event_id;delete body.signature;
  assert.equal(raw,canonicalize(e));
  assert.equal(e.event_id,tagged(`Purity/${e.protocol}/${e.protocol_version}/${e.message_type}`,Buffer.from(canonicalize(body))));
  assert(schnorr.verify(Buffer.from(e.signature,'hex'),Buffer.from(e.event_id,'hex'),Buffer.from(e.author_pubkey,'hex')));
  assert(!raw.includes('maker_identity_nonce'));
  return e;
}

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet negotiation ${side}/${initiator} connects two independent wallets, partial fills and READY mailboxes`,()=>{
  assert.equal(typeof w.sign_signet_take,'function');assert.equal(typeof w.sign_signet_accept,'function');
  const f=fixture(side,initiator);
  const prep=JSON.parse(w.prepare_signet_take(taker,takeNonce,f.order,'[]',json(f.takeDraft),entropy.nonce,now));
  const takeRaw=w.sign_signet_take(taker,takeNonce,f.order,'[]',json(f.takeDraft),json(entropy),now),take=independent(takeRaw);
  const takeBody={...take};delete takeBody.signature;delete takeBody.event_id;assert.deepEqual(prep.body,takeBody);
  assert.equal(take.payload.fill_amount,'50000000');assert.equal(take.payload.quote_amount,'50000');
  const takePublic=JSON.parse(w.derive_signet_swap_public(taker,takeNonce));
  assert.equal(take.author_pubkey,takePublic.identity_pubkey);
  assert.equal('secret_hash' in take.payload,initiator==='taker');
  const makerPublic=JSON.parse(w.derive_signet_maker_trade_public(maker,orderNonce,tradeNonce));
  assert.equal(makerPublic.identity_pubkey,JSON.parse(f.order).author_pubkey);
  assert.notEqual(makerPublic.secret_hash,JSON.parse(w.derive_signet_swap_public(maker,orderNonce)).secret_hash);
  const acceptPrep=JSON.parse(w.prepare_signet_accept(maker,orderNonce,tradeNonce,f.ledger,takeRaw,json(f.acceptDraft),entropy.nonce,now));
  const acceptRaw=w.sign_signet_accept(maker,orderNonce,tradeNonce,f.ledger,takeRaw,json(f.acceptDraft),json(entropy),now),accept=independent(acceptRaw);
  const body={...accept};delete body.signature;delete body.event_id;assert.deepEqual(body,acceptPrep.body);
  const terms=accept.payload.settlement;
  assert.equal(terms.secret_hash,(initiator==='maker'?makerPublic:takePublic).secret_hash);
  assert.equal(accept.payload.trade_id,tagged('Purity/Trade/v1',Buffer.from(JSON.parse(f.order).event_id+take.event_id+accept.nonce,'hex')));
  assert.equal(accept.payload.agreement_id,tagged('Purity/Settlement/v1',Buffer.from(canonicalize(terms))));
  const plain={order:JSON.parse(f.order),take,accept,asset_limits:f.market.asset_limits,now_utc:now};
  const contexts={maker:{...plain,maker_identity_nonce:orderNonce},taker:plain};
  for(const [party,seed,nonce] of [['maker',maker,tradeNonce],['taker',taker,takeNonce]]){
    const owned=JSON.parse(w.verify_signet_swap_ownership(seed,nonce,json(contexts[party])));
    assert.equal(owned.party,party);assert.equal(owned.role,party===initiator?'Initiator':'Participant');
    assert.equal(owned.agreement_id,accept.payload.agreement_id);
  }
  const watch={registered_at_utc:now,first:{height:'327023',block_hash:'11'.repeat(32)},second:{height:'327024',block_hash:'22'.repeat(32)}};
  const ready={};
  for(const [party,seed,nonce] of [['maker',maker,tradeNonce],['taker',taker,takeNonce]])
    ready[party]=w.sign_signet_local_ready(seed,nonce,json(contexts[party]),json(watch),json({nonce:'41'.repeat(32),lifetime_seconds:'600'}),new Uint8Array(32).fill(42));
  for(const [party,seed,nonce,peer,peerSeed,peerNonce] of [
    ['maker',maker,tradeNonce,'taker',taker,takeNonce],['taker',taker,takeNonce,'maker',maker,tradeNonce],
  ]){
    const outer=w.seal_signet_local_ready(seed,nonce,json(contexts[party]),json(watch),ready[party],new Uint8Array(96).fill(43));
    const opened=JSON.parse(w.open_signet_peer_ready(peerSeed,peerNonce,json(contexts[peer]),json(watch),ready[peer],outer));
    assert.equal(opened.inner_event_id,JSON.parse(ready[party]).event_id);
  }
  const funded={};
  for(const [party,seed,nonce] of [['maker',maker,tradeNonce],['taker',taker,takeNonce]]){
    const leg=party===initiator?'first':'second',contract=terms[leg];
    const chain=contract.chain_profile===f.market.context.base_chain_profile?'purity':'bitcoin';
    const owner=JSON.parse(w.derive_browser_signet_wallet_public(seed))[chain],ctx=json(contexts[party]);
    const request={leg,inputs:[{txid:(party==='maker'?'42':'43').repeat(32),vout:'0',
      amount:String(BigInt(contract.amount)+101000n),script_pubkey:owner.script_pubkey}],
      change_script:owner.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',
      initiator_ready:JSON.parse(ready[initiator]),participant_ready:JSON.parse(ready[initiator==='maker'?'taker':'maker'])};
    const unsigned=JSON.parse(w.build_signet_funding_template(chain,ctx,json(request),owner.pubkey));
    const signed=JSON.parse(w.sign_signet_funding_template(seed,chain,ctx,json(request),unsigned.unsigned_tx_hex));
    const fees={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
    const refund=JSON.parse(w.sign_signet_refund(seed,nonce,ctx,json(request),signed.signed_tx_hex,json(fees)));
    assert.equal(JSON.parse(w.verify_signet_refund_candidate(chain,ctx,json(request),owner.pubkey,
      signed.signed_tx_hex,refund.signed_tx_hex,'1000')).txid,refund.txid);
    const notice=JSON.parse(w.prepare_signet_funding_notice(seed,nonce,ctx,json(request),signed.signed_tx_hex,'120',new Uint8Array(160).fill(44)));
    assert.equal(JSON.parse(notice.inner_event_json).author_pubkey,party==='maker'?plain.order.author_pubkey:plain.take.author_pubkey);
    assert(!notice.inner_event_json.includes('maker_identity_nonce'));
    funded[party]={signed,notice,fees,leg};
  }
  for(const [party,seed,nonce,peer] of [['maker',maker,tradeNonce,'taker'],['taker',taker,takeNonce,'maker']]){
    const {signed,notice,fees,leg}=funded[peer],ctx=json(contexts[party]);
    const opened=JSON.parse(w.inspect_signet_peer_funding_notice(seed,nonce,ctx,notice.outer_event_json));
    assert.equal(opened.inner_event_id,JSON.parse(notice.inner_event_json).event_id);
    const redeem=JSON.parse(w.sign_signet_redeem(seed,nonce,ctx,json({funding_notice:JSON.parse(notice.inner_event_json),
      funding_tx_hex:signed.signed_tx_hex,funding_wtxid:signed.wtxid,fees})));
    const spend=json({leg,branch:'redeem',funding_txid:signed.txid,funding_vout:'0',...fees});
    assert.equal(JSON.parse(w.verify_swap_spend_signature(ctx,spend,redeem.unsigned_tx_hex,redeem.signature_hex)).txid,redeem.txid);
  }
  const reserved=JSON.parse(w.prepare_browser_order_accept(f.ledger,takeRaw,acceptRaw,now)).ledger_json;
  assert.equal(JSON.parse(reserved).reserved_amount,'50000000');
  assert.throws(()=>w.sign_signet_accept(maker,orderNonce,'a3'.repeat(32),reserved,takeRaw,json(f.acceptDraft),json(entropy),now));
  const take2=w.sign_signet_take(taker,'b2'.repeat(32),f.order,'[]',json(f.takeDraft),json({...entropy,nonce:'39'.repeat(32)}),now);
  assert.throws(()=>w.sign_signet_accept(maker,orderNonce,tradeNonce,reserved,take2,json(f.acceptDraft),json({...entropy,nonce:'40'.repeat(32)}),now));
  const accept2=w.sign_signet_accept(maker,orderNonce,'a3'.repeat(32),reserved,take2,json(f.acceptDraft),json({...entropy,nonce:'40'.repeat(32)}),now);
  const next=JSON.parse(accept2).payload.settlement;
  assert.notEqual(next.secret_hash,terms.secret_hash);
  for(const leg of ['first','second']){
    const key=(leg==='first')===(initiator==='maker')?'refund_pubkey':'redeem_pubkey';
    assert.notEqual(next[leg][key],terms[leg][key]);
  }
  assert.equal(JSON.parse(JSON.parse(w.prepare_browser_order_accept(reserved,take2,accept2,now)).ledger_json).reserved_amount,'100000000');
  assert.equal(JSON.parse(f.ledger).reserved_amount,'0');
});

test('Signet negotiation rejects invalid identities, local derivation references, roles, deadlines and inventory proposals',()=>{
  assert.equal(typeof w.sign_signet_take,'function');
  const f=fixture(),take=w.sign_signet_take(taker,takeNonce,f.order,'[]',json(f.takeDraft),json(entropy),now);
  for(const draft of [{...f.takeDraft,observed_revision:'1'},{...f.takeDraft,fill_amount:'1'},
    {...f.takeDraft,secret_hex:'11'.repeat(32)},{...f.takeDraft,expires_at:now}])
    assert.throws(()=>w.sign_signet_take(taker,takeNonce,f.order,'[]',json(draft),json(entropy),now));
  for(const [seed,parent,child,draft] of [[maker,orderNonce,orderNonce,f.acceptDraft],
    [taker,orderNonce,tradeNonce,f.acceptDraft],[maker,'a3'.repeat(32),tradeNonce,f.acceptDraft],
    [maker,orderNonce,'00'.repeat(32),f.acceptDraft],
    [maker,orderNonce,tradeNonce,{...f.acceptDraft,first_locktime:f.acceptDraft.second_locktime}]])
    assert.throws(()=>w.sign_signet_accept(seed,parent,child,f.ledger,take,json(draft),json(entropy),now));
  const accept=JSON.parse(w.sign_signet_accept(maker,orderNonce,tradeNonce,f.ledger,take,json(f.acceptDraft),json(entropy),now));
  const plain={order:JSON.parse(f.order),take:JSON.parse(take),accept,asset_limits:f.market.asset_limits,now_utc:now};
  for(const ref of [undefined,tradeNonce,'00'.repeat(32),'A1'.repeat(32),'a3'.repeat(32)])
    assert.throws(()=>w.verify_signet_swap_ownership(maker,tradeNonce,json({...plain,...(ref===undefined?{}:{maker_identity_nonce:ref})})));
  assert.throws(()=>w.verify_signet_swap_ownership(taker,takeNonce,json({...plain,maker_identity_nonce:orderNonce})));
});

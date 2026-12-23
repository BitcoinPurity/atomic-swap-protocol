import assert from 'node:assert/strict';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {ownedSignetFundingFixture,signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const sha=data=>createHash('sha256').update(data).digest();
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(Number(n));return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const push=hex=>Buffer.concat([Buffer.from([hex.length/2]),Buffer.from(hex,'hex')]);
const wallet=JSON.parse(wasm.derive_browser_signet_wallet_public(new Uint8Array(32).fill(7)));

test('Signet market publishes BTC1/BTC and resolves only the exact current or historical context', () => {
  const market=JSON.parse(wasm.public_signet_market_profile());
  assert.equal(market.assets.bitcoin.asset.ticker,'BTC');
  assert.equal(market.assets.purity.asset.ticker,'BTC1');
  assert.equal(market.context.market,'BTC1/BTC');
  assert.deepEqual(JSON.parse(wasm.public_signet_market_profile_for_context(market.network_context)),market);
  const archived=JSON.parse(readFileSync(new URL('../../test-vectors/local-wallet/signet-contract-semantics-v1.json',import.meta.url)));
  const oldContext=archived.context?.order?.network_context;
  assert.equal(typeof oldContext,'string');
  const legacy=JSON.parse(wasm.public_signet_market_profile_for_context(oldContext));
  assert.equal(legacy.context.market,'PUR/BTC');
  assert.equal(legacy.assets.purity.asset.ticker,'PUR');
  assert.deepEqual(legacy.profiles,market.profiles);
  assert.notEqual(legacy.assets.purity.id,market.assets.purity.id);
  assert.notEqual(legacy.network_context,market.network_context);
  const {order,take,accept,now_utc,asset_limits}=archived.context;
  assert.deepEqual(asset_limits,legacy.asset_limits);
  const validate=limits=>wasm.validate_swap_agreement(JSON.stringify(order),JSON.stringify(take),
    JSON.stringify(accept),JSON.stringify(limits),now_utc);
  assert.doesNotThrow(()=>validate(legacy.asset_limits));
  assert.throws(()=>validate(market.asset_limits));
  assert.doesNotThrow(()=>wasm.project_signet_order(JSON.stringify(order),'[]',now_utc));
  assert.throws(()=>wasm.public_signet_market_profile_for_context('00'.repeat(32)));
});

test('Signet session keys recover the owning identity, refund and redeem branches for either funding leg',()=>{
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32);
  assert.equal(typeof wasm.derive_signet_swap_public,'function');
  assert.equal(typeof wasm.verify_signet_swap_ownership,'function');
  for(const reverse of [false,true])for(const side of ['BUY','SELL']){
    const f=ownedSignetFundingFixture(seed,nonce,wallet,{reverse,side});
    assert.deepEqual(JSON.parse(wasm.derive_signet_swap_public(seed,nonce)),f.own);
    const verify=(context=f.context,key=seed,id=nonce)=>JSON.parse(wasm.verify_signet_swap_ownership(key,id,JSON.stringify(context)));
    const ownership=verify();
    assert.equal(ownership.format,'purity-signet-swap-ownership-v1');
    assert.equal(ownership.local_leg,f.localLeg);
    assert.equal(ownership.role,reverse?'Participant':'Initiator');
    assert.equal(ownership.local_author_pubkey,f.own.identity_pubkey);
    assert.equal(ownership.trade_id,f.context.accept.payload.trade_id);
    assert.equal(ownership.agreement_id,f.context.accept.payload.agreement_id);
    assert.equal(ownership.local_refund_pubkey,f.context.accept.payload.settlement[f.localLeg].refund_pubkey);
    assert.equal(ownership.funds_authorized,false);
    assert.equal(ownership.broadcast_authorized,false);
    assert.throws(()=>verify(f.context,new Uint8Array(32).fill(8)));
    assert.throws(()=>verify(f.context,seed,'e9'.repeat(32)));
    assert.throws(()=>verify(signetFundingFixture(false,side,reverse).context));
  }
  const bad=ownedSignetFundingFixture(seed,nonce,wallet,{modifyTerms:terms=>{terms.first.refund_script=wallet.bitcoin.script_pubkey;}});
  assert.throws(()=>wasm.verify_signet_swap_ownership(seed,nonce,JSON.stringify(bad.context)));
  const wrongSecret=ownedSignetFundingFixture(seed,nonce,wallet,{modifyTerms:terms=>{terms.secret_hash='77'.repeat(32);}});
  assert.throws(()=>wasm.verify_signet_swap_ownership(seed,nonce,JSON.stringify(wrongSecret.context)));
  assert.throws(()=>wasm.derive_signet_swap_public(seed,'E8'.repeat(32)));
});

test('Signet local READY signs both durable anchors and supports historical verification without renewal',()=>{
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32);
  const {context,own}=ownedSignetFundingFixture(seed,nonce,wallet,{reverse:true});
  const watch={registered_at_utc:'1800000000',first:{height:'327023',block_hash:'11'.repeat(32)},
    second:{height:'327024',block_hash:'22'.repeat(32)}};
  const options={nonce:'a2'.repeat(32),lifetime_seconds:'600'};
  assert.equal(typeof wasm.sign_signet_local_ready,'function');
  const sign=(ctx=context,record=watch,opts=options)=>wasm.sign_signet_local_ready(seed,nonce,JSON.stringify(ctx),
    JSON.stringify(record),JSON.stringify(opts),new Uint8Array(32).fill(3));
  const ready=sign(),event=JSON.parse(ready);
  const check=(body=ready,record=watch,ctx=context)=>wasm.verify_signet_local_ready(seed,nonce,JSON.stringify(ctx),JSON.stringify(record),body);
  assert.equal(event.author_pubkey,own.identity_pubkey);
  assert.equal(event.message_type,'READY');
  assert.equal(event.expires_at,'1800000601');
  assert.equal(event.payload.sender_role,'Participant');
  assert.equal(event.payload.trade_id,context.accept.payload.trade_id);
  assert.deepEqual(event.payload.observation_start.map(entry=>entry.chain_profile),
    event.payload.observation_start.map(entry=>entry.chain_profile).sort());
  assert.equal(check(),event.event_id);
  assert.equal(check(ready,watch,{...context,now_utc:'1800000700'}),event.event_id);
  assert.throws(()=>check(ready,{...watch,first:{...watch.first,block_hash:'33'.repeat(32)}}));
  assert.throws(()=>check(ready.replace('"READY"','"ABORT"')));
  assert.throws(()=>sign({...context,now_utc:'1800000400'}));
  assert.throws(()=>sign(context,{...watch,registered_at_utc:'1800000002'}));
  assert.throws(()=>sign(context,watch,{...options,lifetime_seconds:'3601'}));
});

test('Signet PRIVATE READY uses signed contacts and the recoverable session mailbox in both local roles',()=>{
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32);
  assert.equal(typeof wasm.derive_signet_swap_contact,'function');
  for(const reverse of [false,true]){
    const f=ownedSignetFundingFixture(seed,nonce,wallet,{reverse}),ctx=JSON.stringify(f.context);
    assert.deepEqual(JSON.parse(wasm.derive_signet_swap_contact(seed,nonce)),f.contact);
    const watch=JSON.stringify({registered_at_utc:'1800000000',first:{height:'327023',block_hash:'11'.repeat(32)},
      second:{height:'327024',block_hash:'22'.repeat(32)}});
    const ready=wasm.sign_signet_local_ready(seed,nonce,ctx,watch,JSON.stringify({nonce:'a2'.repeat(32),lifetime_seconds:'600'}),
      new Uint8Array(32).fill(3));
    const seal=(context=ctx,entropy=new Uint8Array(96).fill(4))=>wasm.seal_signet_local_ready(seed,nonce,context,watch,ready,entropy);
    const outer=seal(),frame=JSON.parse(outer);
    assert.equal(frame.message_type,'PRIVATE');
    assert.equal(frame.payload.recipient_mailbox,f.context.take.payload.contact.recipient_mailbox);
    const peerScalar=Buffer.alloc(32);peerScalar[31]=22;
    const read=JSON.parse(wasm.open_browser_peer_ready(ctx,f.context.take.author_pubkey,outer,peerScalar.toString('hex'),f.context.now_utc));
    assert.equal(read.inner_event_json,ready);
    assert.notEqual(seal(ctx,new Uint8Array(96).fill(5)),outer);
    assert.throws(()=>seal(JSON.stringify({...f.context,now_utc:'1800000601'})));
    assert.throws(()=>seal(ctx,new Uint8Array(95)));
    const peerReady=reverse?f.initiator_ready:f.participant_ready,signing=Buffer.alloc(32);signing[31]=2;
    const incoming=wasm.seal_event(JSON.stringify(peerReady),JSON.stringify(f.context.order),signing.toString('hex'),
      JSON.stringify({nonce:'c2'.repeat(32),entropy:'c3'.repeat(32),aux:'c4'.repeat(32)}),f.context.now_utc);
    const open=(key=seed,raw=incoming)=>JSON.parse(wasm.open_signet_peer_ready(key,nonce,ctx,watch,ready,raw));
    assert.equal(open().inner_event_id,peerReady.event_id);
    assert.throws(()=>open(new Uint8Array(32).fill(8)));
    assert.throws(()=>open(seed,outer));
    assert.equal(typeof wasm.inspect_signet_peer_ready,'function');
    const inspect=raw=>JSON.parse(wasm.inspect_signet_peer_ready(seed,nonce,ctx,watch,ready,raw));
    const otherReadyFrame=(trade,agreement)=>wasm.seal_event(JSON.stringify(signRiskEvent(peerReady,b=>{
      b.payload.trade_id=trade;b.payload.agreement_id=agreement;
    },2)),JSON.stringify(f.context.order),signing.toString('hex'),
      JSON.stringify({nonce:'d2'.repeat(32),entropy:'d3'.repeat(32),aux:'d4'.repeat(32)}),f.context.now_utc);
    assert.equal(inspect(incoming).inner_event_id,peerReady.event_id);
    assert.equal(inspect(otherReadyFrame('e1'.repeat(32),'e2'.repeat(32))),null);
    assert.throws(()=>inspect(otherReadyFrame(peerReady.payload.trade_id,'e2'.repeat(32))));
    const ownership=JSON.parse(wasm.verify_signet_swap_ownership(seed,nonce,ctx)),leg=reverse?'first':'second';
    const event=signRiskEvent(f.first_notice,b=>{
      b.author_pubkey=peerReady.author_pubkey;
      b.created_at=f.context.now_utc;b.expires_at=String(Number(b.created_at)+200);
      Object.assign(b.payload,{leg,trade_id:ownership.trade_id,agreement_id:ownership.agreement_id,txid:'e3'.repeat(32),vout:'0',
        amount:ownership[leg].amount_sat,script_hash:ownership[leg].script_pubkey.slice(4),
        ready_events:reverse?[peerReady,JSON.parse(ready)]:[JSON.parse(ready),peerReady]});
    },2);
    const sealedNotice=(candidate=event)=>wasm.seal_event(JSON.stringify(candidate),JSON.stringify(f.context.order),signing.toString('hex'),
      JSON.stringify({nonce:'e4'.repeat(32),entropy:'e5'.repeat(32),aux:'e6'.repeat(32)}),f.context.now_utc);
    const readNotice=(frame=sealedNotice(),key=seed,at=f.context.now_utc)=>JSON.parse(wasm.inspect_signet_peer_funding_notice(
      key,nonce,JSON.stringify({...f.context,now_utc:at}),frame));
    const noticeFrame=sealedNotice(),verified=readNotice(noticeFrame);
    assert.equal(verified.leg,leg);
    assert.equal(verified.inner_event_id,event.event_id);
    assert.equal(verified.outer_event_id,JSON.parse(noticeFrame).event_id);
    assert.equal(readNotice(incoming),null);
    assert.equal(readNotice(sealedNotice(signRiskEvent(event,b=>{
      b.payload.trade_id='e7'.repeat(32);b.payload.agreement_id='e8'.repeat(32);
    },2))),null);
    assert.throws(()=>readNotice(sealedNotice(signRiskEvent(event,b=>{b.payload.agreement_id='e8'.repeat(32);},2))));
    assert.throws(()=>readNotice(noticeFrame,new Uint8Array(32).fill(8)));
    assert.throws(()=>readNotice(noticeFrame,seed,event.expires_at));
  }
});

function funding(f,leg){
  const signed=f.context.accept.payload.settlement[leg];
  const chain=signed.chain_profile===f.identities.profiles.purity.id?'purity':'bitcoin';
  const owner=wallet[chain];
  const request={leg,inputs:[
    {txid:'42'.repeat(32),vout:'1',amount:signed.amount,script_pubkey:owner.script_pubkey},
    {txid:'43'.repeat(32),vout:'2',amount:'101000',script_pubkey:owner.script_pubkey},
  ],change_script:owner.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',
  initiator_ready:f.initiator_ready,participant_ready:f.participant_ready};
  return {chain,owner,request,signed};
}
function build(f,chain,owner,request){
  return JSON.parse(wasm.build_signet_funding_template(chain,JSON.stringify(f.context),JSON.stringify(request),owner.pubkey));
}

test('Signet signs a secret-free redemption for the exact peer funding notice and observed witness',()=>{
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32),peerSeed=new Uint8Array(32).fill(8);
  const peer=JSON.parse(wasm.derive_browser_signet_wallet_public(peerSeed));
  for(const side of ['SELL','BUY'])for(const reverse of [false,true]){
    const f=ownedSignetFundingFixture(seed,nonce,wallet,{side,reverse});
    const leg=reverse?'first':'second', {chain,request,signed:terms}=funding(f,leg), owner=peer[chain];
    const peerRequest={...request,change_script:owner.script_pubkey,
      inputs:request.inputs.map(input=>({...input,script_pubkey:owner.script_pubkey}))};
    const unsignedFunding=build(f,chain,owner,peerRequest),ctx=JSON.stringify(f.context);
    const ownership=JSON.parse(wasm.verify_signet_swap_ownership(seed,nonce,ctx));
    const signed=JSON.parse(wasm.sign_signet_funding_template(peerSeed,chain,ctx,JSON.stringify(peerRequest),
      unsignedFunding.unsigned_tx_hex));
    const notice=signRiskEvent(f.first_notice,body=>{
      body.author_pubkey=f.context.take.author_pubkey;
      body.created_at=f.context.now_utc;
      body.expires_at=String(Number(body.created_at)+60);
      Object.assign(body.payload,{leg,trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,
        txid:signed.txid,vout:'0',amount:terms.amount,script_hash:ownership[leg].script_pubkey.slice(4),
        ready_events:[f.initiator_ready,f.participant_ready]});
    },2);
    const fees={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
    const peerFunding={funding_notice:notice,funding_tx_hex:signed.signed_tx_hex,funding_wtxid:signed.wtxid,fees};
    const sign=(request=peerFunding,key=seed,id=nonce,context=ctx)=>JSON.parse(
      wasm.sign_signet_redeem(key,id,context,JSON.stringify(request)));
    const result=sign();
    const spend=JSON.stringify({leg,branch:'redeem',funding_txid:signed.txid,funding_vout:'0',...fees});
    const built=JSON.parse(wasm.build_swap_spend(ctx,spend));
    const verified=JSON.parse(wasm.verify_swap_spend_signature(ctx,spend,result.unsigned_tx_hex,result.signature_hex));
    assert.equal(result.format,'purity-signet-redeem-signature-v1');
    assert.equal(result.chain,chain);
    assert.equal(result.leg,leg);
    assert.equal(result.trade_id,f.context.accept.payload.trade_id);
    assert.equal(result.agreement_id,f.context.accept.payload.agreement_id);
    assert.equal(result.funding_notice_id,notice.event_id);
    assert.equal(result.funding_txid,signed.txid);
    assert.equal(result.funding_wtxid,signed.wtxid);
    assert.equal(result.signing_pubkey,terms.redeem_pubkey);
    assert.equal(result.unsigned_tx_hex,built.unsigned_tx_hex);
    assert.equal(result.txid,verified.txid);
    assert.equal(result.payout_script,terms.payout_script);
    assert.equal(result.net_amount_sat,String(BigInt(terms.amount)-1000n));
    for(const name of ['funds_authorized','broadcast_authorized','secret_exposure_authorized'])assert.equal(result[name],false);
    for(const name of ['secret','preimage','signed_tx_hex'])assert.equal(Object.hasOwn(result,name),false);
    assert.equal(sign(peerFunding,seed,nonce,JSON.stringify({...f.context,now_utc:'1800002000'})).signature_hex,result.signature_hex);
    const at=f.context.now_utc;
    const review={format:'purity-signet-wallet-reveal-review-v1',trade_id:result.trade_id,agreement_id:result.agreement_id,
      redeem_txid:result.txid,fee_sat:result.fee_sat,checked_at_utc:at,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,
      risk:{accept_event_id:f.context.accept.event_id,expires_at_utc:String(BigInt(at)+30n),second:{funding_txid:signed.txid,funding_wtxid:signed.wtxid,
        funding_vout:'0',notice_event_id:notice.event_id,chain_profile:result.chain_profile}}};
    const boundary={format:'purity-signet-wallet-reveal-boundary-v1',trade_id:result.trade_id,approved_at_utc:at,
      marked_at_utc:at,approved_review:review,final_review:review,secret_exposure_possible:true,funds_authorized:false,
      broadcast_authorized:false,secret_exposure_authorized:false};
    const assembly={boundary,funding_notice:notice,fees,unsigned_tx_hex:result.unsigned_tx_hex,signature_hex:result.signature_hex};
    const assemble=(request=assembly,context=ctx)=>JSON.parse(wasm.assemble_signet_first_redeem(seed,nonce,context,JSON.stringify(request)));
    if(reverse)assert.throws(()=>assemble());
    else{
      const final=assemble(),raw=Buffer.from(final.signed_tx_hex,'hex');
      assert.equal(final.format,'purity-signet-first-redeem-v1');
      assert.equal(final.txid,result.txid);
      assert.equal(final.wtxid,sha(sha(raw)).reverse().toString('hex'));
      assert.notEqual(final.wtxid,final.txid);
      assert.equal(final.secret_exposure_authorized,false);
      let offset=result.unsigned_tx_hex.length/2-2;
      assert.equal(raw[offset++],4);
      offset+=1+raw[offset];
      assert.equal(raw[offset++],32);
      assert.equal(sha(raw.subarray(offset,offset+32)).toString('hex'),f.own.secret_hash);
      const later=time=>JSON.stringify({...f.context,now_utc:String(time)});
      assert.equal(assemble(assembly,later(BigInt(at)+30n)).signed_tx_hex,final.signed_tx_hex);
      assert.throws(()=>assemble(assembly,later(BigInt(at)+31n)));
      const lasting={...review,risk:{...review.risk,expires_at_utc:'9999999999'}},deadline=BigInt(f.context.accept.payload.settlement.deadlines.latest_reveal_utc);
      const unexpired={...assembly,boundary:{...boundary,approved_review:lasting,final_review:lasting}};
      assert.equal(assemble(unexpired,later(deadline-1n)).signed_tx_hex,final.signed_tx_hex);
      assert.throws(()=>assemble(unexpired,later(deadline)));
      assert.throws(()=>assemble({...assembly,boundary:{...boundary,secret_exposure_possible:false}}));
      assert.throws(()=>assemble({...assembly,boundary:{...boundary,final_review:{...review,redeem_txid:'71'.repeat(32)}}}));
      assert.throws(()=>assemble({...assembly,signature_hex:'00'+result.signature_hex.slice(2)}));
    }
    assert.throws(()=>sign(peerFunding,peerSeed));
    assert.throws(()=>sign(peerFunding,seed,'e9'.repeat(32)));
    assert.throws(()=>sign({...peerFunding,fees:{...fees,fee_sat:'1001'}}));
    assert.throws(()=>sign({...peerFunding,fees:{...fees,local_min_net_amount:terms.amount}}));
    assert.throws(()=>sign({...peerFunding,secret:'11'.repeat(32)}));
    assert.throws(()=>sign({...peerFunding,funding_wtxid:'00'.repeat(32)}));
    assert.throws(()=>sign({...peerFunding,funding_tx_hex:unsignedFunding.unsigned_tx_hex,funding_wtxid:signed.txid}));
    const badNotice=edit=>signRiskEvent(notice,body=>edit(body.payload),2);
    assert.throws(()=>sign({...peerFunding,funding_notice:badNotice(payload=>{payload.txid='52'.repeat(32);})}));
    assert.throws(()=>sign({...peerFunding,funding_notice:badNotice(payload=>{payload.vout='1';})}));
    assert.throws(()=>sign({...peerFunding,funding_notice:badNotice(payload=>{payload.leg=f.localLeg;})}));
  }
});

test('Signet Participant assembles a first-leg redemption from an exact observed second-leg input',()=>{
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32),peerSeed=new Uint8Array(32).fill(8);
  const peer=JSON.parse(wasm.derive_browser_signet_wallet_public(peerSeed));
  const fees={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
  const secret=Buffer.alloc(32,7),wtxid=raw=>sha(sha(Buffer.from(raw,'hex'))).reverse().toString('hex');
  for(const side of ['SELL','BUY']){
    const f=ownedSignetFundingFixture(seed,nonce,wallet,{side,reverse:true}),ctx=JSON.stringify(f.context);
    const terms=f.context.accept.payload.settlement;
    const first=funding(f,'first'),second=funding(f,'second');
    const owner=peer[first.chain], firstRequest={...first.request,change_script:owner.script_pubkey,
      inputs:first.request.inputs.map(input=>({...input,script_pubkey:owner.script_pubkey}))};
    const firstFunding=JSON.parse(wasm.sign_signet_funding_template(peerSeed,first.chain,ctx,JSON.stringify(firstRequest),
      build(f,first.chain,owner,firstRequest).unsigned_tx_hex));
    const secondFunding=JSON.parse(wasm.sign_signet_funding_template(seed,second.chain,ctx,JSON.stringify(second.request),
      build(f,second.chain,second.owner,second.request).unsigned_tx_hex));
    const secondNotice=JSON.parse(JSON.parse(wasm.prepare_signet_funding_notice(seed,nonce,ctx,JSON.stringify(second.request),
      secondFunding.signed_tx_hex,'300',new Uint8Array(160).fill(12))).inner_event_json);
    const ownership=JSON.parse(wasm.verify_signet_swap_ownership(seed,nonce,ctx));
    const firstNotice=signRiskEvent(f.first_notice,event=>{
      event.author_pubkey=f.context.take.author_pubkey;
      event.created_at=f.context.now_utc;
      event.expires_at=String(Number(event.created_at)+60);
      Object.assign(event.payload,{leg:'first',trade_id:ownership.trade_id,agreement_id:ownership.agreement_id,
        txid:firstFunding.txid,vout:'0',amount:terms.first.amount,script_hash:ownership.first.script_pubkey.slice(4),
        ready_events:[f.initiator_ready,f.participant_ready]});
    },2);
    const firstRedeem=JSON.parse(wasm.sign_signet_redeem(seed,nonce,ctx,JSON.stringify({funding_notice:firstNotice,
      funding_tx_hex:firstFunding.signed_tx_hex,funding_wtxid:firstFunding.wtxid,fees})));
    const secondSpend=JSON.stringify({leg:'second',branch:'redeem',funding_txid:secondFunding.txid,funding_vout:'0',...fees});
    const unsigned=JSON.parse(wasm.build_swap_spend(ctx,secondSpend));
    const keyIndex=f.context.take.payload.keysets.findIndex(keys=>keys.chain_profile===terms.second.chain_profile);
    assert.notEqual(keyIndex,-1);
    const takerRedeemKey=(30+keyIndex*2).toString(16).padStart(64,'0');
    const {signature_hex}=JSON.parse(wasm.sign_swap_spend(ctx,secondSpend,unsigned.unsigned_tx_hex,takerRedeemKey));
    const script=Buffer.concat([Buffer.from('6382012088a820'+terms.secret_hash+'8821'+terms.second.redeem_pubkey+'ac6704','hex'),
      u32(terms.second.refund_locktime),Buffer.from('b17521'+terms.second.refund_pubkey+'ac68','hex')]);
    assert.equal(sha(script).toString('hex'),ownership.second.script_pubkey.slice(4));
    const secondRaw=Buffer.concat([Buffer.from(unsigned.unsigned_tx_hex.slice(0,8)+'0001'+unsigned.unsigned_tx_hex.slice(8,-8),'hex'),
      Buffer.from([4]),push(signature_hex),push(secret.toString('hex')),Buffer.from([1,1]),push(script.toString('hex')),
      Buffer.alloc(4)]).toString('hex');
    const request={first_funding_notice:firstNotice,first_funding_wtxid:firstFunding.wtxid,
      second_funding_notice:secondNotice,second_funding_wtxid:secondFunding.wtxid,
      observed_txid:unsigned.txid,observed_wtxid:wtxid(secondRaw),fees,
      unsigned_tx_hex:firstRedeem.unsigned_tx_hex,signature_hex:firstRedeem.signature_hex};
    const assemble=(scope=request,raw=secondRaw,localSeed=seed)=>JSON.parse(wasm.assemble_signet_participant_redeem(
      localSeed,nonce,ctx,JSON.stringify(scope),firstFunding.signed_tx_hex,secondFunding.signed_tx_hex,raw));
    const result=assemble(),raw=Buffer.from(result.signed_tx_hex,'hex');
    assert.equal(result.format,'purity-signet-participant-redeem-v1');
    assert.equal(result.chain,first.chain);
    assert.equal(result.txid,firstRedeem.txid);
    assert.equal(result.wtxid,wtxid(result.signed_tx_hex));
    assert.equal(result.funding_wtxid,firstFunding.wtxid);
    assert.equal(result.observed_funding_txid,secondFunding.txid);
    assert.equal(result.observed_txid,unsigned.txid);
    assert.equal(result.observed_wtxid,request.observed_wtxid);
    for(const field of ['secret','secret_hex','preimage','preimage_hex'])assert.equal(Object.hasOwn(result,field),false);
    for(const field of ['funds_authorized','broadcast_authorized','secret_exposure_authorized'])assert.equal(result[field],false);
    let offset=firstRedeem.unsigned_tx_hex.length/2-2;
    assert.equal(raw[offset++],4);
    offset+=1+raw[offset];
    assert.equal(raw[offset++],32);
    assert.deepEqual(raw.subarray(offset,offset+32),secret);
    assert.equal(assemble().signed_tx_hex,result.signed_tx_hex);
    assert.throws(()=>assemble({...request,observed_wtxid:'53'.repeat(32)}));
    assert.throws(()=>assemble({...request,first_funding_wtxid:secondFunding.wtxid}));
    assert.throws(()=>assemble({...request,second_funding_notice:firstNotice}));
    assert.throws(()=>assemble({...request,signature_hex:'00'+request.signature_hex.slice(2)}));
    assert.throws(()=>assemble(request,secondRaw,peerSeed));
    const changed=Buffer.from(secondRaw,'hex');
    let witness=unsigned.unsigned_tx_hex.length/2-2;
    assert.equal(changed[witness++],4);
    witness+=1+changed[witness];
    assert.equal(changed[witness++],32);
    changed[witness]^=1;
    assert.throws(()=>assemble({...request,observed_wtxid:wtxid(changed.toString('hex'))},changed.toString('hex')));
    const wrong=firstRedeem.unsigned_tx_hex;
    assert.throws(()=>assemble({...request,observed_txid:firstRedeem.txid,observed_wtxid:wtxid(wrong)},wrong));
  }
});

test('Signet refund signing reconstructs the exact owned funding outpoint and secret-free CLTV witness',()=>{
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32);
  for(const side of ['SELL','BUY'])for(const reverse of [false,true]){
    const f=ownedSignetFundingFixture(seed,nonce,wallet,{side,reverse}),leg=f.localLeg;
    const {chain,owner,request}=funding(f,leg);
    const ctx=JSON.stringify(f.context),body=JSON.stringify(request),unsigned=build(f,chain,owner,request);
    const signed=JSON.parse(wasm.sign_signet_funding_template(seed,chain,ctx,body,unsigned.unsigned_tx_hex));
    const policy={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
    const refund=(raw=signed.signed_tx_hex,params=policy,key=seed,id=nonce,context=ctx)=>JSON.parse(
      wasm.sign_signet_refund(key,id,context,body,raw,JSON.stringify(params)));
    const prepared=refund();
    const verify=(candidate=prepared.signed_tx_hex,fundingHex=signed.signed_tx_hex,fee='1000',pubkey=owner.pubkey)=>JSON.parse(
      wasm.verify_signet_refund_candidate(chain,ctx,body,pubkey,fundingHex,candidate,fee));
    const spend=JSON.stringify({leg,branch:'refund',funding_txid:signed.txid,funding_vout:'0',...policy});
    const built=JSON.parse(wasm.build_swap_spend(ctx,spend));
    const {refund_locktime,refund_script,amount}=f.context.accept.payload.settlement[leg];
    const verified=verify();
    assert.deepEqual(verified,{format:'purity-signet-verified-refund-v1',network:'signet',chain,leg,
      trade_id:prepared.trade_id,agreement_id:prepared.agreement_id,funding_txid:signed.txid,funding_wtxid:signed.wtxid,
      funding_vout:'0',refund_locktime,refund_script,fee_sat:'1000',net_amount_sat:String(BigInt(amount)-1000n),
      txid:prepared.txid,wtxid:prepared.wtxid,vsize:prepared.vsize,
      funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
    assert.throws(()=>verify(prepared.unsigned_tx_hex));
    assert.throws(()=>verify(prepared.signed_tx_hex,signed.signed_tx_hex,'999'));
    assert.throws(()=>verify(prepared.signed_tx_hex,unsigned.unsigned_tx_hex));
    const changedDestination=Buffer.from(prepared.signed_tx_hex,'hex');
    changedDestination[59]^=1;
    assert.throws(()=>verify(changedDestination.toString('hex')));
    const changedSignature=Buffer.from(prepared.signed_tx_hex,'hex');
    changedSignature[built.unsigned_tx_hex.length/2+6]^=1;
    assert.throws(()=>verify(changedSignature.toString('hex')));
    assert.equal(prepared.unsigned_tx_hex,built.unsigned_tx_hex);
    assert.equal(prepared.txid,built.txid);
    assert.equal(prepared.funding_txid,signed.txid);
    assert.equal(prepared.funding_wtxid,signed.wtxid);
    assert.equal(prepared.chain,chain);
    assert.equal(prepared.refund_locktime,refund_locktime);
    assert.equal(prepared.fee_sat,'1000');
    assert.equal(prepared.broadcast_authorized,false);
    assert.equal(prepared.secret_exposure_authorized,false);
    const raw=Buffer.from(prepared.signed_tx_hex,'hex'),stripped=Buffer.from(built.unsigned_tx_hex,'hex');
    assert.equal(raw.subarray(4,6).toString('hex'),'0001');
    assert.deepEqual(raw.subarray(6,6+stripped.length-8),stripped.subarray(4,-4));
    assert.deepEqual(raw.subarray(-4),u32(refund_locktime));
    assert.deepEqual(stripped.subarray(47,-4),Buffer.concat([u64(BigInt(amount)-1000n),push(refund_script)]));
    assert.equal(prepared.wtxid,sha(sha(raw)).reverse().toString('hex'));
    let offset=stripped.length-2;
    assert.equal(raw[offset++],3);
    const length=raw[offset++],signature=raw.subarray(offset,offset+length);offset+=length;
    assert.equal(raw[offset++],0);
    const scriptSize=raw[offset++];
    assert.equal(offset+scriptSize,raw.length-4);
    const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),
      JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.context.now_utc));
    assert.equal(sha(raw.subarray(offset,-4)).toString('hex'),agreement[leg].script_pubkey.slice(4));
    assert.equal(JSON.parse(wasm.verify_swap_spend_signature(ctx,spend,built.unsigned_tx_hex,signature.toString('hex'))).txid,prepared.txid);
    assert.throws(()=>refund(unsigned.unsigned_tx_hex));
    assert.throws(()=>refund(signed.signed_tx_hex,{...policy,fee_sat:'1001'}));
    assert.throws(()=>refund(signed.signed_tx_hex,{...policy,local_min_net_amount:amount}));
    assert.throws(()=>refund(signed.signed_tx_hex,{...policy,funding_vout:'1'}));
    const altered=Buffer.from(signed.signed_tx_hex,'hex');altered[unsigned.unsigned_tx_hex.length/2+10]^=1;
    assert.throws(()=>refund(altered.toString('hex')));
    assert.throws(()=>refund(signed.signed_tx_hex,policy,new Uint8Array(32).fill(8)));
    assert.throws(()=>refund(signed.signed_tx_hex,policy,seed,'e9'.repeat(32)));
  }
});

test('Signet local funding notice signs the original READY pair and exact funded output, then seals to the counterparty',()=>{
  const seed=new Uint8Array(32).fill(7),nonce='e8'.repeat(32),entropy=new Uint8Array(160).fill(12);
  for(const reverse of [false,true]){
    const f=ownedSignetFundingFixture(seed,nonce,wallet,{reverse}),leg=f.localLeg;
    const {chain,owner,request}=funding(f,leg),ctx=JSON.stringify(f.context),body=JSON.stringify(request);
    const frozen=build(f,chain,owner,request);
    const signed=JSON.parse(wasm.sign_signet_funding_template(seed,chain,ctx,body,frozen.unsigned_tx_hex));
    const stage=(tx=signed.signed_tx_hex,context=ctx,ttl='300')=>JSON.parse(wasm.prepare_signet_funding_notice(
      seed,nonce,context,body,tx,ttl,entropy));
    const staged=stage(),inner=JSON.parse(staged.inner_event_json),outer=JSON.parse(staged.outer_event_json);
    assert.equal(inner.author_pubkey,f.own.identity_pubkey);
    assert.deepEqual(inner.payload.ready_events,[f.initiator_ready,f.participant_ready]);
    assert.equal(inner.payload.leg,leg);
    assert.equal(inner.payload.txid,signed.txid);
    assert.equal(inner.payload.vout,'0');
    assert.equal(inner.payload.amount,signed.htlc_amount);
    assert.equal(outer.payload.recipient_mailbox,f.context.take.payload.contact.recipient_mailbox);
    const opened=JSON.parse(wasm.open_browser_peer_funding_notice(ctx,f.context.take.author_pubkey,staged.outer_event_json,
      '16'.padStart(64,'0'),f.context.now_utc));
    assert.equal(opened.inner_event_json,staged.inner_event_json);
    assert.throws(()=>stage(frozen.unsigned_tx_hex));
    assert.throws(()=>stage(signed.signed_tx_hex,ctx,'3601'));
    assert.throws(()=>stage(signed.signed_tx_hex,JSON.stringify({...f.context,now_utc:'1800000900'})));
  }
});

test('Signet profile IDs agree with independent fixtures and both legs produce exact unsigned funding',()=>{
  const market=JSON.parse(wasm.public_signet_market_profile());
  for(const side of ['SELL','BUY'])for(const reverse of [false,true]){
    const f=signetFundingFixture(true,side,reverse);
    assert.deepEqual(market,{...f.identities,asset_limits:f.context.asset_limits});
    for(const leg of ['first','second']){
      const {chain,owner,request,signed}=funding(f,leg);
      const built=build(f,chain,owner,request);
      const existing=JSON.parse(wasm.build_swap_funding(JSON.stringify(f.context),JSON.stringify(request)));
      const parsed=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),
        JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.context.now_utc));
      const raw=Buffer.concat([u32(2),Buffer.from([2]),...request.inputs.map(input=>Buffer.concat([
        Buffer.from(input.txid,'hex').reverse(),u32(input.vout),Buffer.from([0]),u32(0xfffffffd),
      ])),Buffer.from([2]),u64(signed.amount),push(parsed[leg].script_pubkey),u64(100000),push(owner.script_pubkey),u32(0)]);
      assert.deepEqual(built,{...existing,network:'signet',chain,htlc_amount:signed.amount,change_vout:'1',
        funds_authorized:false,signing_authorized:false,broadcast_authorized:false});
      assert.equal(built.unsigned_tx_hex,raw.toString('hex'));
      assert.equal(built.txid,sha(sha(raw)).reverse().toString('hex'));
      assert.equal(built.htlc_vout,'0');
    }
  }
});

test('Signet funding template rejects other profiles, mismatched ownership, missing READY and unsafe money inputs',()=>{
  const f=signetFundingFixture(true),{chain,owner,request}=funding(f,'first');
  const reject=change=>{const r=structuredClone(request);change(r);assert.throws(()=>build(f,chain,owner,r));};
  for(const change of [
    r=>{r.inputs[0].script_pubkey=wallet.bitcoin.script_pubkey;},
    r=>{r.change_script=wallet.bitcoin.script_pubkey;},
    r=>{r.inputs[1]={...r.inputs[0]};},
    r=>{r.inputs[0].txid='00'.repeat(32);r.inputs[0].vout='4294967295';},
    r=>{r.fee_sat='1001';},r=>{r.local_cpfp_reserve='100001';},r=>{r.participant_ready=null;},
  ])reject(change);
  assert.throws(()=>build(f,'bitcoin',owner,request));
  assert.throws(()=>build(f,'mainnet',owner,request));
  assert.throws(()=>build({...f,context:{...f.context,now_utc:'1800000400'}},chain,owner,request));
  assert.throws(()=>build({...f,context:{...f.context,asset_limits:{...f.context.asset_limits,base_dust:'1'}}},chain,owner,request));
  const foreign=signetFundingFixture(false),other=funding(foreign,'first');
  assert.throws(()=>build(foreign,other.chain,other.owner,other.request));
});

test('Signet funding signer rebuilds the frozen transaction and emits valid native SegWit witnesses for both chains',()=>{
  for(const side of ['SELL','BUY'])for(const reverse of [false,true]){
    const f=signetFundingFixture(true,side,reverse);
    for(const leg of ['first','second']){
      const {chain,owner,request}=funding(f,leg);
      const frozen=build(f,chain,owner,request);
      const signed=JSON.parse(wasm.sign_signet_funding_template(new Uint8Array(32).fill(7),chain,
        JSON.stringify(f.context),JSON.stringify(request),frozen.unsigned_tx_hex));
      const raw=Buffer.from(signed.signed_tx_hex,'hex'),unsigned=Buffer.from(frozen.unsigned_tx_hex,'hex');
      assert.deepEqual(raw.subarray(4,6),Buffer.from([0,1]));
      assert.deepEqual(raw.subarray(6,6+unsigned.length-8),unsigned.subarray(4,-4));
      assert.deepEqual(raw.subarray(-4),unsigned.subarray(-4));
      const prevouts=Buffer.concat(request.inputs.map(i=>Buffer.concat([Buffer.from(i.txid,'hex').reverse(),u32(i.vout)])));
      const sequences=Buffer.concat(request.inputs.map(()=>u32(0xfffffffd)));
      const outputs=unsigned.subarray(6+41*request.inputs.length,-4);
      const scriptCode=Buffer.from('1976a914'+owner.script_pubkey.slice(4)+'88ac','hex');
      const pubkey=createPublicKey({type:'spki',format:'der',key:Buffer.from(
        '3036301006072a8648ce3d020106052b8104000a032200'+owner.pubkey,'hex')});
      let offset=6+unsigned.length-8;
      for(const [index,input] of request.inputs.entries()){
        assert.equal(raw[offset++],2);
        const length=raw[offset++];
        const signature=raw.subarray(offset,offset+length);offset+=length;
        assert.equal(signature.at(-1),1);
        assert.equal(raw[offset++],33);
        assert.equal(raw.subarray(offset,offset+33).toString('hex'),owner.pubkey);offset+=33;
        const preimage=Buffer.concat([u32(2),sha(sha(prevouts)),sha(sha(sequences)),prevouts.subarray(index*36,(index+1)*36),
          scriptCode,u64(input.amount),u32(0xfffffffd),sha(sha(outputs)),u32(0),u32(1)]);
        assert.equal(verify('sha256',sha(preimage),pubkey,signature.subarray(0,-1)),true);
      }
      assert.equal(offset,raw.length-4);
      assert.equal(signed.wtxid,sha(sha(raw)).reverse().toString('hex'));
      assert.equal(signed.vsize,String(Math.ceil((unsigned.length*3+raw.length)/4)));
      const {signed_tx_hex,wtxid,vsize,...template}=signed;
      assert.deepEqual(template,frozen);
      const check=(tx=signed_tx_hex,key=owner.pubkey)=>JSON.parse(wasm.verify_signet_signed_funding(
        chain,JSON.stringify(f.context),JSON.stringify(request),key,tx));
      assert.deepEqual(check(),{txid:frozen.txid,wtxid,vsize,vout:'0',amount_sat:request.inputs[0].amount,
        script_pubkey:outputs.subarray(9,43).toString('hex')});
      assert.throws(()=>check(frozen.unsigned_tx_hex));
      assert.throws(()=>check(signed_tx_hex, wallet[chain==='bitcoin'?'purity':'bitcoin'].pubkey));
      const corrupt=Buffer.from(raw);
      corrupt[6+unsigned.length-8+8]^=1;
      assert.throws(()=>check(corrupt.toString('hex')));
    }
  }
});

test('Signet funding signer rejects a changed frozen transaction, wrong seed, wrong chain and expired READY context',()=>{
  const f=signetFundingFixture(true),{chain,owner,request}=funding(f,'first');
  const frozen=build(f,chain,owner,request);
  const sign=({seed=7,network=chain,context=f.context,body=request,tx=frozen.unsigned_tx_hex}={})=>
    wasm.sign_signet_funding_template(new Uint8Array(32).fill(seed),network,JSON.stringify(context),JSON.stringify(body),tx);
  assert.equal(typeof wasm.sign_signet_funding_template,'function');
  assert.throws(()=>sign({seed:8}));
  assert.throws(()=>sign({network:'bitcoin'}));
  assert.throws(()=>sign({network:'mainnet'}));
  assert.throws(()=>sign({tx:frozen.unsigned_tx_hex.slice(0,-2)+'01'}));
  assert.throws(()=>sign({body:{...request,inputs:[{...request.inputs[0],amount:'1'},request.inputs[1]]}}));
  assert.throws(()=>sign({body:{...request,change_script:wallet.bitcoin.script_pubkey}}));
  assert.throws(()=>sign({body:{...request,participant_ready:null}}));
  assert.throws(()=>sign({context:{...f.context,now_utc:'1800000400'}}));
});

test('Signet first funding notice binds both READYs, the exact first outpoint and signed chain floors',()=>{
  for(const reverse of [false,true]){
    const f=signetFundingFixture(true,'SELL',reverse),{order,take,accept,asset_limits}=f.context;
    const context={...f.context,now_utc:'1800000401'};
    const first=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(order),JSON.stringify(take),
      JSON.stringify(accept),JSON.stringify(asset_limits),f.context.now_utc)).first;
    const first_notice=signRiskEvent(f.first_notice,b=>{b.payload.script_hash=first.script_pubkey.slice(4);},reverse?2:1);
    const request={first_notice,initiator_ready:f.initiator_ready,participant_ready:f.participant_ready};
    const read=(ctx=context,body=request)=>JSON.parse(wasm.verify_signet_first_funding_notice(JSON.stringify(ctx),JSON.stringify(body)));
    assert.equal(typeof wasm.verify_signet_first_funding_notice,'function');
    const result=read();
    assert.deepEqual(result,{format:'purity-signet-first-funding-notice-v1',chain:reverse?'bitcoin':'purity',
      chain_profile:first.chain_profile,trade_id:accept.payload.trade_id,agreement_id:accept.payload.agreement_id,
      notice_event_id:first_notice.event_id,txid:first_notice.payload.txid,vout:'0',amount_sat:first.amount,
      script_pubkey:first.script_pubkey,min_confirmations:'1',min_chainwork_delta:'0',second_funding_utc:'1800000800',
      funds_authorized:false});
    assert.throws(()=>read(context,{...request,first_notice:f.first_notice}));
    const reissue=(alter,actor=reverse?2:1)=>signRiskEvent(first_notice,alter,actor);
    assert.throws(()=>read(context,{...request,first_notice:reissue(b=>{b.author_pubkey=reverse?order.author_pubkey:take.author_pubkey;},reverse?1:2)}));
    assert.throws(()=>read(context,{...request,first_notice:reissue(b=>{b.payload.vout='1';})}));
    const different=signRiskEvent(request.participant_ready,b=>{b.nonce='e1'.repeat(32);},reverse?1:2);
    assert.throws(()=>read(context,{...request,participant_ready:different}));
    assert.throws(()=>read({...context,now_utc:'1800000800'}));
  }
});

test('Signet funding risk enforces each signed chain MTP budget and a separate local UTC reserve',()=>{
  for(const side of ['BUY','SELL'])for(const leg of ['first','second']){
    const f=signetFundingFixture(true,side),{chain,owner,request,signed}=funding(f,leg);
    const frozen=build(f,chain,owner,request);
    const evidence={bitcoin_mtp:'1800000000',purity_mtp:'1800000000',max_own_amount:signed.amount,
      max_fee_sat:'1000',min_refund_headroom_seconds:'300'};
    const review=(changes={},ctx=f.context,body=request)=>JSON.parse(wasm.check_signet_funding_risk(
      chain,JSON.stringify(ctx),JSON.stringify(body),owner.pubkey,JSON.stringify({...evidence,...changes})));
    assert.equal(typeof wasm.check_signet_funding_risk,'function');
    const result=review();
    assert.deepEqual({...result,peer_watch_script:undefined},{trade_id:frozen.trade_id,agreement_id:frozen.agreement_id,
      leg,txid:frozen.txid,peer_watch_script:undefined});
    assert.match(result.peer_watch_script,/^0020[0-9a-f]{64}$/);
    const first=f.context.accept.payload.settlement.first;
    const firstChain=first.chain_profile===f.identities.profiles.purity.id?'purity':'bitcoin';
    const secondChain=firstChain==='purity'?'bitcoin':'purity';
    assert.throws(()=>review({[firstChain+'_mtp']:'1800006960'}),/MTP headroom/);
    assert.throws(()=>review({[secondChain+'_mtp']:'1800003420'}),/MTP headroom/);
    assert.throws(()=>review({[firstChain+'_mtp']:'1800006959'}),/invalid local transaction request/);
    assert.throws(()=>review({max_own_amount:String(BigInt(signed.amount)-1n)}));
    assert.throws(()=>review({max_fee_sat:'999'}));
    assert.throws(()=>review({min_refund_headroom_seconds:'3587'}),/UTC headroom/);
    assert.throws(()=>review({min_refund_headroom_seconds:'18446744073709551615'}));
    assert.throws(()=>review({},f.context,{...request,participant_ready:null}));
  }
});

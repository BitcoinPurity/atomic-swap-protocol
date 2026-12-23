import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {fundingReviewFixture,appendFundingModel} from '../helpers/funding-review.mjs';
import {branchEnvelope,readerConfig} from '../helpers/isolation-reader.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.assessSwapFunding,'function','real compiled funding reader method required'));
test('Electrum funding review binds both legs, rejects spent inputs, and never fetches headers or blocks in the browser', async () => {
  const fixture = fundingReviewFixture();
  appendFundingModel(fixture);
  const calls = [];
  let available = true, persisted = false, published = 0, fundingPresent = true;
  const readers = Object.fromEntries(['first','second'].map(name => {
    const leg = fixture.legs[name], hashes = leg.headers.map(hash), height = String(leg.tipHeight);
    const times = leg.headers.slice(-11).map(raw => Buffer.from(raw,'hex').readUInt32LE(68));
    const tip = {hash:hashes.at(-1),height,mtp:String([...times].sort((a,b)=>a-b)[Math.floor(times.length/2)]),
      block_time:String(times.at(-1)),chainwork:(BigInt(leg.tipHeight+1)*2n).toString(16).padStart(64,'0'),
      observed_at_utc:fixture.now};
    const coinbase = (at) => {
      const raw = leg.transactions[Number(at)-1][0], id = hash(raw);
      return {txid:id,wtxid:id,tx_hex:raw,location:{status:"confirmed",block_hash:hashes[Number(at)],
        height:at,confirmations:String(BigInt(height)-BigInt(at)+1n)}};
    };
    const fetcher = async (_url,opts) => {
      const q = JSON.parse(opts.body);
      calls.push({name,op:q.op});
      let result;
      if(q.op==="tip")result={chain:"regtest",source:"electrum",blocks:leg.tipHeight,bestblockhash:tip.hash};
      else if(q.op==="electrum_positions")result={tip_hash:tip.hash,tip_height:tip.height,tip,
        positions:q.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};
      else if(q.op==="electrum_coinbase")result={format:"regtest-electrum-coinbase-v1",tip,transaction:coinbase(q.height)};
      else if(q.op==="electrum_transaction"){
        const known=coinbase(q.height);assert.equal(known.txid,q.txid);
        result={format:"regtest-electrum-transaction-v1",tip,transaction:known};
      }
      else if(q.op==="electrum_script_history") {
        const final=fixture.candidates.first.final;
        result={format:"regtest-electrum-script-history-v1",tip,script_pubkey:q.script_pubkey,from_height:q.from_height,
          next_height:String(BigInt(height)+1n),transactions:name==="first"&&fundingPresent
            ? [{txid:final.txid,tx_hex:final.signed_tx_hex,height,block_hash:tip.hash}]:[]};
      }
      else if(q.op==="electrum_outpoint"){
        let funding=coinbase("1");
        if(q.txid!==funding.txid){
          assert.equal(name,"first");
          const final=fixture.candidates.first.final;
          assert.equal(q.txid,final.txid);
          funding=fundingPresent?{txid:final.txid,wtxid:final.wtxid,tx_hex:final.signed_tx_hex,
            location:{status:"confirmed",block_hash:tip.hash,height,confirmations:"1"}}:null;
        }
        result={format:"regtest-electrum-outpoint-v1",tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,
          available:funding!==null&&available,funding,spender:null,spend_parent_mtp:null};
      } else if (q.op==="electrum_fee") {
        assert.equal(q.raw,undefined);
        result={format:"regtest-electrum-fee-v1",requested_blocks:q.blocks,tip,
          estimate:{blocks:q.blocks,sat_per_kvb:"1000"}};
      } else if (q.op==="electrum_funding_broadcast") {
        assert(persisted);
        const final=fixture.candidates.first.final;
        assert.deepEqual([q.txid,q.wtxid,q.raw],[final.txid,final.wtxid,final.signed_tx_hex]);
        published++;
        return new Response(null,{status:502});
      } else assert.fail("unexpected request " + q.op);
      if(q.op!=="tip")assert.equal(q.expected_tip_hash,tip.hash);
      return Response.json({version:"experimental-1",network:"regtest",profile:profileId(leg.profile),result});
    };
    return [name, new BrowserChainBackend(readerConfig(leg), wasm, fetcher, () => fixture.now)];
  }));
  const first=await readers.first.getVerifiedSnapshot(), second=await readers.second.getVerifiedSnapshot();
  assert.equal(first.tip.source,"electrum");
  const assess = (leg) => {
    const {built,final,...request}=fixture.candidates[leg];
    const locator={root_height:"1",root_vout:"0",outpoint_txid:fixture.legs[leg].rootTxid,outpoint_vout:"0",steps:[]};
    return readers.first.assessSwapFunding(first,readers.second,second,JSON.stringify(fixture.context),JSON.stringify(request),
      fixture.actor(leg),[locator],leg==="second"?"102":undefined);
  };
  for(const leg of ["first","second"]){
    const result=await assess(leg);
    assert.equal(result.txid,fixture.candidates[leg].final.txid);
    assert.equal(result.inputs[0].source,"electrum");
    assert.equal(result.funds_authorized,false);
    if(leg==="second")assert.equal(result.first_funding.txid,fixture.candidates.first.final.txid);
  }
  const {built,final,...request}=fixture.candidates.first;
  const locator={root_height:"1",root_vout:"0",outpoint_txid:fixture.legs.first.rootTxid,outpoint_vout:"0",steps:[]};
  const unsignedEvidence=()=>readers.first.getIsolatedInputEvidence(first,readers.second,second,locator,
    {min_root_height:"0",min_root_depth:request.policy.min_root_depth});
  const evidence=await unsignedEvidence();
  assert.equal(evidence.ancestry.source,"electrum");
  assert.equal(evidence.ancestry.outpoint_txid,locator.outpoint_txid);
  assert.equal(evidence.consumption.source,"electrum");
  assert.equal(evidence.consumption.chain_status,"no_confirmed_spend");
  assert.equal(evidence.consumption.funds_authorized,false);
  const transaction=await readers.first.getConfirmedTransaction(first,locator.outpoint_txid,"1");
  assert.equal(transaction.block_hash,evidence.consumption.creation_block_hash);
  assert.equal(transaction.txid,locator.outpoint_txid);
  const notice=fixture.candidates.second.first_notice.payload;
  const firstOutput=()=>readers.first.getElectrumUnspentOutput(first,notice.txid,notice.vout,"102","0020"+notice.script_hash);
  const confirmed=await firstOutput();
  assert.equal(confirmed.transaction.txid,notice.txid);
  assert.equal(confirmed.outpoint.source,"electrum");
  assert.equal(confirmed.outpoint.confirmations,"1");
  const fee={target_blocks:"2",min_sat_per_kvb:"1000",max_sat_per_kvb:"5000",require_estimate:true};
  const checked=(consume)=>readers.first.withCheckedFunding(first,readers.second,second,JSON.stringify(fixture.context),
    JSON.stringify(request),fixture.actor("first"),[locator],fee,consume);
  await assert.rejects(()=>checked(async (_review,assessment,send)=>{
    assert.equal(assessment.node_hint.source,"electrum_fee_policy");
    return send(()=>{persisted=true;available=false;},()=>{});
  }));
  assert.equal(published,0);
  persisted=false;available=true;
  const delivery=await checked(async (_review,_assessment,send)=>send(()=>{persisted=true;},()=>{}));
  assert.deepEqual(delivery,{state:"unknown",txid:final.txid});
  assert.equal(published,1);
  const agreement=JSON.parse(wasm.validate_swap_agreement(
    ...[fixture.context.order,fixture.context.take,fixture.context.accept,fixture.context.asset_limits].map(x=>JSON.stringify(x)),fixture.now));
  const discovery=await readers.first.discoverConfirmedScript(first,agreement.first.script_pubkey,"1");
  assert.equal(discovery.source,"electrum");
  assert.deepEqual(discovery.matches.map(match=>match.txid),[final.txid]);
  const lifecycle=await readers.first.getFundingLifecycle(first,JSON.stringify(fixture.context),JSON.stringify(request),
    fixture.actor("first"),fixture.now,agreement.first.script_pubkey,"1");
  assert.equal(lifecycle.observation.source,"electrum");
  assert.equal(lifecycle.observation.status,"confirmed_no_confirmed_spend");
  assert.equal(lifecycle.observation.funding.confirmed_wtxid,final.wtxid);
  available=false;
  await assert.rejects(()=>assess("first"));
  await assert.rejects(unsignedEvidence);
  await assert.rejects(firstOutput);
  available=true;persisted=false;fundingPresent=false;
  const context=JSON.stringify(fixture.context),actor=fixture.actor("first"),control=new wasm.BrowserSwapState(context,actor);
  const initial=JSON.parse(control.snapshot());control.free();
  let revision=0,saved={trade_id:initial.trade_id,agreement_id:initial.agreement_id,state:initial.state,
    private_material:{signed_context_json:context,local_author_pubkey:actor},runtime:{},outbox:[]};
  const writer={epoch:"1",check:()=>{},read:async()=>({revision:String(revision),snapshot:structuredClone(saved)}),
    commit:async(expected,next)=>{
      assert.equal(expected,String(revision));saved=structuredClone(next);
      persisted=Boolean(saved.private_material.funding_attempt_1);
      return String(++revision);
    }};
  const watcher=()=>new BrowserSwapWatcher(writer,context,actor,wasm,readers,{interval_ms:1,clock:()=>fixture.now});
  const live=watcher(),stop=new AbortController(),approvals=[];
  await live.run(async()=>{
    await live.queueLocalReady(JSON.stringify(request.funding.initiator_ready));
    await live.recordPeerReady(JSON.stringify(request.funding.participant_ready));
    assert.equal(await live.freezeFunding(JSON.stringify(request),[locator]),final.txid);
    await live.queueFunding([locator],fee,review=>{approvals.push(review.operation);return true;});
    await assert.rejects(()=>live.dispatchFunding([locator],fee,()=>false));
    assert.equal(published,1);
    assert.deepEqual(await live.dispatchFunding([locator],fee,review=>{approvals.push(review.operation);return true;}),
      {state:"unknown",txid:final.txid});
    assert.equal(saved.private_material.funding_attempt_1.assessment.node_hint.source,"electrum_fee_policy");
    await assert.rejects(()=>live.dispatchFunding([locator],fee,()=>assert.fail("duplicate approval")),/already attempted/);
    stop.abort();
  },stop.signal);
  assert.deepEqual(approvals,["QUEUE_FUNDING","BROADCAST_FUNDING"]);
  assert.equal(published,2);
  fundingPresent=true;
  const cold=watcher(),coldStop=new AbortController();
  await cold.run(async()=>{
    assert.equal(saved.runtime.funding_observation.funding.confirmed_wtxid,final.wtxid);
    assert.equal(saved.runtime.funding_deliveries[0].result.state,"unknown");
    assert.equal(published,2);
    coldStop.abort();
  },coldStop.signal);
  assert(calls.some(({op})=>op==="electrum_outpoint"));
  assert(calls.every(({op})=>!["header","block","transaction","funding_preflight","broadcast"].includes(op)));
});
function environment(second=false, legacy=false) {
  const f=fundingReviewFixture();if(second)appendFundingModel(f);const calls=[],now={value:f.now};let hook=()=>{},reviewFree=0;
  const tracked={...wasm,BrowserFundingReview:function(...args){const r=new wasm.BrowserFundingReview(...args),free=r.free.bind(r);r.free=()=>{reviewFree++;free();};return r;}};
  const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(readerConfig(f.legs[name]),tracked,async(_url,opts)=>{const q=JSON.parse(opts.body);calls.push({name,q});await hook(q,name);return new Response(JSON.stringify(legacy?branchEnvelope(f.legs[name])(q):recoveryIndex(wasm,f.legs[name],f.now,[],q)),{headers:{'content-type':'application/json'}});},()=>now.value)]));
  const leg=second?'second':'first',{built,final,...request}=f.candidates[leg];
  const locator={root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]};
  return {f,leg,request,readers,calls,now,onRead:h=>{hook=h;},freed:()=>reviewFree,run:(a,b,signal)=>readers.first.assessSwapFunding(a,readers.second,b,JSON.stringify(f.context),JSON.stringify(request),f.actor(leg),[locator],second?'102':undefined,signal)};
}
test('funding and isolation reject legacy gateways at each chain tip',async()=>{
  const e=environment(false,true);
  for(const reader of Object.values(e.readers))
    await assert.rejects(()=>reader.getVerifiedSnapshot(),/requires Electrum/);
  assert.deepEqual(e.calls,[{name:'first',q:{op:'tip'}},{name:'second',q:{op:'tip'}}]);
});
test('funding reader verifies current dual snapshots, every isolated input and exact candidate before returning immutable conditional evidence',async()=>{
  const e=environment(),a=await e.readers.first.getVerifiedSnapshot(),b=await e.readers.second.getVerifiedSnapshot(),result=await e.run(a,b);
  assert.equal(result.txid,e.f.candidates.first.final.txid);assert.equal(result.decision,'passes_declared_fixed_path_funding_assumptions');assert.equal(result.funds_authorized,false);assert.equal(result.broadcast_authorized,false);
  assert(Object.isFrozen(result));assert(Object.isFrozen(result.inputs));assert(Object.isFrozen(result.inputs[0]));assert(Object.isFrozen(result.first));assert.equal(e.freed(),1);
});
test('second funding reader binds the first HTLC and its inputs in the same native review',async()=>{
  const e=environment(true),a=await e.readers.first.getVerifiedSnapshot(),b=await e.readers.second.getVerifiedSnapshot(),result=await e.run(a,b);
  assert.equal(result.leg,'second');assert.equal(result.first_funding.txid,e.f.candidates.first.final.txid);assert(Object.isFrozen(result.first_funding));assert.equal(e.freed(),1);
});
test('funding reader refuses foreign snapshot ownership before I/O and cannot pass an absent or mismatched input locator',async()=>{
  const e=environment(),a=await e.readers.first.getVerifiedSnapshot(),b=await e.readers.second.getVerifiedSnapshot();e.calls.length=0;
  await assert.rejects(()=>e.run(structuredClone(a),b));assert.equal(e.calls.length,0);
  const args=[a,e.readers.second,b,JSON.stringify(e.f.context),JSON.stringify(e.request),e.f.actor('first')];
  await assert.rejects(()=>e.readers.first.assessSwapFunding(...args,[]));
  await assert.rejects(()=>e.readers.first.assessSwapFunding(...args,[{root_height:'1',root_vout:'0',outpoint_txid:'ff'.repeat(32),outpoint_vout:'0',steps:[]}]));
});
test('time expiry or cancellation during the input read refuses funding and frees every native object',async()=>{
  for(const cancelled of [false,true]){
    const e=environment(),a=await e.readers.first.getVerifiedSnapshot(),b=await e.readers.second.getVerifiedSnapshot(),stop=new AbortController();
    e.onRead(q=>{if(q.op==='electrum_coinbase'){if(cancelled)stop.abort();else e.now.value=String(BigInt(e.f.now)+31n);}});
    await assert.rejects(()=>e.run(a,b,stop.signal));assert.equal(e.freed(),1);
  }
});
test('tip change at the final review boundary refuses an otherwise valid candidate and releases its completed native review',async()=>{
  const e=environment(),a=await e.readers.first.getVerifiedSnapshot(),b=await e.readers.second.getVerifiedSnapshot();let tips=0;
  e.onRead((q,name)=>{if(q.op==='tip'&&name==='first'&&++tips===1)e.f.legs.first.headers=e.f.legs.first.headers.slice(0,-1);});
  await assert.rejects(()=>e.run(a,b));assert.equal(e.freed(),1);
});

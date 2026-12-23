import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {matureRefund,refundRequest} from '../helpers/refund-review.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('legacy gateways cannot trigger refund preparation or publication reads',async()=>{
  const e=environment();e.useLegacySource();
  await assert.rejects(()=>e.readers.first.getVerifiedSnapshot(),/requires Electrum/);
  assert.deepEqual(e.calls.map(({q})=>q.op),['tip']);
});

function indexedRefund(e,fundingHeight,refund){
  const {final}=e.f.candidates.first;
  const fundingState={available:true,wtxid:final.wtxid,medianTime:undefined};
  const indexedCalls=[];
  e.onQuery((q,name)=>{
    indexedCalls.push(q.op);
    const branch=e.f.legs[name],hashes=branch.headers.map(hash),height=String(branch.tipHeight);
    const times=branch.headers.slice(-11).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68));
    const tip={hash:hashes.at(-1),height,mtp:fundingState.medianTime??String([...times].sort((a,b)=>a-b)[5]),
      block_time:String(times.at(-1)),chainwork:(BigInt(height)*2n+2n).toString(16).padStart(64,'0'),observed_at_utc:e.f.now};
    let result;
    if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:branch.tipHeight,bestblockhash:tip.hash};
    else if(q.op==='electrum_positions')result={tip_hash:tip.hash,tip_height:height,tip,
      positions:q.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};
    else if(q.op==='electrum_outpoint'){
      assert.equal(name,'first');
      assert.equal(q.txid,final.txid);
      assert.equal(q.vout,'0');
      result={format:'regtest-electrum-outpoint-v1',tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,
        available:fundingState.available,funding:{txid:final.txid,wtxid:fundingState.wtxid,tx_hex:final.signed_tx_hex,location:{status:'confirmed',
          height:String(fundingHeight),block_hash:hashes[fundingHeight],confirmations:String(branch.tipHeight-fundingHeight+1)}},
        spender:null,spend_parent_mtp:null};
    } else if(q.op==='electrum_script_history'){
      result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:q.script_pubkey,from_height:q.from_height,
        next_height:String(BigInt(height)+1n),transactions:name==='first'
          ? [{txid:final.txid,tx_hex:final.signed_tx_hex,height:String(fundingHeight),block_hash:hashes[fundingHeight]}]:[]};
    } else if(q.op==='electrum_fee'&&refund){
      assert.equal(q.raw,undefined);
      result={format:'regtest-electrum-fee-v1',requested_blocks:q.blocks,tip,estimate:{blocks:q.blocks,sat_per_kvb:'1000'}};
    } else if(q.op==='electrum_refund_broadcast'&&refund){
      assert(e.saved().private_material.refund_attempt_1);
      assert.deepEqual([q.raw,q.txid,q.wtxid,q.fee_sat],[refund.raw,refund.txid,hash(refund.raw),'1000']);
      fundingState.available=false;
      result={state:'unknown',txid:refund.txid};
    } else assert.fail(`unexpected ${q.op} for Electrum refund`);
    return {version:'experimental-1',network:'regtest',profile:profileId(branch.profile),result};
  });
  return {fundingState,indexedCalls};
}

test('Electrum refund preparation uses indexed funding, current unspent status and the reported median time', async () => {
  const e=environment();
  const fundingHeight=e.f.legs.first.tipHeight+1;
  matureRefund(e.f,'first');
  const {built,final,...frozen}=e.f.candidates.first;
  const {request,expected}=refundRequest(e.f,'first');
  const refundTime=e.f.context.accept.payload.settlement.first.refund_locktime;
  const {fundingState,indexedCalls}=indexedRefund(e,fundingHeight,expected);
  const reader=e.readers.first;
  const args=snapshot=>[snapshot,JSON.stringify(e.f.context),JSON.stringify(frozen),e.f.actor('first'),e.f.context.now_utc];
  const signed=(snapshot,consume)=>reader.withReviewedRefund(...args(snapshot),JSON.stringify(request),consume);
  const {signature_hex,...parameters}=request;
  const unsigned=(snapshot,consume)=>reader.withReviewedRefundPlan(...args(snapshot),JSON.stringify(parameters),consume);
  const snapshot=await reader.getVerifiedSnapshot();
  await unsigned(snapshot,(_review,plan)=>{
    assert.equal(plan.funding_observation.source,'electrum');
    assert.equal(plan.refund_locktime,refundTime);
    assert.equal(plan.template.branch,'refund');
  });
  await signed(snapshot,(_review,record)=>assert.equal(record.signed_tx_hex,expected.raw));
  await assert.rejects(()=>signed(snapshot,()=>{fundingState.available=false;}));
  await assert.rejects(()=>unsigned(snapshot,()=>assert.fail('consumed unavailable refund')));
  fundingState.available=true;fundingState.wtxid='aa'.repeat(32);
  await assert.rejects(()=>signed(snapshot,()=>assert.fail('consumed altered funding witness')));
  await assert.rejects(()=>unsigned(structuredClone(snapshot),()=>assert.fail('consumed a foreign snapshot')));
  fundingState.wtxid=final.wtxid;
  const fee={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'5000',require_estimate:true};
  await assert.rejects(()=>reader.withCheckedRefund(...args(snapshot),JSON.stringify(request),fee,
    (_review,_assessment,send)=>send(async()=>{fundingState.available=false;},()=>{})));
  assert(!indexedCalls.includes('electrum_refund_broadcast'));
  fundingState.available=true;
  fundingState.medianTime=refundTime;
  const immature=await reader.getVerifiedSnapshot();
  await assert.rejects(()=>unsigned(immature,()=>assert.fail('consumed immature refund')));
  assert(indexedCalls.every(op=>['tip','electrum_positions','electrum_outpoint','electrum_fee'].includes(op)));
});

test('the workbench queues and broadcasts a locally checked Electrum refund with independent approvals',async()=>{
  const e=environment(), watcher=e.watcher(), stop=new AbortController();
  let round=0, indexedCalls;
  await watcher.run(async status=>{
    if(++round===1){
      await e.stage(watcher);
      const fundingHeight=e.f.legs.first.tipHeight+1;
      matureRefund(e.f,'first');
      ({indexedCalls}=indexedRefund(e,fundingHeight,refundRequest(e.f,'first').expected));
      return;
    }
    assert.equal(status.paused,false);
    const {request,expected}=refundRequest(e.f,'first');
    await assert.rejects(()=>watcher.queueRefund(JSON.stringify(request),()=>false),/approval declined/);
    assert.equal(e.saved().private_material.queued_refund,undefined);
    const action=await watcher.queueRefund(JSON.stringify(request),approval=>{
      assert.equal(approval.operation,'QUEUE_REFUND');
      assert.equal(approval.record.signed_tx_hex,expected.raw);
      assert.equal(approval.record.funding_observation.source,'electrum');
      return true;
    });
    assert.equal(action,'refund:'+expected.txid);
    assert.equal(e.saved().outbox.at(-1).payload.raw_hex,expected.raw);
    const fee={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'5000',require_estimate:true};
    await assert.rejects(()=>watcher.dispatchRefund(fee,()=>false),/approval declined/);
    assert(!indexedCalls.includes('electrum_refund_broadcast'));
    assert.deepEqual(await watcher.dispatchRefund(fee,approval=>{
      assert.equal(approval.operation,'BROADCAST_REFUND');
      assert.equal(approval.assessment.node_hint.source,'electrum_fee_policy');
      assert.equal(approval.assessment.node_hint.mempool_acceptance,'not_requested');
      return true;
    }),{state:'unknown',txid:expected.txid});
    const saved=await e.writer.read();
    const history=JSON.parse(wasm.validate_browser_ordinary_refund_history(JSON.stringify(saved.snapshot),saved.revision,e.writer.epoch));
    assert.equal(history.attempt_count,'1');
    assert.equal(history.delivery_count,'1');
    const observation=saved.snapshot.private_material.refund_attempt_1.assessment.record.funding_observation;
    observation.funding.confirmed_wtxid='11'.repeat(32);
    assert.throws(()=>wasm.validate_browser_ordinary_refund_history(JSON.stringify(saved.snapshot),saved.revision,e.writer.epoch));
    await assert.rejects(()=>watcher.dispatchRefund(fee,()=>assert.fail('duplicate refund approval')),/already attempted/);
    assert.equal(indexedCalls.filter(op=>op==='electrum_refund_broadcast').length,1);
    assert(indexedCalls.includes('electrum_outpoint'));
    assert(indexedCalls.every(op=>['tip','electrum_positions','electrum_outpoint','electrum_script_history','electrum_fee','electrum_refund_broadcast'].includes(op)));
    stop.abort();
  },stop.signal);
});

test('refund reader consumes an indexed output with exact historical identity and releases review after callback',async()=>{
  const e=environment();matureRefund(e.f,'first');const {request,expected}=refundRequest(e.f,'first'),snapshot=await e.readers.first.getVerifiedSnapshot();
  const {built,final,...frozen}=e.f.candidates.first;let held;
  const result=await e.readers.first.withReviewedRefund(snapshot,JSON.stringify(e.f.context),JSON.stringify(frozen),e.f.actor('first'),e.f.context.now_utc,JSON.stringify(request),async(review,record)=>{
    held=review;assert.equal(record.signed_tx_hex,expected.raw);assert.equal(record.funding_observation.tip_hash,snapshot.tip.tip_hash);assert.ok(Object.isFrozen(record));assert.ok(Object.isFrozen(record.funding_observation.funding));return record.txid;
  });
  assert.equal(result,expected.txid);assert.throws(()=>held.finish(e.f.now));assert.equal(e.broadcasts.length,0);assert.ok(e.calls.every(({q})=>!['broadcast','funding_preflight'].includes(q.op)));
});
test('refund reader rejects moved tip, cancelled reads, expiry and cross-reader snapshots without entering consume',async()=>{
  for(const mode of ['tip','cancel','age','foreign']){
    const e=environment();matureRefund(e.f,'first');const {request}=refundRequest(e.f,'first'),snapshot=await e.readers.first.getVerifiedSnapshot(),stop=new AbortController();let entered=0;
    e.onRead(q=>{if(q.op==='electrum_outpoint'){if(mode==='tip')e.f.legs.first.headers.pop();if(mode==='cancel')stop.abort();if(mode==='age')e.f.now=String(BigInt(e.f.now)+31n);}});
    const {built,final,...frozen}=e.f.candidates.first;
    await assert.rejects(()=>e.readers.first.withReviewedRefund(mode==='foreign'?{}:snapshot,JSON.stringify(e.f.context),JSON.stringify(frozen),e.f.actor('first'),e.f.context.now_utc,JSON.stringify(request),()=>entered++,stop.signal));assert.equal(entered,0);assert.equal(e.broadcasts.length,0);
  }
});

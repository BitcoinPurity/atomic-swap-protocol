import test,{beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {fundingReviewFixture,appendFundingModel} from '../helpers/funding-review.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
beforeEach(()=>assert.equal(typeof BrowserSwapWatcher.prototype.freezeFunding,'function','actual compiled funding freeze runtime required'));

function environment(side='SELL',initiator='maker',leg='first') {
  const f=fundingReviewFixture(side,initiator);if(leg==='second')appendFundingModel(f);
  const actor=f.actor(leg),context=JSON.stringify(f.context),control=new wasm.BrowserSwapState(context,actor),meta=JSON.parse(control.snapshot());control.free();
  let snapshot={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:context,local_author_pubkey:actor},runtime:{},outbox:[]},revision=0,failed=false;
  let commitHook=()=>{},readHook=()=>{};
  const commits=[],calls=[],now={value:f.now},writer={epoch:'2',read:async()=>({revision:String(revision),snapshot:structuredClone(snapshot)}),commit:async(expected,next)=>{
    assert.equal(expected,String(revision));if(failed)throw Error('storage revoked');snapshot=structuredClone(next);commits.push(structuredClone(snapshot));await commitHook(next);return String(++revision);
  }};
  const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(readerConfig(f.legs[name]),wasm,async(_url,opts)=>{const q=JSON.parse(opts.body);calls.push(q);await readHook(q);return new Response(JSON.stringify(recoveryIndex(wasm,f.legs[name],f.now,[],q)),{headers:{'content-type':'application/json'}});},()=>now.value)]));
  const {built,final,...request}=f.candidates[leg],raw=JSON.stringify(request),pair=[request.funding.initiator_ready,request.funding.participant_ready],own=JSON.stringify(pair.find(e=>e.author_pubkey===actor)),peer=JSON.stringify(pair.find(e=>e.author_pubkey!==actor));
  const locator={root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]};
  return {f,raw,own,peer,commits,calls,now,writer,saved:()=>structuredClone(snapshot),failWrites:()=>{failed=true;},replace:value=>{snapshot=structuredClone(value);},onCommit:hook=>{commitHook=hook;},onRead:hook=>{readHook=hook;},
    watcher:()=>new BrowserSwapWatcher(writer,context,actor,wasm,readers,{interval_ms:1,clock:()=>now.value}),
    freeze:watcher=>watcher.freezeFunding(raw,[locator],leg==='second'?'102':undefined)};
}

test('funding freeze consumes active native evidence and exact durable READY, then atomically preserves candidate and conservative state for all local roles',async()=>{
  for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const leg of ['first','second']){
    const e=environment(side,initiator,leg),watcher=e.watcher(),stop=new AbortController();
    await watcher.run(async()=>{
      await watcher.queueLocalReady(e.own);await watcher.recordPeerReady(e.peer);
      const before=e.commits.length,id=await e.freeze(watcher),saved=e.saved(),frozen=saved.private_material.frozen_funding;
      assert.equal(id,e.f.candidates[leg].final.txid);assert.equal(e.commits.length,before+1);
      assert.equal(saved.state.funding_released,true);assert.equal(saved.runtime.control.state.funding_released,true);
      assert.equal(frozen.request_json,e.raw);assert.equal(frozen.signed_tx_hex,e.f.candidates[leg].final.signed_tx_hex);assert.equal(frozen.txid,id);
      assert.equal(frozen.wtxid,e.f.candidates[leg].final.wtxid);assert.equal(frozen.review.trade_id,saved.trade_id);assert.equal(frozen.review.leg,leg);
      assert.equal(saved.outbox.length,1);assert.equal(saved.outbox[0].kind,'READY');assert.equal(saved.state.secret_exposure_possible,false);
      assert.equal(await e.freeze(watcher),id);assert.equal(e.commits.length,before+1);
      await assert.rejects(()=>watcher.freezeFunding(e.raw+' ',[{root_height:'1',root_vout:'0',outpoint_txid:e.f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]}],leg==='second'?'102':undefined));
      assert.deepEqual(e.saved(),saved);stop.abort();
    },stop.signal);
    await assert.rejects(()=>e.freeze(watcher));
  }
});

test('missing durable peer READY and expired current evidence cannot freeze funding or mutate its history',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{
    await watcher.queueLocalReady(e.own);let before=e.saved();await assert.rejects(()=>e.freeze(watcher));assert.deepEqual(e.saved(),before);
    await watcher.recordPeerReady(e.peer);before=e.saved();e.now.value=String(BigInt(e.now.value)+31n);
    await assert.rejects(()=>e.freeze(watcher));assert.deepEqual(e.saved(),before);stop.abort();
  },stop.signal);
});

test('failed funding freeze commit fences the job and never leaves durable candidate or funding-released history',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{
    await watcher.queueLocalReady(e.own);await watcher.recordPeerReady(e.peer);const before=e.saved();e.failWrites();
    await assert.rejects(()=>e.freeze(watcher),/storage revoked/);assert.equal(watcher.active,false);assert.deepEqual(e.saved(),before);
    assert.equal(e.saved().state.funding_released,false);assert.equal(e.saved().private_material.frozen_funding,undefined);
    await assert.rejects(()=>e.freeze(watcher));stop.abort();
  },stop.signal);
});

test('restart keeps exact frozen funding and watch obligations but cannot reauthorize or enqueue a money action',async()=>{
  const e=environment(),first=e.watcher(),a=new AbortController();
  await first.run(async()=>{await first.queueLocalReady(e.own);await first.recordPeerReady(e.peer);await e.freeze(first);a.abort();},a.signal);
  const saved=e.saved(),reopened=e.watcher(),b=new AbortController();
  await reopened.run(async status=>{
    assert.equal(status.recovery_only,true);assert.equal(status.paused,true);assert.equal(e.saved().state.funding_released,true);
    assert.deepEqual(e.saved().private_material.frozen_funding,saved.private_material.frozen_funding);assert.deepEqual(e.saved().outbox,saved.outbox);
    await assert.rejects(()=>e.freeze(reopened));b.abort();
  },b.signal);
});
test('expiry after the durable funding commit fences the caller while preserving the conservative signed-candidate history',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{
    await watcher.queueLocalReady(e.own);await watcher.recordPeerReady(e.peer);
    e.onCommit(next=>{if(next.state.funding_released)e.now.value=String(BigInt(e.f.now)+31n);});
    await assert.rejects(()=>e.freeze(watcher));assert.equal(watcher.active,false);
    assert.equal(e.saved().state.funding_released,true);assert.equal(e.saved().private_material.frozen_funding.txid,e.f.candidates.first.final.txid);
    assert.equal(e.saved().outbox.length,1);await assert.rejects(()=>e.freeze(watcher));stop.abort();
  },stop.signal);
});
test('cancelling the current input read cannot persist a partially reviewed funding candidate',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{
    await watcher.queueLocalReady(e.own);await watcher.recordPeerReady(e.peer);const before=e.saved();
    e.onRead(q=>{if(q.op==='electrum_coinbase')stop.abort();});await assert.rejects(()=>e.freeze(watcher));assert.deepEqual(e.saved(),before);assert.equal(watcher.active,false);
  },stop.signal);
});
test('corrupted frozen candidate or bindings reject restoration before new chain I/O and never erase the original watch history',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{await watcher.queueLocalReady(e.own);await watcher.recordPeerReady(e.peer);await e.freeze(watcher);stop.abort();},stop.signal);
  const saved=e.saved();
  for(const mutate of [s=>s.private_material.frozen_funding.txid='ff'.repeat(32),s=>s.private_material.frozen_funding.signed_tx_hex='00',s=>s.private_material.frozen_funding.review.txid='ff'.repeat(32),s=>s.private_material.frozen_funding.local_author_pubkey=e.f.actor('second'),s=>s.private_material.frozen_funding.frozen_at_utc=e.f.context.accept.payload.settlement.deadlines.first_funding_utc,s=>s.state.funding_released=false]){
    const bad=structuredClone(saved);mutate(bad);e.replace(bad);e.calls.length=0;await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);assert.deepEqual(e.saved(),bad);
  }
});

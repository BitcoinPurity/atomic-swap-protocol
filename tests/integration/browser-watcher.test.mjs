import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {riskFixture,signRiskEvent} from '../helpers/reveal-risk.mjs';
import {watchBranches} from '../helpers/watch-reader.mjs';
import {branchEnvelope,readerConfig} from '../helpers/isolation-reader.mjs';
import {branch} from '../helpers/isolation.mjs';
import {hash} from '../helpers/browser-chain.mjs';
import {nostrFilter,wrap} from '../helpers/nostr.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

function environment(f=riskFixture(),actor=f.context.order.author_pubkey,verifier=wasm,electrum=true){
  const raw=JSON.stringify(f.context),control=new wasm.BrowserSwapState(raw,actor),meta=JSON.parse(control.snapshot());control.free();
  let snapshot={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:raw,local_author_pubkey:actor},runtime:{},outbox:[]},revision=0,failWrite=false;
  const commits=[],calls=[],selected={},broken={},now={value:f.context.now_utc};let readHook=()=>{};
  const writer={epoch:'2',read:async()=>({revision:String(revision),snapshot:structuredClone(snapshot)}),commit:async(expected,next)=>{
    assert.equal(expected,String(revision));if(failWrite)throw Error('storage revoked');snapshot=structuredClone(next);revision++;commits.push(structuredClone(snapshot));return String(revision);
  }};
  const branches=watchBranches(f);
  for(const name of ['first','second'])selected[name]=branches[name];
  const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(readerConfig(branches[name]),verifier,async(_url,opts)=>{
    const q=JSON.parse(opts.body);calls.push({name,q});await readHook(q,name);if(broken[name])throw Error('chain unavailable');
    const branch=selected[name];
    if(electrum&&q.op!=='tip'){
      const tipHash=hash(branch.headers.at(-1));
      assert.equal(q.expected_tip_hash,tipHash);
      const result=q.op==='electrum_positions'
        ?{tip_hash:tipHash,tip_height:String(branch.tipHeight),positions:q.heights.map(height=>({height,block_hash:hash(branch.headers[Number(height)])}))}
        :q.op==='electrum_script_history'
        ?{format:'regtest-electrum-script-history-v1',tip:{hash:tipHash,height:String(branch.tipHeight),
          chainwork:(2*(branch.tipHeight+1)).toString(16).padStart(64,'0')},script_pubkey:q.script_pubkey,
          from_height:q.from_height,next_height:String(branch.tipHeight+1),transactions:f.legs[name].indexed_transactions
            .filter(({height})=>height<=branch.tipHeight&&branch.headers[height]===f.legs[name].evidence.headers[height]).map(({height,raw})=>({
              txid:hash(raw),height:String(height),block_hash:hash(branch.headers[height]),tx_hex:raw}))}
        :assert.fail('unexpected indexed watch request '+q.op);
      return Response.json({...branchEnvelope(branch)({op:'tip'}),result});
    }
    const response=branchEnvelope(branch)(q);
    if(electrum)response.result.source='electrum';
    return Response.json(response);
  },()=>now.value)]));
  const own=f.request.first_notice.payload.ready_events.find(e=>e.author_pubkey===actor),peer=f.request.first_notice.payload.ready_events.find(e=>e.author_pubkey!==actor);
  const watcher=(options={})=>new BrowserSwapWatcher(writer,raw,actor,verifier,readers,{interval_ms:1,clock:()=>now.value,...options});
  return {f,raw,actor,writer,commits,calls,branches,selected,broken,now,own,peer,watcher,onRead:hook=>{readHook=hook;},failWrites:()=>{failWrite=true;},replace:s=>{snapshot=structuredClone(s);},saved:()=>structuredClone(snapshot)};
}

test('an Electrum-only watcher stops at both legacy tip responses',async()=>{
  const e=environment(undefined,undefined,wasm,false),stop=new AbortController();
  let paused;
  await e.watcher().run(status=>{
    paused=status.paused;
    stop.abort();
  },stop.signal);
  assert.deepEqual(e.calls.map(({name,q})=>[name,q.op]),[['first','tip'],['second','tip']]);
  assert.equal(paused,true);
});

test('indexed regtest watch survives reload and keeps replaced funding and spend history without block downloads',async()=>{
  const f=riskFixture('SELL','maker',{spent:true}),e=environment(f,f.context.order.author_pubkey,wasm,true);
  const first=new AbortController();
  const watcher=e.watcher();
  await watcher.run(async()=>{
    e.selected.first={...e.branches.first,headers:e.branches.first.headers.slice(0,2),tipHeight:1};
    await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(e.own)),/tip changed before READY/);
    assert.equal(e.saved().state.ready_sent,false);
    e.selected.first=e.branches.first;
    assert.equal(await watcher.queueLocalReady(JSON.stringify(e.own)),e.own.event_id+':READY');
    first.abort();
  },first.signal);
  const saved=e.saved().runtime.watch.legs.first;
  assert.equal(saved.last?.source,'electrum');
  assert.equal(e.saved().state.ready_sent,true);
  assert.equal(saved.known_outputs.length,1);
  assert.equal(saved.known_spends.length,1);
  e.selected.first={...e.branches.first,headers:e.branches.first.headers.slice(0,2),tipHeight:1};
  const second=new AbortController();
  await e.watcher().run(async status=>{
    const leg=e.saved().runtime.watch.legs.first;
    assert.equal(status.paused,true);
    assert.equal(leg.reorg_seen,true);
    assert.equal(leg.last.matches.length,0);
    assert.deepEqual(leg.known_outputs,saved.known_outputs);
    assert.deepEqual(leg.known_spends,saved.known_spends);
    second.abort();
  },second.signal);
  assert(e.calls.every(({q})=>['tip','electrum_positions','electrum_script_history'].includes(q.op)));
});

function privateReady(e, inner=e.peer, nonce=91) {
  const own=e.actor===e.f.context.order.author_pubkey?e.f.context.order:e.f.context.take;
  const scalar=inner.author_pubkey===e.f.context.order.author_pubkey?1:2, key=n=>n.toString(16).padStart(64,'0');
  return wasm.seal_event(JSON.stringify(inner),JSON.stringify(own),key(scalar),JSON.stringify({nonce:key(nonce),entropy:key(nonce+1),aux:key(nonce+2)}),e.now.value);
}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`PRIVATE READY remains Native-authentic across clock ticks ${side}/${initiator}/${party}`,async()=>{
  const f=riskFixture(side,initiator),actor=f.context[party==='maker'?'order':'take'].author_pubkey,e=environment(f,actor),key=(party==='maker'?21:22).toString(16).padStart(64,'0'),initial=e.saved();
  initial.private_material.negotiation_keys={encryption_key_hex:key};e.replace(initial);
  const watcher=e.watcher(),stop=new AbortController(),source={relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'clock',cursor:'tick:1'};
  await watcher.run(async()=>{
    await watcher.queueLocalReady(JSON.stringify(e.own));
    const outer=privateReady(e),copy=privateReady(e,e.peer,101);let clock=BigInt(e.now.value);
    Object.defineProperty(e.now,'value',{get:()=>String(clock++)});
    const first=await watcher.recordPrivatePeerReady(outer,key,source),saved=e.saved(),current=await e.writer.read();
    assert.equal(first.changed,true);
    assert.doesNotThrow(()=>wasm.validate_browser_private_history(JSON.stringify(saved),current.revision,e.writer.epoch));
    assert.equal(saved.runtime.private_ready_sources[source.relay_url].observed_at_utc,saved.private_material.private_peer_ready.received_at_utc);
    const reversed=structuredClone(saved);reversed.runtime.private_ready_sources[source.relay_url].observed_at_utc=String(BigInt(saved.private_material.private_peer_ready.received_at_utc)-1n);
    assert.throws(()=>wasm.validate_browser_private_history(JSON.stringify(reversed),current.revision,e.writer.epoch));
    const again=await watcher.recordPrivatePeerReady(copy,key,{...source,cursor:'tick:2'}),latest=await e.writer.read();
    assert.equal(again.changed,false);
    assert.deepEqual(latest.snapshot.private_material.private_peer_ready,saved.private_material.private_peer_ready);
    assert.equal(latest.snapshot.runtime.private_ready_sources[source.relay_url].cursor,'tick:2');
    assert.doesNotThrow(()=>wasm.validate_browser_private_history(JSON.stringify(latest.snapshot),latest.revision,e.writer.epoch));
    assert.equal(latest.snapshot.state.funding_released,false);assert.equal(latest.snapshot.state.secret_exposure_possible,false);
    stop.abort();
  },stop.signal);
});
test('PRIVATE READY commits canonical peer evidence and cursor once for both parties in all role mappings',async()=>{
  for(const side of ['SELL','BUY'])for(const initiator of ['maker','taker']){
    const f=riskFixture(side,initiator);
    for(const actor of [f.context.order.author_pubkey,f.context.take.author_pubkey]){
      const e=environment(f,actor),watcher=e.watcher(),stop=new AbortController(),key=(actor===f.context.order.author_pubkey?21:22).toString(16).padStart(64,'0');
      await watcher.run(async()=>{
        assert.equal(typeof watcher.recordPrivatePeerReady,'function');
        const a=privateReady(e),b=privateReady(e,e.peer,101),source={relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'snap',cursor:'boot:1'};
        const first=await watcher.recordPrivatePeerReady(a,key,source),repeat=await watcher.recordPrivatePeerReady(b,key,{...source,cursor:'boot:2'});
        assert.equal(first.changed,true);assert.equal(repeat.changed,false);assert.equal(first.inner_event_id,e.peer.event_id);
        assert.equal(e.saved().private_material.private_peer_ready.outer_event_json,a);
        assert.deepEqual(JSON.parse(e.saved().runtime.peer_ready_json),e.peer);
        assert.equal(e.saved().runtime.private_ready_sources[source.relay_url].cursor,'boot:2');
        assert.equal(e.saved().state.peer_ready,true);assert.equal(e.saved().state.funding_released,false);assert.equal(e.saved().state.secret_exposure_possible,false);
        stop.abort();
      },stop.signal);
    }
  }
});
test('PRIVATE invalid key or source and current expiry never commit peer readiness or transport progress',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController(),key=(21).toString(16).padStart(64,'0');
  await watcher.run(async()=>{
    assert.equal(typeof watcher.recordPrivatePeerReady,'function');const encrypted=privateReady(e),before=e.saved(),source={relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'boot:1'};
    await assert.rejects(watcher.recordPrivatePeerReady(encrypted,(22).toString(16).padStart(64,'0'),source));
    await assert.rejects(watcher.recordPrivatePeerReady(encrypted,key,{...source,relay_url:'ws://relay.example/ws'}));
    assert.deepEqual(e.saved(),before);
    const original=e.writer.read;e.writer.read=async()=>{const r=await original();e.now.value=e.peer.expires_at;return r;};
    await assert.rejects(watcher.recordPrivatePeerReady(encrypted,key,source));assert.deepEqual(e.saved(),before);stop.abort();
  },stop.signal);
});
test('PRIVATE READY storage failure fences the watcher and never leaves a durable boolean or cursor',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();
  await assert.rejects(watcher.run(async()=>{
    assert.equal(typeof watcher.recordPrivatePeerReady,'function');const encrypted=privateReady(e);e.failWrites();
    await assert.rejects(watcher.recordPrivatePeerReady(encrypted,(21).toString(16).padStart(64,'0'),{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'boot:1'}));
    await assert.rejects(watcher.queueLocalReady(JSON.stringify(e.own)));
  },stop.signal));
  assert.equal(e.saved().state.peer_ready,false);assert.equal(e.saved().private_material.private_peer_ready,undefined);assert.equal(e.saved().runtime.private_ready_sources,undefined);
});
test('PRIVATE relay quota rejection cannot leak volatile peer readiness into a later local READY commit',async()=>{
  const e=environment(),initial=e.saved();
  initial.runtime.private_ready_sources=Object.fromEntries(Array.from({length:8},(_,i)=>[`ws://127.0.0.1:${19000+i}/`,{}]));e.replace(initial);
  const watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{
    await assert.rejects(watcher.recordPrivatePeerReady(privateReady(e),(21).toString(16).padStart(64,'0'),{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'boot:1'}),/quota/);
    await watcher.queueLocalReady(JSON.stringify(e.own));
    assert.equal(e.saved().state.peer_ready,false);assert.equal(e.saved().runtime.peer_ready_json,undefined);stop.abort();
  },stop.signal);
});
test('BUY/SELL and either fixed Initiator bind both local identities to the correct watched legs',async()=>{
  for(const side of ['SELL','BUY'])for(const initiator of ['maker','taker']){
    const fixture=riskFixture(side,initiator);
    for(const actor of [fixture.context.order.author_pubkey,fixture.context.take.author_pubkey]){
      const e=environment(fixture,actor),watcher=e.watcher(),stop=new AbortController();
      await watcher.run(async()=>{await watcher.recordPeerReady(JSON.stringify(e.peer));await watcher.queueLocalReady(JSON.stringify(e.own));stop.abort();},stop.signal);
      assert.equal(e.saved().state.role,e.own.payload.sender_role);assert.equal(e.saved().state.peer_ready,true);
      assert.equal(e.saved().runtime.peer_ready_json,JSON.stringify(e.peer));
      for(const name of ['first','second'])assert.equal(e.saved().runtime.watch.legs[name].known_outputs[0].txid,e.f.legs[name].request.txid);
      assert.equal(e.saved().state.funding_released,false);assert.equal(e.saved().state.secret_exposure_possible,false);
    }
  }
});
test('continuous dual script scans persist before own READY, retain exact outbox and need no peer or funding notice',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();let rounds=0;
  await watcher.run(async status=>{
    rounds++;assert.equal(status.funds_authorized,false);assert.equal(status.secret_exposure_authorized,false);
    const before=e.saved();assert(before.runtime.watch.legs.first.last);assert(before.runtime.watch.legs.second.last);
    assert.equal(before.runtime.watch.round,String(rounds));
    if(rounds===1){const id=await watcher.queueLocalReady(JSON.stringify(e.own));assert.equal(id,e.own.event_id+':READY');assert.equal(await watcher.queueLocalReady(JSON.stringify(e.own)),id);}
    if(rounds===3)stop.abort();
  },stop.signal);
  const saved=e.saved();assert.equal(rounds,3);assert.equal(saved.state.ready_sent,true);assert.equal(saved.state.peer_ready,false);assert.equal(saved.state.watch_installed,true);
  assert.equal(saved.outbox.length,1);assert.equal(saved.outbox[0].payload.inner_event_json,JSON.stringify(e.own));assert.equal(saved.outbox[0].acknowledged,false);
  assert.equal(saved.runtime.watch.legs.first.known_outputs[0].txid,e.f.legs.first.request.txid);
  assert.equal(saved.runtime.watch.legs.second.known_outputs[0].txid,e.f.legs.second.request.txid);
  assert(e.calls.every(c=>['tip','electrum_positions','electrum_script_history'].includes(c.q.op)));assert.equal(watcher.active,false);
  await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(e.own)));
});
test('peer READY may arrive first but forged birthdays/capabilities and current funding cutoff cannot queue own READY',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{
    await watcher.recordPeerReady(JSON.stringify(e.peer));assert.equal(e.saved().state.peer_ready,true);assert.equal(e.saved().state.ready_sent,false);
    for(const mutate of [b=>{b.payload.observation_start[0].block_hash='ff'.repeat(32);},b=>{b.payload.capabilities[0].mempool=true;},b=>{b.payload.capabilities[0].rbf='Always';}]){
      const forged=signRiskEvent(e.own,mutate);const before=e.saved();await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(forged)));assert.deepEqual(e.saved(),before);
    }
    e.now.value=e.f.context.accept.payload.settlement.deadlines.first_funding_utc;
    const extended=signRiskEvent(e.own,b=>{b.expires_at=String(BigInt(e.now.value)+1n);});
    await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(extended)));assert.equal(e.saved().outbox.length,0);stop.abort();
  },stop.signal);
});
test('same-writer recovery isolation during a callback keeps subsequent rounds read-only and preserves READY',async()=>{
  for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){
    const e=environment(riskFixture(side,initiator)),watcher=e.watcher(),stop=new AbortController();let rounds=0,outbox;
    await watcher.run(async status=>{
      rounds++;
      if(rounds===1){
        await watcher.queueLocalReady(JSON.stringify(e.own));
        const saved=e.saved();outbox=structuredClone(saved.outbox);
        saved.state.recovery_only=true;saved.runtime.control.state.recovery_only=true;e.replace(saved);
      }else{
        assert.equal(status.recovery_only,true);assert.equal(status.paused,true);
        assert.equal(status.funds_authorized,false);assert.equal(status.secret_exposure_authorized,false);
        const saved=e.saved();assert.equal(saved.state.recovery_only,true);assert.equal(saved.runtime.control.state.recovery_only,true);
        assert.deepEqual(saved.outbox,outbox);assert.equal(saved.state.ready_sent,true);
        assert.equal(saved.runtime.watch.legs.first.known_outputs.length,1);assert.equal(saved.runtime.watch.legs.second.known_outputs.length,1);
        assert.equal(saved.runtime.watch_pause_causes.filter(c=>c.reason==='RECOVERY_ISOLATION').length,1);
        await assert.rejects(()=>watcher.recordPeerReady(JSON.stringify(e.peer)));
        if(rounds===3)stop.abort();
      }
    },stop.signal);
    assert.equal(rounds,3);assert.equal(e.saved().runtime.watch.round,'3');
  }
});
test('chain failure pauses permanently, retains both histories and continues polling after recovery and UTC expiry',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();let rounds=0;
  await watcher.run(async status=>{
    rounds++;
    if(rounds===1){await watcher.queueLocalReady(JSON.stringify(e.own));e.broken.first=true;}
    if(rounds===2){assert.equal(status.paused,true);const saved=e.saved();assert.equal(saved.runtime.watch.legs.first.error,'CHAIN_READ_FAILED');assert.equal(saved.runtime.watch.legs.first.known_outputs.length,1);assert.equal(saved.runtime.watch.legs.second.error,null);e.broken.first=false;e.now.value=String(BigInt(e.now.value)+1001n);}
    if(rounds===3){assert.equal(e.saved().runtime.watch.legs.first.error,null);assert.equal(status.paused,true);assert.equal(e.saved().state.recovery_only,true);await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(e.own)));stop.abort();}
  },stop.signal);
  assert.equal(rounds,3);assert.equal(e.saved().outbox.length,1);assert.equal(e.saved().state.ready_sent,true);
});
test('rollback and a new spend branch retain old outputs/spenders and a sticky reorg pause',async()=>{
  const e=environment(riskFixture('SELL','maker',{spent:true})),watcher=e.watcher(),stop=new AbortController();let rounds=0;
  await watcher.run(async status=>{
    rounds++;
    if(rounds===1){const leg=e.saved().runtime.watch.legs.first;assert.deepEqual(leg.known_spends[0].first_tip,{tip_hash:leg.last.tip_hash,tip_height:leg.last.tip_height,tip_chainwork:leg.last.tip_chainwork,observed_at_utc:leg.last.observed_at_utc});await watcher.queueLocalReady(JSON.stringify(e.own));e.selected.first={...e.branches.first,headers:e.branches.first.headers.slice(0,2),blocks:e.branches.first.blocks.slice(0,1),tipHeight:1};}
    if(rounds===2){const leg=e.saved().runtime.watch.legs.first;assert.equal(status.paused,true);assert.equal(leg.reorg_seen,true);assert.equal(e.saved().runtime.watch_pause_causes.find(x=>x.reason==='CHAIN_REORG').leg,'first');assert.equal(leg.last.matches.length,0);assert.equal(leg.known_outputs.length,1);assert.equal(leg.known_spends.length,1);e.selected.first=e.branches.first;}
    if(rounds===3){assert.equal(status.paused,true);assert.equal(e.saved().runtime.watch.legs.first.known_spends.length,1);assert.equal(e.saved().runtime.watch.legs.first.last.matches.length,1);stop.abort();}
  },stop.signal);
});
test('legacy spend histories keep their missing first tip across restart instead of inventing a past anchor',async()=>{
 const e=environment(riskFixture('SELL','maker',{spent:true})),stop=new AbortController();await e.watcher().run(async()=>{stop.abort();},stop.signal);
 const saved=e.saved();delete saved.runtime.watch.legs.first.known_spends[0].first_tip;e.replace(saved);
 const next=new AbortController();await e.watcher().run(async()=>{assert.equal(e.saved().runtime.watch.legs.first.known_spends[0].first_tip,undefined);next.abort();},next.signal);
});
test('ABORT and restarting a watcher preserve own READY and watch only without reactivating outbox',async()=>{
  const e=environment(),first=e.watcher(),s1=new AbortController();
  await first.run(async()=>{await first.queueLocalReady(JSON.stringify(e.own));await first.halt('ABORT');s1.abort();},s1.signal);
  const old=e.saved(),second=e.watcher(),s2=new AbortController();let rounds=0;
  await second.run(async status=>{rounds++;assert.equal(status.paused,true);assert.equal(e.saved().state.ready_sent,true);assert.equal(e.saved().state.peer_ready,false);await assert.rejects(()=>second.recordPeerReady(JSON.stringify(e.peer)));if(rounds===2)s2.abort();},s2.signal);
  assert.deepEqual(e.saved().outbox,old.outbox);assert.equal(e.saved().runtime.watch.round,'3');
});
test('authenticated history must belong to the signed actor and scripts; journal mismatch rejects before I/O',async()=>{
  const e=environment(),first=e.watcher(),s=new AbortController();await first.run(async()=>{s.abort();},s.signal);
  const old=e.saved();
  for(const mutate of [x=>{x.runtime.watch.legs.first.script_pubkey='51';},x=>{x.runtime.watch.local_author_pubkey=e.peer.author_pubkey;},x=>{x.private_material.signed_context_json='{}';},x=>{x.state.role='Participant';}]){
    const changed=structuredClone(old);mutate(changed);e.replace(changed);e.calls.length=0;
    await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);
  }
});
test('failed atomic READY commit fences later actions and ends the job without publishing a volatile state',async()=>{
  const e=environment(),watcher=e.watcher(),s=new AbortController();
  await assert.rejects(()=>watcher.run(async()=>{e.failWrites();await watcher.queueLocalReady(JSON.stringify(e.own));},s.signal),/storage revoked/);
  assert.equal(e.saved().state.ready_sent,false);assert.equal(e.saved().outbox.length,0);assert.equal(watcher.active,false);
  await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(e.own)));
});
test('own READY retries keep the same event and cannot renew nonce or grow an oversized payload',async()=>{
  const e=environment(),watcher=e.watcher(),s=new AbortController();
  await watcher.run(async()=>{
    await watcher.queueLocalReady(JSON.stringify(e.own));const before=e.saved();
    const renewed=signRiskEvent(e.own,b=>{b.nonce='ff'.repeat(32);});
    await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(renewed)));
    await assert.rejects(()=>watcher.queueLocalReady(' '.repeat(32769)+JSON.stringify(e.own)));
    assert.deepEqual(e.saved(),before);s.abort();
  },s.signal);
});
test('writer revocation fences the live job even when its first error was caught by the callback',async()=>{
  const e=environment(),original=e.writer.read;let revoked=false;
  e.writer.read=async()=>{if(revoked)throw Error('writer revoked');return original();};
  const watcher=e.watcher(),s=new AbortController();
  await assert.rejects(()=>watcher.run(async()=>{
    revoked=true;await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(e.own)),/writer revoked/);
    assert.equal(watcher.active,false);await assert.rejects(()=>watcher.recordPeerReady(JSON.stringify(e.peer)));
  },s.signal),/watch job cancelled or fenced/);
  assert.equal(e.saved().state.ready_sent,false);assert.equal(e.saved().outbox.length,0);
});
test('UTC crossing the first-funding cutoff during an asynchronous journal read cannot queue READY',async()=>{
  const e=environment(),original=e.writer.read;let jump=false;
  e.writer.read=async()=>{const current=await original();if(jump)e.now.value=e.f.context.accept.payload.settlement.deadlines.first_funding_utc;return current;};
  const watcher=e.watcher(),s=new AbortController();
  await watcher.run(async()=>{jump=true;await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(e.own)));assert.equal(e.saved().state.ready_sent,false);assert.equal(e.saved().outbox.length,0);s.abort();},s.signal);
});
test('an already aborted job performs no requests or writes and is not reusable',async()=>{
  const e=environment(),watcher=e.watcher(),s=new AbortController();s.abort();await watcher.run(()=>{},s.signal);
  assert.equal(e.calls.length,0);assert.equal(e.commits.length,0);assert.equal(watcher.active,false);
  await assert.rejects(()=>watcher.run(()=>{},new AbortController().signal));
});
test('cancelling a round during an indexed history read preserves its last durable observation without a partial callback',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();let rounds=0,before,cancelledReads=0;
  await watcher.run(async()=>{
    rounds++;if(rounds!==1){stop.abort();assert.equal(rounds,1);}await watcher.queueLocalReady(JSON.stringify(e.own));before=e.saved();e.selected.first=branch(e.branches.first.profile.chain,e.branches.first.profile.chain==='bitcoin'?21:22,4);e.onRead(q=>{if(q.op==='electrum_script_history'){cancelledReads++;stop.abort();}});
  },stop.signal);
  assert.equal(rounds,1);assert.equal(cancelledReads,1);assert.equal(watcher.active,false);assert.deepEqual(e.saved(),before);
});

for(const leg of ['first','second'])test(`cancelling during indexed transaction inspection preserves durable READY on ${leg}`,async()=>{
  const f=riskFixture(),stop=new AbortController(),targetScript='0020'+f.legs[leg].notice.payload.script_hash;
  let armed=false,inspections=0,rounds=0,before;
  const verifier={...wasm,inspect_electrum_script_history(script,...args){
    const result=wasm.inspect_electrum_script_history(script,...args);
    if(armed&&script===targetScript){inspections++;stop.abort();}
    return result;
  }};
  const e=environment(f,f.context.order.author_pubkey,verifier),watcher=e.watcher();
  await watcher.run(async()=>{
    rounds++;if(rounds!==1){stop.abort();assert.equal(rounds,1);}
    await watcher.queueLocalReady(JSON.stringify(e.own));before=e.saved();armed=true;
  },stop.signal);
  assert.equal(rounds,1);assert.equal(inspections,1);assert.equal(watcher.active,false);
  assert(!e.calls.some(c=>c.q.op==='block'||c.q.op==='header'));
  assert.deepEqual(e.saved(),before);
});

test('cancelling during observation journal read or commit ends without a partial callback and retains durable READY',async()=>{
  for(const stage of ['read','commit']){
    const e=environment(),stop=new AbortController(),original=e.writer[stage];let armed=false,rounds=0,before;
    e.writer[stage]=async(...args)=>{const result=await original(...args);if(armed)stop.abort();return result;};
    const watcher=e.watcher();await watcher.run(async()=>{rounds++;await watcher.queueLocalReady(JSON.stringify(e.own));before=e.saved();armed=true;},stop.signal);
    assert.equal(rounds,1);assert.equal(watcher.active,false);assert.deepEqual(e.saved().outbox,before.outbox);assert.deepEqual(e.saved().private_material,before.private_material);
    assert.equal(e.saved().runtime.watch.round,stage==='read'?before.runtime.watch.round:String(BigInt(before.runtime.watch.round)+1n));
  }
});

test('storage failure concurrent with cancellation is still reported rather than classified as normal stop',async()=>{
  const e=environment(),stop=new AbortController(),original=e.writer.read;let armed=false;
  e.writer.read=async()=>{if(armed){stop.abort();throw Error('storage revoked during stop');}return original();};
  const watcher=e.watcher();await assert.rejects(()=>watcher.run(async()=>{await watcher.queueLocalReady(JSON.stringify(e.own));armed=true;},stop.signal),/storage revoked during stop/);
  assert.equal(e.saved().outbox.length,1);assert.equal(watcher.active,false);
});
test('callback failure drains an already entered READY operation before freeing native control and releasing its writer',async()=>{
  const e=environment(),original=e.writer.read;let held=false,release,pending;
  e.writer.read=async()=>{const current=await original();if(held)await new Promise(resolve=>{release=resolve;});return current;};
  const watcher=e.watcher(),stop=new AbortController();
  await assert.rejects(()=>watcher.run(async()=>{
    held=true;pending=watcher.queueLocalReady(JSON.stringify(e.own));pending.catch(()=>{});
    await assert.rejects(()=>watcher.recordPeerReady(JSON.stringify(e.peer)),/watch callback writer required/);
    assert.equal(typeof release,'function');held=false;release();throw Error('callback stopped');
  },stop.signal),/callback stopped/);
  assert.equal(await pending,e.own.event_id+':READY');assert.equal(e.saved().state.ready_sent,true);assert.equal(e.saved().outbox.length,1);assert.equal(watcher.active,false);
});
test('peer READY freezes its exact signed bytes, retries idempotently and cannot renew its nonce or encoding',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController(),raw=JSON.stringify(e.peer);
  await watcher.run(async()=>{
    await watcher.recordPeerReady(raw);const before=e.saved(),count=e.commits.length;
    assert.equal(before.runtime.peer_ready_json,raw);await watcher.recordPeerReady(raw);
    assert.deepEqual(e.saved(),before);assert.equal(e.commits.length,count);
    const renewed=signRiskEvent(e.peer,b=>{b.nonce='fe'.repeat(32);},2);
    for(const value of [JSON.stringify(renewed),JSON.stringify(e.peer,null,2),' '.repeat(32769)+raw])await assert.rejects(()=>watcher.recordPeerReady(value));
    assert.deepEqual(e.saved(),before);stop.abort();
  },stop.signal);
});
test('peer READY commit failure fences the job without leaving a durable boolean-only acceptance',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{
    e.failWrites();await assert.rejects(()=>watcher.recordPeerReady(JSON.stringify(e.peer)),/storage revoked/);
    assert.equal(watcher.active,false);assert.equal(e.saved().state.peer_ready,false);assert.equal(e.saved().runtime.peer_ready_json,undefined);
    await assert.rejects(()=>watcher.queueLocalReady(JSON.stringify(e.own)));stop.abort();
  },stop.signal);
});
test('peer READY expiration crossing an asynchronous journal read cannot persist the signed acceptance',async()=>{
  const e=environment(),original=e.writer.read;let jump=false;
  e.writer.read=async()=>{const current=await original();if(jump)e.now.value=e.peer.expires_at;return current;};
  const watcher=e.watcher(),stop=new AbortController();
  await watcher.run(async()=>{
    jump=true;await assert.rejects(()=>watcher.recordPeerReady(JSON.stringify(e.peer)));
    assert.equal(e.saved().state.peer_ready,false);assert.equal(e.saved().runtime.peer_ready_json,undefined);stop.abort();
  },stop.signal);
});
test('historical peer READY survives expiry and reload but corrupt or substituted signed bytes reject before chain I/O',async()=>{
  const e=environment(),first=e.watcher(),stop=new AbortController();
  await first.run(async()=>{await first.recordPeerReady(JSON.stringify(e.peer));await first.queueLocalReady(JSON.stringify(e.own));stop.abort();},stop.signal);
  const saved=e.saved();assert.equal(saved.runtime.peer_ready_json,JSON.stringify(e.peer));
  e.now.value=String(BigInt(e.peer.expires_at)+1n);
  const second=e.watcher(),s=new AbortController();await second.run(async()=>{assert.equal(e.saved().state.recovery_only,true);assert.equal(e.saved().state.peer_ready,true);assert.equal(e.saved().runtime.peer_ready_json,saved.runtime.peer_ready_json);await assert.rejects(()=>second.recordPeerReady(JSON.stringify(e.peer)));s.abort();},s.signal);
  for(const raw of ['{}',JSON.stringify(e.own),JSON.stringify({...e.peer,signature:'00'.repeat(64)})]) {
    const changed=structuredClone(saved);changed.runtime.peer_ready_json=raw;e.replace(changed);e.calls.length=0;
    await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);
  }
  const changed=structuredClone(saved);changed.state.peer_ready=false;changed.runtime.control.state.peer_ready=false;e.replace(changed);e.calls.length=0;
  await assert.rejects(()=>e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);
});


async function mailboxPoll(e,mode='normal',options={}) {
  const original=globalThis.WebSocket,frames=[],outer=privateReady(e),second=privateReady(e,e.peer,111);
  class Socket {
    extensions='permessage-deflate; client_no_context_takeover';
    constructor(){queueMicrotask(()=>this.onopen?.());}
    send(raw){const m=JSON.parse(raw);frames.push(m);if(m[0]!=='REQ')return;queueMicrotask(()=>{
      const send=v=>this.onmessage?.({data:JSON.stringify(v)}),id=m[1];
      if(mode==='wrong-author')send(['EVENT',id,wrap(JSON.parse(privateReady(e,e.own)))]);
      else if(mode!=='empty')send(['EVENT',id,wrap(JSON.parse(outer))]);
      if(mode==='incomplete'){setTimeout(()=>this.onclose?.(),20);return;}
      send(['EOSE',id]);
      if(mode==='normal')send(['EVENT',id,wrap(JSON.parse(second))]);
      if(mode==='closed-live')setTimeout(()=>this.onclose?.(),20);
    });}
    close(){}
  }
  globalThis.WebSocket=Socket;
  const watcher=e.watcher(),stop=new AbortController();let result,error;
  try {
    await watcher.run(async()=>{
      assert.equal(typeof watcher.pollPrivateReady,'function');
      try{result=await watcher.pollPrivateReady((options.wrong_key?22:21).toString(16).padStart(64,'0'),'ws://127.0.0.1:18877/ws',options);}catch(e){error=e;}
      stop.abort();
    },stop.signal);
    return {result,error,frames,outer,second};
  }finally{globalThis.WebSocket=original;}
}
test('private poll subscribes fresh before snapshot, drains live and preserves immutable ciphertext across dedup',async()=>{
  const e=environment(),r=await mailboxPoll(e);assert.equal(r.error,undefined);
  assert.equal(r.result.snapshot_complete,true);assert.equal(r.result.received,2);assert.equal(r.result.changed,1);
  const req=r.frames.find(m=>m[0]==='REQ');
  assert.deepEqual(req[2],nostrFilter({message_types:['PRIVATE'],mailboxes:[e.f.context.order.payload.contact.recipient_mailbox],authors:[e.peer.author_pubkey]}));
  const saved=e.saved();assert.equal(saved.state.peer_ready,true);assert.equal(saved.private_material.private_peer_ready.outer_event_json,r.outer);
  assert.match(saved.runtime.private_ready_sources['ws://127.0.0.1:18877/ws'].cursor,/^[0-9]+:2$/);assert.equal(saved.outbox.length,0);assert.equal(saved.state.funding_released,false);
});
test('private poll drops self READY and rejects a wrong key without durable READY',async()=>{
  for(const mode of ['wrong-author','normal']){
    const e=environment(),r=await mailboxPoll(e,mode,mode==='normal'?{wrong_key:true}:{});
    assert.equal(e.saved().state.peer_ready,false);assert.equal(e.saved().runtime.private_ready_sources,undefined);
    if(mode==='normal'){assert(r.error);assert.equal(r.frames.length,0);}else assert.equal(r.result.received,0);
  }
});
test('a relay closing before or after EOSE never claims complete delivery and keeps only committed READY',async()=>{
  const e=environment(),r=await mailboxPoll(e,'incomplete');assert(r.error);
  assert.equal(e.saved().state.peer_ready,false);assert.equal(e.saved().runtime.private_ready_sources,undefined);
  const f=environment(),s=await mailboxPoll(f,'closed-live');assert(s.error);
  assert.equal(f.saved().state.peer_ready,true);assert.match(f.saved().runtime.private_ready_sources['ws://127.0.0.1:18877/ws'].cursor,/^[0-9]+:1$/);
});
test('bounded empty mailbox completes snapshot without fabricating peer readiness or cursor',async()=>{
  const e=environment(),r=await mailboxPoll(e,'empty');assert.equal(r.error,undefined);assert.equal(r.result.received,0);
  assert.equal(e.saved().state.peer_ready,false);assert.equal(e.saved().runtime.private_ready_sources,undefined);
});

test('private receiver preparation consumes the same monotonic budget and cannot connect after expiry',async()=>{
  const {BrowserPrivateReceiver}=await import('../../web/dist/private-relay.js');
  const original=globalThis.WebSocket;let opened=0;
  class Socket { constructor(){opened++;queueMicrotask(()=>this.onopen?.());} send(){} close(){} extensions='permessage-deflate; client_no_context_takeover'; }
  globalThis.WebSocket=Socket;
  const f=riskFixture(),verifier={...wasm,browser_swap_mailbox(...args){const until=performance.now()+20;while(performance.now()<until){}return wasm.browser_swap_mailbox(...args);}};
  try {
    const receiver=new BrowserPrivateReceiver(verifier,()=>f.context.now_utc);
    await assert.rejects(receiver.receiveReady(JSON.stringify(f.context),f.context.order.author_pubkey,(21).toString(16).padStart(64,'0'),'ws://127.0.0.1:18877/ws',async()=>({changed:false}),{timeout_ms:1,check(){}}));
    assert.equal(opened,0);
  }finally{globalThis.WebSocket=original;}
});

 test('read failures, reorgs and explicit ABORT have distinct durable first-seen causes',async()=>{
  const e=environment(),watcher=e.watcher(),stop=new AbortController();let rounds=0;
  await watcher.run(async()=>{
    if(++rounds===1)e.broken.first=true;
    if(rounds===2){assert.deepEqual(e.saved().runtime.watch_pause_causes.map(x=>[x.reason,x.leg]),[['CHAIN_READ_FAILED','first']]);e.broken.first=false;}
    if(rounds===3){assert.equal(e.saved().runtime.watch.legs.first.error,null);assert.equal(e.saved().runtime.watch_pause_causes.length,1);await watcher.halt('ABORT');await watcher.halt('ABORT');stop.abort();}
  },stop.signal);
  const before=e.saved(),causes=before.runtime.watch_pause_causes;
  assert.deepEqual(causes.map(x=>x.reason),['CHAIN_READ_FAILED','LOCAL_ABORT']);
  assert.equal(causes[0].round,'1');assert.equal(causes[0].observed_at_utc,e.now.value);
  assert.equal(causes[0].tip_hash,before.runtime.watch.legs.first.last.tip_hash);
  const resumed=e.watcher(),end=new AbortController();await resumed.run(()=>end.abort(),end.signal);
  assert.deepEqual(e.saved().runtime.watch_pause_causes.slice(0,2),causes);
  assert(e.saved().runtime.watch_pause_causes.some(x=>x.reason==='RECOVERY_ISOLATION'));
 });
 test('legacy paused watch is never reclassified as only a recoverable read failure',async()=>{
  const e=environment(),first=e.watcher(),stop=new AbortController();await first.run(()=>stop.abort(),stop.signal);
  const old=e.saved();old.runtime.watch.paused=true;delete old.runtime.watch_pause_causes;e.replace(old);e.broken.first=true;
  const next=e.watcher(),end=new AbortController();await next.run(()=>end.abort(),end.signal);
  assert.equal(e.saved().runtime.watch_pause_causes[0].reason,'LEGACY_UNKNOWN');
  assert(e.saved().runtime.watch_pause_causes.some(x=>x.reason==='CHAIN_READ_FAILED'));
  assert.equal(e.saved().runtime.watch.paused,true);
 });

function peerAbort(e){return signRiskEvent(e.peer,x=>{x.message_type='ABORT';x.payload={trade_id:e.f.context.accept.payload.trade_id,agreement_id:e.f.context.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'cancelled',known_transactions:[]};},e.peer.author_pubkey===e.f.context.order.author_pubkey?1:2);}
test('PRIVATE peer ABORT is durable and idempotent across all roles and cold expiry',async()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['order','take']){
  const f=riskFixture(side,initiator),e=environment(f,f.context[party].author_pubkey),w=e.watcher(),stop=new AbortController(),abort=peerAbort(e),source={relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'},k=(party==='order'?21:22).toString(16).padStart(64,'0');
  await w.run(async()=>{
   assert.equal(typeof w.recordPrivatePeerAbort,'function');await w.queueLocalReady(JSON.stringify(e.own));
   const originalOuter=privateReady(e,abort),first=await w.recordPrivatePeerAbort(originalOuter,k,source),saved=await e.writer.read();e.now.value=String(BigInt(e.now.value)+1n);await w.recordPrivatePeerAbort(originalOuter,k,source);assert.deepEqual(await e.writer.read(),saved);const again=await w.recordPrivatePeerAbort(privateReady(e,abort,101),k,{...source,cursor:'42:2'});
   assert.equal(first.changed,true);assert.equal(again.changed,false);assert.equal(e.saved().state.recovery_only,true);
   assert.equal(e.saved().runtime.watch_pause_causes.at(-1).reason,'PEER_ABORT');assert.equal(e.saved().runtime.private_abort_sources[source.relay_url].cursor,'42:2');
   const changed=signRiskEvent(abort,a=>a.nonce='a1'.repeat(32),party==='order'?2:1),before=e.saved();
   await assert.rejects(w.recordPrivatePeerAbort(privateReady(e,changed,111),k,source));assert.deepEqual(e.saved(),before);stop.abort();
  },stop.signal);
  const before=e.saved(),next=e.watcher(),end=new AbortController();e.now.value=String(BigInt(abort.expires_at)+1n);await next.run(()=>end.abort(),end.signal);
  assert.deepEqual(e.saved().private_material.private_peer_abort,before.private_material.private_peer_abort);assert.deepEqual(e.saved().outbox,before.outbox);assert.equal(e.saved().runtime.watch.paused,true);
 }
});
test('PRIVATE ABORT quota, invalid identity and storage failure cannot persist volatile control or cursor',async()=>{
 for(const mode of ['quota','key','storage']){
  const e=environment(),w=e.watcher(),end=new AbortController();if(mode==='quota'){const old=e.saved();old.runtime.private_abort_sources=Object.fromEntries(Array.from({length:8},(_,i)=>[`ws://127.0.0.1:${19000+i}/`,{}]));e.replace(old);}
  const job=w.run(async()=>{
   assert.equal(typeof w.recordPrivatePeerAbort,'function');const before=e.saved();if(mode==='storage')e.failWrites();
   await assert.rejects(w.recordPrivatePeerAbort(privateReady(e,peerAbort(e)),(mode==='key'?22:21).toString(16).padStart(64,'0'),{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'}));
   assert.deepEqual(e.saved(),before);if(mode==='storage')await assert.rejects(w.queueLocalReady(JSON.stringify(e.own)));end.abort();
  },end.signal);
  await job;
 }
});

test('paused control can receive peer ABORT but historical evidence corruption fails before chain IO',async()=>{
 const e=environment(),w=e.watcher(),stop=new AbortController();
 await w.run(async()=>{await w.halt('ABORT');await w.recordPrivatePeerAbort(privateReady(e,peerAbort(e)),(21).toString(16).padStart(64,'0'),{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'});stop.abort();},stop.signal);
 const before=e.saved();assert.deepEqual(before.runtime.watch_pause_causes.map(x=>x.reason),['LOCAL_ABORT','PEER_ABORT']);
 for(const change of [x=>x.received_at_utc='0',x=>x.outer_event_id='ab'.repeat(32),x=>x.inner_event_json=JSON.stringify(e.peer)]){
  const changed=structuredClone(before);change(changed.private_material.private_peer_abort);e.replace(changed);e.calls.length=0;
  await assert.rejects(e.watcher().run(()=>{},new AbortController().signal));assert.equal(e.calls.length,0);
 }
});

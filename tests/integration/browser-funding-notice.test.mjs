import {electrumEvidence} from '../helpers/browser-chain.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {fundingNotice} from '../helpers/funding-notice.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),key=n=>n.toString(16).padStart(64,'0');
const source={relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'};
const encrypted=(e,n,nonce=91)=>{const own=e.f.context[e.f.actor(e.leg)===e.f.context.order.author_pubkey?'order':'take'];return wasm.seal_event(JSON.stringify(n),JSON.stringify(own),key(n.author_pubkey===e.f.context.order.author_pubkey?1:2),JSON.stringify({nonce:key(nonce),entropy:key(nonce+1),aux:key(nonce+2)}),e.f.now);};
test('watcher freezes exact local notice only against owned funding and rejects duplicate replacement in all role mappings',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=environment(side,party,leg),w=e.watcher(),stop=new AbortController(),n=fundingNotice(e.f,leg);
  await w.run(async()=>{assert.equal(typeof w.queueLocalFundingNotice,'function');await e.stage(w);const before=e.saved(),id=await w.queueLocalFundingNotice(JSON.stringify(n)),saved=await e.writer.read();
   assert.equal(id,n.event_id+':FUNDING_NOTICE');assert.equal(e.saved().outbox.at(-1).payload.inner_event_json,JSON.stringify(n));assert.deepEqual(e.saved().state,before.state);
   assert.equal(await w.queueLocalFundingNotice(JSON.stringify(n)),id);assert.deepEqual(await e.writer.read(),saved);
   const changed=signRiskEvent(n,b=>b.payload.txid='ab'.repeat(32),n.author_pubkey===e.f.context.order.author_pubkey?1:2);await assert.rejects(w.queueLocalFundingNotice(JSON.stringify(changed)));assert.deepEqual(await e.writer.read(),saved);stop.abort();
  },stop.signal);
 }
});
test('peer notice is authenticated, preserves first evidence across relays, changes no money flags and remains historical after pause/expiry',async()=>{
 for(const leg of ['first','second']){
  const e=environment('SELL','maker',leg),w=e.watcher(),stop=new AbortController(),peer=leg==='first'?fundingNotice(e.f,'second'):e.f.candidates.second.first_notice,ownKey=key(e.f.actor(leg)===e.f.context.order.author_pubkey?21:22);
  await w.run(async()=>{assert.equal(typeof w.recordPrivatePeerFundingNotice,'function');await e.stage(w);const before=e.saved(),outer=encrypted(e,peer),a=await w.recordPrivatePeerFundingNotice(outer,ownKey,source),saved=await e.writer.read();
   assert.equal(a.changed,true);assert.deepEqual(e.saved().state,before.state);assert.deepEqual(e.saved().outbox,before.outbox);assert.equal(e.saved().private_material.private_peer_funding_notice.outer_event_json,outer);
   await w.recordPrivatePeerFundingNotice(outer,ownKey,source);assert.deepEqual(await e.writer.read(),saved);
   const b=await w.recordPrivatePeerFundingNotice(encrypted(e,peer,101),ownKey,{...source,relay_url:'ws://127.0.0.1:18878/ws'});assert.equal(b.changed,false);assert.deepEqual(e.saved().private_material.private_peer_funding_notice,saved.snapshot.private_material.private_peer_funding_notice);
   const changed=signRiskEvent(peer,p=>p.payload.txid='cd'.repeat(32),peer.author_pubkey===e.f.context.order.author_pubkey?1:2);await assert.rejects(w.recordPrivatePeerFundingNotice(encrypted(e,changed,111),ownKey,source));stop.abort();
  },stop.signal);
  const old=e.saved(),end=new AbortController();e.f.now=String(BigInt(peer.expires_at)+1n);await e.watcher().run(()=>end.abort(),end.signal);assert.deepEqual(e.saved().private_material.private_peer_funding_notice,old.private_material.private_peer_funding_notice);
 }
});
test('notice queue rejects absent funding and receiving storage failure cannot leave evidence or enable later mutations',async()=>{
 const e=environment(),w=e.watcher(),stop=new AbortController();await w.run(async()=>{assert.equal(typeof w.queueLocalFundingNotice,'function');const n=fundingNotice(e.f,'first'),before=e.saved();await assert.rejects(w.queueLocalFundingNotice(JSON.stringify(n)));assert.deepEqual(e.saved(),before);await e.stage(w);
  e.fail(()=>true);const peer=fundingNotice(e.f,'second'),saved=e.saved();await assert.rejects(w.recordPrivatePeerFundingNotice(encrypted(e,peer),key(21),source));assert.deepEqual(e.saved(),saved);await assert.rejects(w.queueLocalFundingNotice(JSON.stringify(n)));stop.abort();
 },stop.signal);
});
test('saved peer first notice fences a different subsequently supplied funding request before chain work',async()=>{
 const e=environment('SELL','maker','second'),w=e.watcher(),stop=new AbortController(),pair=e.f.candidates.second.funding,peer=e.f.candidates.second.first_notice;
 await w.run(async()=>{await w.queueLocalReady(JSON.stringify(pair.participant_ready));await w.recordPeerReady(JSON.stringify(pair.initiator_ready));await w.recordPrivatePeerFundingNotice(encrypted(e,peer),key(22),source);const before=e.saved(),calls=e.calls.length,{built,final,...request}=structuredClone(e.f.candidates.second);
  request.first_notice=signRiskEvent(peer,n=>n.nonce='ab'.repeat(32),1);await assert.rejects(w.freezeFunding(JSON.stringify(request),[{root_height:'1',root_vout:'0',outpoint_txid:e.f.legs.second.rootTxid,outpoint_vout:'0',steps:[]}],'102'));assert.deepEqual(e.saved(),before);assert.equal(e.calls.length,calls);stop.abort();
 },stop.signal);
});

test('relay acceptance fixtures explicitly bind current UTC instead of inheriting the static header epoch',async()=>{
 const {fundingReviewFixture,appendFundingModel}=await import('../helpers/funding-review.mjs');const now=Math.floor(Date.now()/1000)-2,f=fundingReviewFixture('SELL','maker',1,now);
 assert.equal(f.now,String(now));assert.equal(Buffer.from(f.legs.first.headers.at(-1),'hex').readUInt32LE(68),now-3600);assert.equal(JSON.parse(wasm.validate_browser_funding_notice(JSON.stringify(f.context),f.actor('first'),JSON.stringify(fundingNotice(f,'first')),String(now))).sender_pubkey,f.actor('first'));appendFundingModel(f);assert.equal(JSON.parse(wasm.verify_browser_chain(JSON.stringify(f.legs.first.profile),JSON.stringify(electrumEvidence(f.legs.first.headers,f.now,[])),f.now,'30')).height,'102');
});

test('peer notice requires own durable READY, enforces source quota and rejects wrong decryption key without commits',async()=>{
 const e=environment(),w=e.watcher(),stop=new AbortController(),peer=fundingNotice(e.f,'second'),outer=encrypted(e,peer);
 await w.run(async()=>{
  const initial=await e.writer.read();await assert.rejects(w.recordPrivatePeerFundingNotice(outer,key(21),source));assert.deepEqual(await e.writer.read(),initial);
  await e.stage(w);const before=await e.writer.read();await assert.rejects(w.recordPrivatePeerFundingNotice(outer,key(22),source));assert.deepEqual(await e.writer.read(),before);
  for(let i=0;i<8;i++)await w.recordPrivatePeerFundingNotice(outer,key(21),{...source,relay_url:`ws://127.0.0.1:${19000+i}/ws`});
  const full=await e.writer.read();await assert.rejects(w.recordPrivatePeerFundingNotice(outer,key(21),{...source,relay_url:'ws://127.0.0.1:19008/ws'}));assert.deepEqual(await e.writer.read(),full);stop.abort();
 },stop.signal);
});
test('corrupted saved peer notice is rejected before any fresh chain request',async()=>{
 const e=environment(),w=e.watcher(),stop=new AbortController(),peer=fundingNotice(e.f,'second');
 await w.run(async()=>{await e.stage(w);await w.recordPrivatePeerFundingNotice(encrypted(e,peer),key(21),source);stop.abort();},stop.signal);
 const saved=e.saved();saved.private_material.private_peer_funding_notice.txid='ab'.repeat(32);e.replace(saved);e.calls.length=0;await assert.rejects(e.watcher().run(()=>{},new AbortController().signal));assert.deepEqual(e.calls,[]);assert.deepEqual(e.saved(),saved);
});

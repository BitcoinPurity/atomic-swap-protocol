import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';
import {inputTransferFixture} from '../helpers/signet-input-transfer.mjs';

async function scope(action){
 const f=inputTransferFixture(BrowserSignetReader);
 try{f.a=await f.readers.purity.getVerifiedSnapshot();f.b=await f.readers.bitcoin.getVerifiedSnapshot();
  f.run=(consume,signal)=>f.readers.purity.withInputIsolation(f.a,f.readers.bitcoin,f.b,f.locator,f.policy,consume,signal);
  await action(f);
 }finally{f.readers.bitcoin.close();f.readers.purity.close();}
}
test('input transfer scopes Native ownership and freezes its exact metadata',()=>scope(async f=>{
 let late;
 await f.run((transfer,summary)=>{late=transfer;assert(Object.isFrozen(summary)&&Object.isFrozen(summary.proof)&&Object.isFrozen(summary.policy)&&Object.isFrozen(summary.tips.intended));assert.equal(summary.expires_at_utc,'1030');});
 assert.equal(f.owners[0].freed,1);assert.throws(()=>late(new f.Review()));
 const receiver=new f.Review();
 await f.run((transfer)=>{assert.equal(transfer(receiver),undefined);assert.throws(()=>transfer(receiver));});
 assert.equal(receiver.inputs.length,1);assert.equal(f.owners[1].freed,0);assert.equal(f.owners[1].moved,true);receiver.free();
}));
test('input transfer rejects a foreign or closed receiver before ownership moves',()=>scope(async f=>{
 for(const receiver of [{add_input(){}},new (class extends Object{})(),Object.assign(new f.Review(),{live:false})]){
  await assert.rejects(f.run(transfer=>transfer(receiver)));assert.equal(f.owners.at(-1).freed,1);assert.equal(f.owners.at(-1).moved,false);
 }
}));
test('input transfer consumes a genuine owner even when Native add rejects',()=>scope(async f=>{
 f.setMode('native-error');const receiver=new f.Review();await assert.rejects(f.run(t=>t(receiver)),/Native rejection/);assert(f.owners[0].moved);assert.equal(f.owners[0].freed,0);receiver.free();
}));
test('input transfer rejects metadata substitutions without leaking owners',()=>scope(async f=>{
 for(const mode of ['wrong-result','policy','expiry','authority','metadata','tip']){f.setMode(mode);await assert.rejects(f.run(()=>assert.fail('invalid callback')));assert.equal(f.owners.at(-1).freed,1);}
}));
test('input transfer guards cancellation backwards time and fixed expiry before handoff',()=>scope(async f=>{
 for(const change of [()=>f.setNow('999'),()=>f.setNow('1030')]){f.setNow('1000');await assert.rejects(f.run(t=>{change();t(new f.Review());}));assert.equal(f.owners.at(-1).freed,1);}
 f.setNow('1000');const stop=new AbortController();let late,enter;const entered=new Promise(r=>enter=r);
 const pending=f.run(t=>{late=t;enter();return new Promise(()=>{});},stop.signal);await entered;stop.abort();await assert.rejects(pending);assert.equal(f.owners.at(-1).freed,1);assert.throws(()=>late(new f.Review()));
}));
test('input transfer has no legacy JSON fallback when Native receiver capability is absent',()=>scope(async f=>{
 f.verifier.BrowserSignetFundingIsolationReview=undefined;
 // The constructor captured the original capability; late provider mutation cannot replace it.
 const receiver=new f.Review();await f.run(t=>t(receiver));receiver.free();
 for(const capabilities of [{receiver:false},{factory:false}]){
  const g=inputTransferFixture(BrowserSignetReader,capabilities);
  try{const a=await g.readers.purity.getVerifiedSnapshot(),b=await g.readers.bitcoin.getVerifiedSnapshot();
   await assert.rejects(g.readers.purity.withInputIsolation(a,g.readers.bitcoin,b,g.locator,g.policy,()=>{}),/Native/);
   assert.equal(g.verified.length,0);
  }finally{g.readers.bitcoin.close();g.readers.purity.close();}
 }
}));

test('input transfer rejects a tip change after handoff and keeps moved ownership with the receiver',()=>scope(async f=>{
 const receiver=new f.Review();await assert.rejects(f.run(t=>{t(receiver);f.setMode('changed-tip');}));
 assert.equal(f.owners[0].freed,0);assert.equal(f.owners[0].moved,true);receiver.free();
}));
test('input transfer cleans up callback errors and Reader close without allowing a late handoff',()=>scope(async f=>{
 await assert.rejects(f.run(()=>{throw Error('callback failed');}),/callback failed/);assert.equal(f.owners[0].freed,1);
 let late;await assert.rejects(f.run(t=>{late=t;f.readers.purity.close();}));assert.equal(f.owners[1].freed,1);assert.throws(()=>late(new f.Review()));
}));
test('input transfer retains its original MTP expiry when a review starts later',()=>scope(async f=>{
 f.setNow('1005');await assert.rejects(f.run(t=>{f.setNow('1031');t(new f.Review());}));assert.equal(f.owners[0].freed,1);
}));
test('input transfer cancels a pending callback when the opposite Reader closes',()=>scope(async f=>{
 const stop=new AbortController();let enter,late;const entered=new Promise(r=>enter=r);
 const pending=f.run(t=>{late=t;enter();return new Promise(()=>{});},stop.signal).then(()=>false,()=>true);
 await entered;f.readers.bitcoin.close();let timer;
 try{assert.equal(await Promise.race([pending,new Promise(r=>timer=setTimeout(()=>r(false),100))]),true);assert.equal(f.owners[0].freed,1);assert.throws(()=>late(new f.Review()));}
 finally{clearTimeout(timer);stop.abort();await pending;}
}));

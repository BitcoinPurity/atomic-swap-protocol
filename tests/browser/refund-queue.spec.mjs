import {createRequire} from 'node:module';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {localRecoveryOrigin} from '../helpers/recovery-origin.mjs';
import {createServer} from 'node:http';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {matureRefund,refundRequest} from '../helpers/refund-review.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {highSFunding} from '../helpers/funding-witness.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function fixtureCases(){return ['BUY','SELL'].flatMap(side=>['maker','taker'].flatMap(role=>['first','second'].map(leg=>{
  const f=fundingReviewFixture(side,role);if(leg==='second')mineFundingObservation(f,'first');return {f,leg};
})));}
const servers=[],endpoints={};let selected;
test.beforeAll(async()=>{
  for(const name of ['first','second']){
    const server=createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}res.setHeader('content-type','application/json');res.end(JSON.stringify(recoveryIndex(wasm,selected.legs[name],selected.now,[],JSON.parse(body))));});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;
  }
});
test.afterAll(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));});
for(const witness of ['frozen','high-s'])test(`Chrome encrypts an exactly approved mature refund with ${witness} funding witness and reloads pending history without sending in eight role/leg configurations`,async({page})=>{
  const cases=fixtureCases();
  await page.goto('/');
  await page.exposeFunction('refundFixtureMature',index=>{
    const {f,leg}=cases[index];expect(selected).toBe(f);
    if(witness==='high-s'){
      const original=f.candidates[leg].final,variant=highSFunding(original.signed_tx_hex);
      f.candidates[leg].final={...original,signed_tx_hex:variant.raw};mineFundingObservation(f,leg);f.candidates[leg].final=original;
      matureRefund(f,leg,{include:false});return {now:f.now,confirmed_wtxid:variant.wtxid,...refundRequest(f,leg)};
    }
    matureRefund(f,leg);return {now:f.now,confirmed_wtxid:f.candidates[leg].final.wtxid,...refundRequest(f,leg)};
  });
  for(const [index,{f,leg}] of cases.entries()){
    selected=f;const {built,final,...request}=f.candidates[leg],data={index,context:JSON.stringify(f.context),actor:f.actor(leg),raw:JSON.stringify(request),now:f.now,namespace:(0xb0+index).toString(16).repeat(32),height:leg==='second'?'102':undefined,
      configs:Object.fromEntries(['first','second'].map(name=>[name,readerConfig(f.legs[name],{endpoint:endpoints[name]})])),locator:{root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]}};
    const before=await page.evaluate(async data=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js');
      const control=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(control.snapshot());control.free();let now=data.now,round=0,grants=0,expected,request,result,confirmedWtxid;
      const journal=await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(11),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:data.context,local_author_pubkey:data.actor},runtime:{},outbox:[]}),stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>now});
        await watcher.run(async()=>{
          if(++round===1){const pair=[JSON.parse(data.raw).funding.initiator_ready,JSON.parse(data.raw).funding.participant_ready];await watcher.queueLocalReady(JSON.stringify(pair.find(e=>e.author_pubkey===data.actor)));await watcher.recordPeerReady(JSON.stringify(pair.find(e=>e.author_pubkey!==data.actor)));await watcher.freezeFunding(data.raw,[data.locator],data.height);const mature=await window.refundFixtureMature(data.index);now=mature.now;request=JSON.stringify(mature.request);expected=mature.expected;confirmedWtxid=mature.confirmed_wtxid;return;}
          const id=await watcher.queueRefund(request,approval=>{grants++;if(approval.operation!=='QUEUE_REFUND'||approval.record.signed_tx_hex!==expected.raw)throw Error('approval candidate');return true;}),current=await writer.read();
          if(await watcher.queueRefund(request,()=>{throw Error('renewed grant');})!==id||(await writer.read()).revision!==current.revision)throw Error('non-idempotent refund');
          const ciphertext=await new Promise((resolve,reject)=>{const open=indexedDB.open(BROWSER_JOURNAL_DB);open.onerror=reject;open.onsuccess=()=>{const db=open.result,q=db.transaction('journals').objectStore('journals').get(data.namespace);q.onerror=reject;q.onsuccess=()=>{db.close();resolve(JSON.stringify(q.result));};};});
          if(ciphertext.includes(expected.raw)||ciphertext.includes('queued_refund'))throw Error('plaintext refund');
          if(current.snapshot.private_material.queued_refund.record.funding_observation.funding.confirmed_wtxid!==confirmedWtxid)throw Error('changed confirmed witness lost');
          result={snapshot:current.snapshot,revision:current.revision,epoch:writer.epoch,request,id,now,grants};stop.abort();
        },stop.signal);return result;
      });}finally{journal.close();}
    },data);
    expect(before.grants).toBe(1);expect(before.snapshot.outbox.at(-1).kind).toBe('BROADCAST_REFUND');expect(before.snapshot.outbox.at(-1).acknowledged).toBe(false);expect(before.snapshot.state.settled).toBe(false);expect(before.snapshot.state.secret_exposure_possible).toBe(false);
    await page.reload();
    const after=await page.evaluate(async({data,before})=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
      const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(11)),stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>before.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>before.now});
        await watcher.run(async status=>{if(!status.recovery_only||!status.paused)throw Error('refund reactivated');if(await watcher.queueRefund(before.request,()=>{throw Error('old refund grant reused');})!==before.id)throw Error('lost pending refund');stop.abort();},stop.signal);return (await writer.read()).snapshot;
      });}finally{journal.close();}
    },{data,before});
    expect(after.state.recovery_only).toBe(true);expect(after.private_material).toEqual({...before.snapshot.private_material,recovery_origin:localRecoveryOrigin(before.snapshot,before.revision,before.epoch)});expect(after.outbox).toEqual(before.snapshot.outbox);
  }
});

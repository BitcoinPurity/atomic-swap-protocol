import {createRequire} from 'node:module';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=[fundingReviewFixture(),fundingReviewFixture()];mineFundingObservation(cases[1],'first');
let selected=cases[0];const servers=[],endpoints={};
test.beforeAll(async()=>{
  for(const name of ['first','second']){
    const server=createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;
      res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');
      if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      res.setHeader('content-type','application/json');res.end(JSON.stringify(recoveryIndex(wasm,selected.legs[name],selected.now,[],JSON.parse(raw))));
    });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;
  }
});
test.afterAll(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));});
test('Chrome atomically encrypts both local funding legs after live native review, freezes exact retry bytes and reloads observation-only',async({page})=>{
  await page.goto('/');
  for(const [index,f] of cases.entries()){
    selected=f;const leg=index?'second':'first',{built,final,...request}=f.candidates[leg];
    const data={context:JSON.stringify(f.context),raw:JSON.stringify(request),actor:f.actor(leg),now:f.now,namespace:(index?'d6':'c6').repeat(32),
      configs:Object.fromEntries(['first','second'].map(name=>[name,readerConfig(f.legs[name],{endpoint:endpoints[name]})])),locator:{root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]},height:index?'102':undefined};
    const before=await page.evaluate(async data=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js');
      const state=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(state.snapshot());state.free();
      const journal=await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:data.context,local_author_pubkey:data.actor},runtime:{},outbox:[]}),stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>data.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>data.now});let result;
        await watcher.run(async()=>{
          const pair=[JSON.parse(data.raw).funding.initiator_ready,JSON.parse(data.raw).funding.participant_ready];await watcher.queueLocalReady(JSON.stringify(pair.find(e=>e.author_pubkey===data.actor)));await watcher.recordPeerReady(JSON.stringify(pair.find(e=>e.author_pubkey!==data.actor)));
          const id=await watcher.freezeFunding(data.raw,[data.locator],data.height),current=await writer.read();
          if(await watcher.freezeFunding(data.raw,[data.locator],data.height)!==id||(await writer.read()).revision!==current.revision)throw Error('non-idempotent funding freeze');
          const raw=await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_JOURNAL_DB);r.onerror=reject;r.onsuccess=()=>{const db=r.result,q=db.transaction('journals').objectStore('journals').get(data.namespace);q.onerror=reject;q.onsuccess=()=>{db.close();resolve(JSON.stringify(q.result));};};});
          if(raw.includes(id)||raw.includes('signed_tx_hex'))throw Error('plaintext funding journal');result=current.snapshot;stop.abort();
        },stop.signal);return result;
      });}finally{journal.close();}
    },data);
    expect(before.state.funding_released).toBe(true);expect(before.private_material.frozen_funding.txid).toBe(final.txid);expect(before.private_material.frozen_funding.signed_tx_hex).toBe(final.signed_tx_hex);expect(before.outbox).toHaveLength(1);
    await page.reload();
    const after=await page.evaluate(async data=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
      const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(9)),stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>data.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>data.now});let denied=false;
        await watcher.run(async status=>{if(!status.paused||!status.recovery_only)throw Error('reactivated funding');try{await watcher.freezeFunding(data.raw,[data.locator],data.height);}catch{denied=true;}stop.abort();},stop.signal);
        if(!denied)throw Error('recovery allowed funding');return (await writer.read()).snapshot;
      });}finally{journal.close();}
    },data);
    expect(after.state.recovery_only).toBe(true);expect(after.state.funding_released).toBe(true);expect(after.private_material.frozen_funding).toEqual(before.private_material.frozen_funding);expect(after.outbox).toEqual(before.outbox);
  }
});

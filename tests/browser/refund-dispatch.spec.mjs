import {test,expect} from '@playwright/test';
import {localRecoveryOrigin} from '../helpers/recovery-origin.mjs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fundingReviewFixture,appendFundingModel} from '../helpers/funding-review.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {matureRefund,refundRequest,refundReview} from '../helpers/refund-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),servers=[],endpoints={},sent=[];let selected,record;
test.beforeAll(async()=>{
  for(const name of ['first','second']){
    const server=createServer(async(req,res)=>{
      let body='';for await(const part of req)body+=part;res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-headers','content-type');if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}res.setHeader('content-type','application/json');const q=JSON.parse(body),f=selected;let envelope;
      if(q.op==='electrum_refund_broadcast'){
        expect([q.raw,q.txid,q.wtxid,q.fee_sat]).toEqual([record.signed_tx_hex,record.txid,record.wtxid,record.fee_sat]);
        sent.push({name,raw:q.raw});
        envelope={version:'experimental-1',profile:readerConfig(f.legs[name]).expected_profile_id,network:'regtest',
          result:{state:'unknown',txid:record.txid}};
      }else envelope=recoveryIndex(wasm,f.legs[name],f.now,[],q);
      res.end(JSON.stringify(envelope));
    });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;
  }
});
test.afterAll(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));});
test('Browser durably logs exactly approved refund before HTTP send and reloads uncertainty without renewed authority in eight configurations',async({page})=>{
  await page.goto('/');await page.exposeFunction('refundDispatchFixtureMature',leg=>{matureRefund(selected,leg);const proposal=refundRequest(selected,leg),review=refundReview(selected,leg,proposal.request);try{record=JSON.parse(review.finish(selected.now));}finally{review.free();}return {now:selected.now,...proposal};});
  const configs=['BUY','SELL'].flatMap(side=>['maker','taker'].flatMap(role=>['first','second'].map(leg=>({side,role,leg}))));
  for(const [index,{side,role,leg}] of configs.entries()){
    const f=fundingReviewFixture(side,role);if(leg==='second')appendFundingModel(f);selected=f;sent.length=0;const {built,final,...candidate}=f.candidates[leg],data={leg,context:JSON.stringify(f.context),actor:f.actor(leg),raw:JSON.stringify(candidate),now:f.now,namespace:(0xc0+index).toString(16).repeat(32),height:leg==='second'?'102':undefined,configs:Object.fromEntries(['first','second'].map(name=>[name,readerConfig(f.legs[name],{endpoint:endpoints[name]})])),locator:{root_height:'1',root_vout:'0',outpoint_txid:f.legs[leg].rootTxid,outpoint_vout:'0',steps:[]}};
    const before=await page.evaluate(async data=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');const control=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(control.snapshot());control.free();let now=data.now,round=0,grants=0,proposal,result;
      const journal=await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(12),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:data.context,local_author_pubkey:data.actor},runtime:{},outbox:[]}),stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,c])=>[name,new BrowserChainBackend(c,wasm,undefined,()=>now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>now});
        await watcher.run(async()=>{
          if(++round===1){const pair=[JSON.parse(data.raw).funding.initiator_ready,JSON.parse(data.raw).funding.participant_ready];await watcher.queueLocalReady(JSON.stringify(pair.find(e=>e.author_pubkey===data.actor)));await watcher.recordPeerReady(JSON.stringify(pair.find(e=>e.author_pubkey!==data.actor)));await watcher.freezeFunding(data.raw,[data.locator],data.height);proposal=await window.refundDispatchFixtureMature(data.leg);now=proposal.now;return;}
          await watcher.queueRefund(JSON.stringify(proposal.request),()=>true);
          const outcome=await watcher.dispatchRefund({target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},approval=>{grants++;if(approval.operation!=='BROADCAST_REFUND'||approval.assessment.record.signed_tx_hex!==proposal.expected.raw)throw Error('different refund grant');return true;});
          const current=await writer.read(),snapshot=current.snapshot;if(outcome.state!=='unknown'||snapshot.private_material.refund_attempt_1.assessment.record.signed_tx_hex!==proposal.expected.raw||snapshot.runtime.refund_deliveries[0].result.state!=='unknown'||snapshot.outbox.at(-1).acknowledged||snapshot.state.settled)throw Error('refund delivery history');result={snapshot,revision:current.revision,epoch:writer.epoch,now,grants};stop.abort();
        },stop.signal);return result;
      });}finally{journal.close();}
    },data);
    expect(before.grants).toBe(1);expect(sent).toEqual([{name:leg,raw:record.signed_tx_hex}]);expect(before.snapshot.state.secret_exposure_possible).toBe(false);await page.reload();
    const after=await page.evaluate(async({data,before})=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(12)),stop=new AbortController();
      try{return await journal.withWriter(async writer=>{const readers=Object.fromEntries(Object.entries(data.configs).map(([name,c])=>[name,new BrowserChainBackend(c,wasm,undefined,()=>before.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>before.now});await watcher.run(async status=>{if(!status.recovery_only||!status.paused)throw Error('reactivated');let granted=false,rejected=false;try{await watcher.dispatchRefund({target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},()=>{granted=true;return true;});}catch{rejected=true;}if(!rejected||granted)throw Error('reused authority');stop.abort();},stop.signal);return (await writer.read()).snapshot;});}finally{journal.close();}
    },{data,before});expect(after.private_material).toEqual({...before.snapshot.private_material,recovery_origin:localRecoveryOrigin(before.snapshot,before.revision,before.epoch)});expect(after.outbox).toEqual(before.snapshot.outbox);expect(sent).toHaveLength(1);
  }
});

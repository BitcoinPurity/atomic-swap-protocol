import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionTwoWalletUI,prepareAndBroadcastUI} from '../helpers/wallet-two-leg-ui.mjs';

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`funding helper waits for actual preparation completion ${side}/${initiator}`,async({page,context},info)=>{
 test.setTimeout(360000);const service=await walletWatchServers();let first;
 try{
  const onLoaded=async p=>p.evaluate(async()=>{
   const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),run=W.prototype.runSwapWatch;
   window.fundingCompletionProbe={calls:0,api_returned:false,returned_to_ui:false,inserted_delay_ms:6500};
   W.prototype.runSwapWatch=function(id,configs,options){return run.call(this,id,configs,{...options,observe:(status,actions)=>options.observe(status,{...actions,prepareFunding:async(...args)=>{
    const probe=window.fundingCompletionProbe,start=performance.now();probe.calls++;const result=await actions.prepareFunding(...args);probe.api_elapsed_ms=Math.round(performance.now()-start);probe.api_returned=true;probe.result_present=result!==null&&result!==undefined;
    await new Promise(resolve=>setTimeout(resolve,probe.inserted_delay_ms));probe.returned_to_ui=true;return result;
   }})});};
  });
  const f=await provisionTwoWalletUI(page,context,service,side,initiator,onLoaded,{clock_uncertainty_seconds:'30'});first=f.firstPage;
  const txid=await prepareAndBroadcastUI(first,f.parties[initiator],f.parties.context,service),probe=await first.evaluate(()=>window.fundingCompletionProbe);
  expect(probe).toMatchObject({calls:1,api_returned:true,result_present:true,returned_to_ui:true,inserted_delay_ms:6500});expect(probe.api_elapsed_ms).toBeLessThan(30000);expect(txid).toMatch(/^[0-9a-f]{64}$/);expect(service.fundingCalls.filter(q=>q.op==='electrum_funding_broadcast')).toHaveLength(1);
 }finally{
  if(first&&!first.isClosed())await info.attach('funding-preparation-completion',{body:JSON.stringify({side,initiator,probe:await first.evaluate(()=>window.fundingCompletionProbe),broadcasts:service.fundingCalls.filter(q=>q.op==='electrum_funding_broadcast').length,actual_core_used:false}),contentType:'application/json'});
  service.close();
 }
});

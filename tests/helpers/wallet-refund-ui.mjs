import {expect} from '@playwright/test';
import {provisionTwoWalletUI,prepareAndBroadcastUI,publishNoticeUI} from './wallet-two-leg-ui.mjs';
export async function provisionRefundUI(page,context,service,side='SELL',party='maker',onLoaded){
 await context.addInitScript(()=>{window.refundClockOffset=0;const clock=Date.now;Date.now=()=>clock()+window.refundClockOffset;});
 const prepareLoaded=async p=>{await p.evaluate(async()=>{const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),original=BrowserLocalWallet.prototype.runSwapWatch;BrowserLocalWallet.prototype.runSwapWatch=function(id,configs,options){return original.call(this,id,configs,{...options,observe:async(s,a)=>{await options.observe(s,{...a,queueRefund:async(req,opt)=>a.queueRefund(req,{...opt,approve:async(q,signal)=>{const allowed=await opt.approve(q,signal);if(allowed)window.refundSummary={txid:q.record.txid,wtxid:q.record.wtxid,vsize:q.record.vsize,fee_sat:q.record.fee_sat};return allowed;}})});}});};});await onLoaded?.(p);};
 const f=await provisionTwoWalletUI(page,context,service,side,party,prepareLoaded),pages=[f.firstPage,f.secondPage];
 const hold=async(action)=>{for(const p of pages)await p.evaluate(()=>{window.coreHoldRequested=true;});await Promise.all(pages.map(p=>expect.poll(()=>p.evaluate(()=>window.coreHeld===true),{timeout:15000}).toBe(true)));try{return await action();}finally{for(const p of pages)await p.evaluate(()=>{window.coreHoldRequested=false;window.releaseCoreHold();});}};
 const first=await prepareAndBroadcastUI(f.firstPage,f.parties[party],f.parties.context,service),firstRaw=service.fundingCalls.findLast(q=>q.op==='electrum_funding_broadcast'&&q.txid===first).raw,firstMined=await hold(()=>service.mineFunding(f.firstChain,firstRaw,first));await publishNoticeUI(f.firstPage,f.secondPage);
 await f.secondPage.locator('#funding-first_funding_height').fill(firstMined.height);
 const secondParty=party==='maker'?'taker':'maker',secondChain=f.firstChain==='bitcoin'?'purity':'bitcoin',second=await prepareAndBroadcastUI(f.secondPage,f.parties[secondParty],f.parties.context,service),secondRaw=service.fundingCalls.findLast(q=>q.op==='electrum_funding_broadcast'&&q.txid===second).raw;
 await hold(()=>service.mineFunding(secondChain,secondRaw,second));await publishNoticeUI(f.secondPage,f.firstPage);
 const lock=Number(f.parties.context.accept.payload.settlement.first.refund_locktime);
 await hold(async()=>{for(const chain of ['bitcoin','purity'])for(let i=0;i<6;i++)service.mineEmpty(chain,lock+1);for(const p of pages)await p.evaluate(target=>{window.refundClockOffset+=target-Date.now();},(lock+2)*1000);});
 for(const p of pages){await expect(p.locator('#wallet-watch-status')).toContainText('both original contracts',{timeout:15000});await expect(p.locator('#refund-prepare')).toBeEnabled({timeout:15000});for(const [name,value] of Object.entries({fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'1',target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000'}))await p.locator('#refund-'+name).fill(value);}
 return {...f,pagesArray:pages,hold,lock,secondChain};
}

import {installUnknownFundingSignature} from './signet-wallet-funding-recovery.mjs';
export async function attachFundingRecoveryUI(page){
 await page.evaluate(async()=>{const h=window.fundingHarness,{mountSignetFundingUI}=await import('/dist/signet-funding-ui.js');document.getElementById('signet-funding-panel').replaceChildren();h.owner=h.wallet;h.active=null;
  h.ui=mountSignetFundingUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),withReaders:async()=>{h.readerCalls++;throw Error('file evidence recovery must not use chain readers');},run:async(out,pending,failure,task)=>{h.active=new AbortController();out.textContent=pending;h.ui.update();try{await task(h.active.signal);}catch(e){h.uiError=String(e);if(!h.active.signal.aborted)out.textContent=failure;}finally{h.active=null;h.ui.update();}}});h.readerCalls=0;document.getElementById('signet-wallet-panel').open=true;
 });
}
export async function setupFundingRecoveryUI(page,options={}){await installUnknownFundingSignature(page,options);await attachFundingRecoveryUI(page);return page.evaluate(()=>{const h=window.fundingHarness;return {trade:h.trade,raw:h.rawFunding,intent:h.originalFundingIntent,watch:h.watch,now:h.recoveryNow()};});}

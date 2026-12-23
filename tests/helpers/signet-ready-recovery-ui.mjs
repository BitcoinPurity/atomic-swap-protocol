import {installUnknownReadySignature} from './signet-ready-signature-recovery.mjs';
export async function attachReadyRecoveryUI(page){
 await page.evaluate(async()=>{const h=window.fundingHarness,{mountSignetReadyUI}=await import('/dist/signet-ready-ui.js');document.getElementById('signet-ready-panel').replaceChildren();h.owner=h.wallet;h.active=null;h.readerCalls=0;
  h.ui=mountSignetReadyUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),withReaders:async()=>{h.readerCalls++;throw Error('file evidence recovery must not read chains');},run:async(out,pending,failure,task)=>{const ctl=new AbortController();h.active=ctl;out.textContent=pending;h.ui.update();try{await task(ctl.signal);}catch(e){h.uiError=String(e);if(!ctl.signal.aborted)out.textContent=failure;}finally{h.active=null;h.ui.update();}}});document.getElementById('signet-wallet-panel').open=true;
 });
}
export async function setupReadyRecoveryUI(page,options={}){
 await installUnknownReadySignature(page,options);await attachReadyRecoveryUI(page);
 return page.evaluate(()=>{const h=window.fundingHarness;return {trade:h.trade,raw:h.originalReadyRaw,original:h.originalReadyIntent,view:h.originalReadyView,now:h.readyNow(),watch:h.watch};});
}

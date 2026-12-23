import {installUnknownTerminalSignature} from './signet-wallet-terminal-recovery.mjs';
export async function attachTerminalRecoveryUI(page){
 await page.evaluate(async()=>{const h=window.fundingHarness,{mountSignetTerminalUI}=await import('/dist/signet-terminal-ui.js');document.getElementById('signet-terminal-panel').replaceChildren();h.owner=h.wallet;h.active=null;
  h.ui=mountSignetTerminalUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),run:async(out,pending,failure,task)=>{const ctl=new AbortController();h.active=ctl;out.textContent=pending;h.ui.update();try{await task(ctl.signal);}catch(e){h.uiError=String(e);if(!ctl.signal.aborted)out.textContent=failure;}finally{h.active=null;h.ui.update();}}});document.getElementById('signet-wallet-panel').open=true;
 });
}
export async function setupTerminalRecoveryUI(page,options={}){
 await installUnknownTerminalSignature(page,{advance:40,...options});
 await page.evaluate(async()=>{const h=window.fundingHarness,id=h.wallet.id;h.wallet.close();h.privateCalls=0;h.uiVerifier={...h.controlVerifier,seal_signet_swap_control(...a){h.privateCalls++;const out=h.w.seal_signet_swap_control(...a);if(h.uiSealFails)throw Error('fixture PRIVATE unknown');return out;}};
  h.wallet=await h.W.open(id,h.unlock,h.uiVerifier);h.wallets[h.party]=h.wallet;
  h.coldUI=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.uiVerifier);h.wallets[h.party]=h.wallet;h.owner=h.wallet;h.ui.update();};
 });await attachTerminalRecoveryUI(page);
 return page.evaluate(()=>{const h=window.fundingHarness;return {trade:h.trade,kind:h.kind,raw:h.controlRaw,original:h.originalControl,now:h.controlNow(),watch:h.watch,peer:h.peerAbort};});
}

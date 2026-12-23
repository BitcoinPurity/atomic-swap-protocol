import {loadTradingPage} from './browser-load-navigation.mjs';
import {walletAcceptRecoveryDraft,installWalletAcceptRecovery} from './signet-wallet-accept-recovery.mjs';
export async function attachAcceptRecoveryUI(page){
 await page.evaluate(async()=>{const h=window.acceptRecovery,{mountSignetMarketUI}=await import('/dist/signet-market-ui.js'),root=document.getElementById('signet-market-panel');root.replaceChildren();h.owner=h.maker;h.active=null;h.readerCalls=0;
  h.ui=mountSignetMarketUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),loadVerifier:async()=>h.w,withReaders:async()=>{h.readerCalls++;throw Error('recovery must not read chains');},run:async(out,pending,failure,task)=>{if(h.active)return;const ctl=new AbortController();h.active=ctl;out.textContent=pending;h.ui.update();try{await task(ctl.signal);}catch(e){h.uiError=String(e);if(!ctl.signal.aborted)out.textContent=failure;}finally{h.active=null;h.ui.update();}}});document.getElementById('signet-wallet-panel').open=true;
 });
}
export async function setupAcceptRecoveryUI(page,options={}){const input=walletAcceptRecoveryDraft(options.side,options.initiator);await loadTradingPage(page);const source=await page.evaluate(installWalletAcceptRecovery,{input,...options});await attachAcceptRecoveryUI(page);return {...source,...await page.evaluate(()=>{const h=window.acceptRecovery;return {wallet_id:h.maker.id,nonce:h.nonce,event:h.event,parent:h.parent};})};}

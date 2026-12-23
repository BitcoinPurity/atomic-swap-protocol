import {loadTradingPage} from './browser-load-navigation.mjs';
import {walletAcceptRecoveryDraft} from './signet-wallet-accept-recovery.mjs';
import {installWalletTakeRecovery} from './signet-wallet-take-recovery.mjs';
export async function attachTakeRecoveryUI(page){
 await page.evaluate(async()=>{const h=window.takeRecovery,{mountSignetMarketUI}=await import('/dist/signet-market-ui.js'),root=document.getElementById('signet-market-panel');root.replaceChildren();h.owner=h.wallet;h.active=null;h.readerCalls=0;
  h.ui=mountSignetMarketUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),loadVerifier:async()=>h.w,withReaders:async()=>{h.readerCalls++;throw Error('recovery must not read chains');},run:async(out,pending,failure,task)=>{if(h.active)return;const ctl=new AbortController();h.active=ctl;out.textContent=pending;h.ui.update();try{await task(ctl.signal);}catch(e){h.uiError=String(e);if(!ctl.signal.aborted)out.textContent=failure;}finally{h.active=null;h.ui.update();}}});document.getElementById('signet-wallet-panel').open=true;
 });
}
export async function setupTakeRecoveryUI(page,options={}){
 const input=walletAcceptRecoveryDraft(options.side,options.initiator);await loadTradingPage(page);const source=await page.evaluate(installWalletTakeRecovery,{input,...options});await attachTakeRecoveryUI(page);
 return {...source,...await page.evaluate(()=>{const h=window.takeRecovery;return {wallet_id:h.wallet.id,nonce:h.nonce,event:h.event,parent:h.parent};})};
}

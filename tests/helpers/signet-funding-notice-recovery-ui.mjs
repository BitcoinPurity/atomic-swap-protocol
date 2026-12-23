import {installUnknownFundingNoticeSignature} from './signet-funding-notice-signature-recovery.mjs';
export async function attachNoticeRecoveryUI(page){
 await page.evaluate(async()=>{const h=window.fundingHarness,{mountSignetFundingUI}=await import('/dist/signet-funding-ui.js');document.getElementById('signet-funding-panel').replaceChildren();h.owner=h.wallet;h.active=null;h.allowReaderActions=false;h.readerCalls=0;
  h.ui=mountSignetFundingUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),withReaders:async(signal,use)=>{h.readerCalls++;if(!h.allowReaderActions)throw Error('notice evidence and sealing must not read chains');return use(h.readers,signal);},run:async(out,pending,failure,task)=>{h.active=new AbortController();out.textContent=pending;h.ui.update();try{await task(h.active.signal);}catch(e){h.noticeUIError=String(e);if(!h.active.signal.aborted)out.textContent=failure;}finally{h.active=null;h.ui.update();}}});document.getElementById('signet-wallet-panel').open=true;
 });
}
export async function setupNoticeRecoveryUI(page,options={}){
 await installUnknownFundingNoticeSignature(page,options);
 await page.evaluate(async()=>{const h=window.fundingHarness,id=h.wallet.id;h.wallet.close();h.noticeSealCount=0;h.noticeSealMode='normal';h.onNoticeSeal=()=>{};
  h.noticeUIVerifier={...h.noticeRecoveryVerifier,seal_signet_local_funding_notice(...a){h.noticeSealCount++;const raw=h.w.seal_signet_local_funding_notice(...a);h.onNoticeSeal();if(h.noticeSealMode==='throw')throw Error('fixture unknown independent PRIVATE');return raw;}};
  h.wallet=await h.W.open(id,h.unlock,h.noticeUIVerifier);h.wallets[h.party]=h.wallet;
  h.coldNoticeUI=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.noticeUIVerifier);h.wallets[h.party]=h.wallet;};
 });
 await attachNoticeRecoveryUI(page);
 return page.evaluate(()=>{const h=window.fundingHarness;return {trade:h.trade,wallet:h.wallet.id,raw:h.originalNoticeRaw,intent:h.originalNoticeIntent,watch:h.watch,now:h.noticeNow()};});
}

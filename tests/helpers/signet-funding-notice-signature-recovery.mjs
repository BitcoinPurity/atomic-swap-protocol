import {installFundingNoticeIntent} from './signet-funding-notice-intent.mjs';
export async function installUnknownFundingNoticeSignature(page,{advance=40,...options}={}){
 const source=await installFundingNoticeIntent(page,options);
 await page.evaluate(async advance=>{const h=window.fundingHarness,id=h.wallet.id;h.noticeMode='throw';
  if(!await h.stageNotice().then(()=>false,()=>true)||h.noticeSigns!==1)throw Error('fixture notice outcome not unknown');
  const entry=(await h.intentAccess.rows()).find(([k])=>k===h.noticeSlot);
  h.originalNoticeIntent=await h.intentAccess.decode(...entry);h.originalNoticeView=await h.wallet.getSwapFundingNoticeIntent(h.trade);h.originalNoticeRaw=JSON.parse(h.noticeRaw).inner_event_json;
  h.unknownNoticePacket=await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));h.wallet.close();h.noticeMode='normal';h.noticeRecoveryVerifies=0;h.onNoticeRecoveryVerify=()=>{};
  h.noticeRecoveryVerifier={...h.noticeVerifier,verify_signet_local_funding_notice(...a){h.noticeRecoverySeed=a[0];const r=h.w.verify_signet_local_funding_notice(...a);h.onNoticeRecoveryVerify(++h.noticeRecoveryVerifies);return r;}};
  h.wallet=await h.W.open(id,h.unlock,h.noticeRecoveryVerifier);h.wallets[h.party]=h.wallet;h.setNoticeNow(h.noticeNow()+advance);
  h.recoverNotice=(approve=()=>true,signal)=>h.wallet.recoverSwapFundingNoticeSignature(h.trade,h.originalNoticeRaw,approve,signal);
  h.coldNoticeRecovery=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.noticeRecoveryVerifier);h.wallets[h.party]=h.wallet;};
 },advance);return source;
}

import {installReadySigningIntent} from './signet-ready-intent-browser.mjs';
export async function installUnknownReadySignature(page,{advance=40,...options}={}){
 const source=await installReadySigningIntent(page,options);
 await page.evaluate(async advance=>{const h=window.fundingHarness,id=h.wallet.id;h.readyMode='throw';if(!await h.stageReady().then(()=>false,()=>true)||h.readySigns!==1)throw Error('fixture READY outcome not unknown');
  const entry=(await h.readyAccess.rows()).find(([k])=>k===h.readySlot);h.originalReadyIntent=await h.readyAccess.decode(...entry);h.originalReadyView=await h.wallet.getSwapReadySigningIntent(h.trade);h.originalReadyRaw=h.readyRaw;h.unknownReadyPacket=await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));h.wallet.close();h.readyMode='normal';h.recoveryVerifies=0;h.onRecoveryVerify=()=>{};
  h.recoveryVerifier={...h.readyVerifier,verify_signet_local_ready(...a){h.recoveryVerifySeed=a[0];const r=h.w.verify_signet_local_ready(...a);h.onRecoveryVerify(++h.recoveryVerifies);return r;}};
  h.wallet=await h.W.open(id,h.unlock,h.recoveryVerifier);h.wallets[h.party]=h.wallet;h.setReadyNow(h.readyNow()+advance);
  h.recoverReady=(approve=()=>true,signal)=>h.wallet.recoverSwapReadySignature(h.trade,h.originalReadyRaw,approve,signal);
  h.coldRecovery=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.recoveryVerifier);h.wallets[h.party]=h.wallet;};
 },advance);return source;
}

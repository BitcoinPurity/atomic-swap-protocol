import {installSignetWalletCancellation} from './signet-wallet-cancel.mjs';
export async function installUnknownCancelSignature(page,options={}) {
 await installSignetWalletCancellation(page,options);
 await page.evaluate(async()=>{
  const h=window.fundingHarness;await h.wallet.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true);
  const id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,{...h.w,sign_signet_funding_cancel(...args){h.cancelCalls.sign++;const raw=h.w.sign_signet_funding_cancel(...args);h.recoveredRaw=JSON.parse(raw).signed_tx_hex;return raw;}});h.wallets[h.party]=h.wallet;
  h.cancelMode.complete=false;const failed=await h.cancel().then(()=>false,()=>true);h.cancelMode.complete=true;
  if(!failed)throw Error('fixture failed to retain unknown cancellation');
  h.unknown=await h.wallet.getSwapFundingCancel(h.trade);if(h.unknown.status!=='prepared'||!h.recoveredRaw)throw Error('fixture has no original prepared signature');
  h.recover=approve=>h.wallet.recoverSwapFundingCancelSignature(h.trade,h.unknown.request_digest,h.recoveredRaw,approve??(()=>true));
 });
}

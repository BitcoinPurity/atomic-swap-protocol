import {loadTradingPage} from './browser-load-navigation.mjs';
import {walletAcceptRecoveryDraft} from './signet-wallet-accept-recovery.mjs';
import {installWalletRejectRecovery} from './signet-wallet-reject-recovery.mjs';
import {attachAcceptRecoveryUI} from './signet-accept-recovery-ui.mjs';
export async function setupRejectRecoveryUI(page,options={}){
 const input=walletAcceptRecoveryDraft(options.side,options.initiator);await loadTradingPage(page);const source=await page.evaluate(installWalletRejectRecovery,{input,...options});
 await page.evaluate(()=>{window.acceptRecovery=window.rejectRecovery;});await attachAcceptRecoveryUI(page);
 return {...source,...await page.evaluate(()=>{const h=window.rejectRecovery;return {wallet_id:h.maker.id,nonce:h.nonce,event:h.event,parent:h.parent,take_id:JSON.parse(h.take.event_json).event_id};})};
}

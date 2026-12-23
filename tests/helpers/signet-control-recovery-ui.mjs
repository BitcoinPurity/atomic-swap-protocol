import {loadTradingPage} from './browser-load-navigation.mjs';
import {walletAcceptRecoveryDraft} from './signet-wallet-accept-recovery.mjs';
import {installWalletControlRecovery} from './signet-wallet-control-recovery.mjs';
import {attachAcceptRecoveryUI} from './signet-accept-recovery-ui.mjs';
export async function setupControlRecoveryUI(page,options={}){
 const input=walletAcceptRecoveryDraft(options.side,options.initiator);await loadTradingPage(page);const source=await page.evaluate(installWalletControlRecovery,{input,...options});
 await page.evaluate(()=>{window.acceptRecovery=window.controlRecovery;});await attachAcceptRecoveryUI(page);
 return {...source,...await page.evaluate(()=>{const h=window.controlRecovery;return {wallet_id:h.maker.id,nonce:h.nonce,event:h.event,parent:h.parent,kind:h.draft.message_type};})};
}

import {loadTradingPage} from './browser-load-navigation.mjs';
import {walletAcceptRecoveryDraft} from './signet-wallet-accept-recovery.mjs';
import {installWalletOrderRecovery} from './signet-wallet-order-recovery.mjs';
import {attachAcceptRecoveryUI} from './signet-accept-recovery-ui.mjs';
export async function setupOrderRecoveryUI(page,options={}){
 const input=walletAcceptRecoveryDraft(options.side,options.initiator);await loadTradingPage(page);const source=await page.evaluate(installWalletOrderRecovery,{input,...options});
 await page.evaluate(()=>{window.acceptRecovery=window.orderRecovery;});await attachAcceptRecoveryUI(page);
 return {...source,...await page.evaluate(()=>{const h=window.orderRecovery;return {wallet_id:h.maker.id,nonce:h.nonce,event:h.event,parent:h.parent};})};
}

import {fundingConsent} from './wallet-funding-transport-dialog.js';
import {walletInventoryContext,type WalletInventorySigningOptions} from './wallet-inventory.js';
import type {WalletInventoryResolveOptions,WalletInventoryReconcileOptions,WalletInventoryRetryOptions} from './wallet-inventory-resolution.js';
export const approveInventorySigning:WalletInventorySigningOptions['approve']=async(q,signal)=>{
 if(q.operation!=='SIGN_INVENTORY_OWNERSHIP'||q.inventory_release_authorized!==false||q.context!==await walletInventoryContext(q.body))throw Error('The signature of ownership cannot be verified.');
 return fundingConsent('Signature of ownership of inventory','The original wallet signed this inventory certificate with two keys.; You don’t sign a money deal, you don’t reveal it, you don’t release an appointment. ',[['Original trade',q.body.trade_id],['Old Order',q.body.order_id],['Validation Final',q.body.resolution],['Current evidence',JSON.stringify(q.body.review)],['Original nonce',q.body.binding.nonce],['Original signature summary',q.context]],q.expires_at_utc,signal);
};
export const approveInventoryResolution:WalletInventoryResolveOptions['approveResolution']=async(q,signal)=>{
 if(q.operation!=='RESOLVE_INVENTORY'||q.context!==await walletInventoryContext(q.body))throw Error('Inventory submission unverifiable');
 return fundingConsent('Submission to stock terminal','Successfully trade-off the cut.; All other finals only release appointments. Wallet and SDK database are not atoms, interrupt by independently retrying or checking after reading history. Maintenance of original financial resources, refunds and reorganization obligations. ',[['Old Order',q.body.order_id],['Original trade',q.body.trade_id],['Validation Final',q.body.resolution],['Current evidence',JSON.stringify(q.body.review)],['Former review/epoch',q.body.binding.swap_revision+' / '+q.body.binding.writer_epoch],['Original summary',q.context]],q.expires_at_utc,signal);
};
export const approveInventoryRetry:WalletInventoryRetryOptions['approveRetry']=(q,signal)=>{
 if(q.operation!=='RETRY_INVENTORY'||q.inventory_release_authorized!==false)throw Error('Stock retest not verifiable.');
 return fundingConsent('Retry pending completion of inventory','Revalidation of the current certificate by simply following the original prepared records and policies; It is still necessary to sign and submit independently. Refuse or unknown do not automatically retry. ',[['session',q.session_id],['Original summary',q.previous_context],['New Nonce',q.nonce],['Current review/epoch',q.journal_revision+' / '+q.writer_epoch]],q.expires_at_utc,signal);
};
export const approveInventoryReconcile:WalletInventoryReconcileOptions['approve']=(q,signal)=>{
 if(q.operation!=='RECONCILE_INVENTORY')throw Error('Inventory reconciliation not verified');
 return fundingConsent('Checking submitted inventory','Only the wallet that had been submitted to checkpoint was returned, not resigned, not issued for the first time, unsegregated isolation and not complete global up-to-date. ',[['session',q.session_id],['Original summary',q.context]],q.expires_at_utc,signal);
};

import {approveWalletSigning} from './wallet-signing-dialog.js';
import type {WalletFundingPreparationOptions} from './wallet-funding.js';

export const approveWalletFunding:WalletFundingPreparationOptions['approve']=async(request,signal)=>{
 if(request.operation!=='SIGN_FUNDING'||signal.aborted)return false;
 const review=document.createElement('section');review.setAttribute('aria-label','Current financial risk and positive input');
 const h=document.createElement('h3');h.textContent='Current financial risk and positive input';review.append(h);
 const note=document.createElement('p');note.textContent='Here’s the confirmation chain evidence before this signature. Global UTXO does not have an unidentified conflict with mempool. Freezing signature does not mean sending; The chain services may broadcast immediately when subsequent disclosure of signed transactions. ';review.append(note);
 const dl=document.createElement('dl');for(const [label,value] of [['My own local risk threshold.',request.policy],['CURRENT PURPOSE REDUCTION (non-guaranteed)',request.fee_hint],['I’m entering a positive source and confirming consumption scan.',request.input_evidence]]){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label as string;dd.textContent=JSON.stringify(value);dl.append(dt,dd);}review.append(dl);
 return approveWalletSigning(request,signal,review);
};

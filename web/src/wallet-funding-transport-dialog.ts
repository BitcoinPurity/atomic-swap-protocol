import {signingUint} from './wallet-signing.js';
import type {WalletFundingTransportOptions} from './wallet-funding.js';
import {keepApprovalTabFocus} from './wallet-approval-focus.js';

let consentDescriptionSequence = 0;

export function createConsentWarning(dialog:HTMLDialogElement,note:string):HTMLParagraphElement {
 const explanation = document.createElement('p');
 explanation.id = `wallet-funding-consent-note-${++consentDescriptionSequence}`;
 explanation.textContent = note;
 dialog.setAttribute('aria-describedby', explanation.id);
 return explanation;
}

type ConsentRows = readonly (readonly [string, string])[];

function consentDetails(rows: ConsentRows): HTMLDListElement {
 const list = document.createElement('dl');
 for (const [label, value] of rows) {
   const term = document.createElement('dt'), description = document.createElement('dd');
   term.textContent = label;
   description.textContent = value;
   list.append(term, description);
 }
 return list;
}

export function fundingConsent(title:string,note:string,rows:ConsentRows,expiry:string,signal:AbortSignal,technical?:ConsentRows,detailsLabel='Check for currency selection and chain verification details'):Promise<boolean>{
 const end=signingUint(expiry),remaining=end-BigInt(Math.floor(Date.now()/1000));if(signal.aborted||remaining<=0n)return Promise.resolve(false);
 const dialog=document.createElement('dialog');dialog.className='wallet-signing-dialog';dialog.setAttribute('aria-label',title);const h=document.createElement('h2');h.textContent=title;h.tabIndex=-1;h.setAttribute('autofocus','');
 dialog.append(h, createConsentWarning(dialog,note));
 dialog.append(consentDetails(rows));const actions=document.createElement('div');actions.className='actions';const no=document.createElement('button'),yes=document.createElement('button');no.type=yes.type='button';no.textContent='Decline';yes.textContent='Approve '+title;actions.append(no,yes);dialog.append(actions);
 if (technical) {
   const details = document.createElement('details'), summary = document.createElement('summary');
   summary.textContent = detailsLabel;
   details.append(summary, consentDetails(technical));
   dialog.append(details);
 }
 keepApprovalTabFocus(dialog);document.body.append(dialog);
 return new Promise(resolve=>{const previous=document.activeElement;let done=false;const finish=(allowed:boolean)=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',abort);dialog.close();dialog.remove();if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();resolve(allowed);},abort=()=>finish(false),timer=setTimeout(abort,Number(remaining>30n?30n:remaining)*1000);no.onclick=()=>finish(false);yes.onclick=()=>finish(!signal.aborted&&BigInt(Math.floor(Date.now()/1000))<end);dialog.oncancel=e=>{e.preventDefault();finish(false);};dialog.onclose=()=>finish(false);signal.addEventListener('abort',abort,{once:true});if(signal.aborted){finish(false);return;}dialog.showModal();h.focus({preventScroll:true});dialog.scrollTop=0;});
}
export const approveFundingDisclosure:WalletFundingTransportOptions['approveDisclosure']=(q,signal)=>{
 if(q.operation!=='DISCLOSE_SIGNED_FUNDING'||q.service_can_broadcast!==true||q.sdk_operation!=='BROADCAST_FUNDING')throw Error('Funds disclosure approvals are not verifiable');
 return fundingConsent('Disclose your signed funding transaction','Reconciling broadcast conditions after approval. The wallet received broadcast approval to submit the original transaction to Electrum. ',[
 ['Follow-up independent operations',q.sdk_operation],['Your session',q.session_id],['Original trade',q.trade_id],['Original agreement',q.agreement_id],['Receiving chain services',q.endpoint],['txid',q.txid],['Wtxid',q.wtxid],['Summary of original freezing requests',q.request_digest],['Cost strategy for this one',JSON.stringify(q.fee_policy)],['The current double-chain is in the process of reviewing funding',JSON.stringify(q.assessment)],['Approval expires (UTC seconds)',q.expires_at_utc]],q.expires_at_utc,signal);
};
export const approveFundingAction:WalletFundingTransportOptions['approve']=(q,signal)=>{
 if(!['QUEUE_FUNDING','BROADCAST_FUNDING'].includes(q.operation)||q.assessment.funds_authorized!==false||q.assessment.broadcast_authorized!==false)throw Error('Funding action approval is not possible');
 const title=q.operation==='QUEUE_FUNDING'?'Queue your funding transaction':'Broadcast your funding transaction';
 const note=q.operation==='QUEUE_FUNDING'?'Only keep the original transaction locally after approval. ':'Once approved, the original deal will be broadcast to Electrum. Check the original transaction when you have not confirmed. ';
 return fundingConsent(title,note,[
 ['Operation',q.operation],['Original action',q.action_id],['Original trade',q.trade_id],['Original agreement',q.agreement_id],['original leg/chain',q.leg+' / '+q.chain_profile],['txid',q.txid],['Wtxid',q.wtxid],['Cost (minimal unit)',q.fee_sat],['Virtual Size',q.vsize],['Current cost and funding review',JSON.stringify(q.assessment)],['Original Writer/Revision',q.writer_epoch+' / '+q.revision],['Review due (UTC seconds)',q.assessment.expires_at_utc]],q.assessment.expires_at_utc,signal);
};

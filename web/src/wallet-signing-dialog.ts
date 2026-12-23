import {createConsentWarning} from './wallet-funding-transport-dialog.js';
import {keepApprovalTabFocus} from './wallet-approval-focus.js';
import {walletSigningDigest,signingUint,type WalletSigningApproval} from './wallet-signing.js';
export async function approveWalletSigning(request:WalletSigningApproval,signal?:AbortSignal,review?:HTMLElement):Promise<boolean>{
 if(signal?.aborted)return false;
 if(request.operation!==request.body.operation||request.body.binding_id!==request.binding.binding_id||request.context!==await walletSigningDigest(request.body)||request.funds_authorized!==false||request.broadcast_authorized!==false)throw Error('Could not verify signing approval');
 if(signal?.aborted)return false;const now=BigInt(Math.floor(Date.now()/1000)),remaining=signingUint(request.body.expires_at_utc)-now;if(remaining<=0n)return false;
 const data=JSON.parse(request.body.request_json) as Record<string,unknown>,terms=request.binding.terms[data.leg as string] as Record<string,unknown>,fee=signingUint(data.fee_sat),amount=signingUint(terms.amount),chain=terms.chain_profile===request.binding.bitcoin_profile?'Bitcoin Core regtest':'Bitcoin Purity regtest';
 const dialog=document.createElement('dialog');dialog.className='wallet-signing-dialog';dialog.setAttribute('aria-label','Approve this signature only');
 const heading=document.createElement('h2');heading.textContent='Approve this signature only';heading.tabIndex=-1;heading.setAttribute('autofocus','');dialog.append(heading);
 dialog.append(createConsentWarning(dialog,'Current chain, cost, segregation and risk checks are also required for the transfer of funds. This approval does not send transactions, reveal secrets or activate recovery. '));
 const list=document.createElement('dl'),rows=[['Operation',request.operation==='SIGN_FUNDING'?'Create HTLC signing':data.branch==='refund'?'Create Refund Signature':'Create a convertible signature'],['Chain',chain],['Your role',request.binding.role],['Contract amount (minimal unit)',String(amount)],['Current handling fee (minimal unit)',String(fee)],['Maximum authorized handling fees (minimum unit)',request.body.max_fee_sat],['Approval expires (UTC seconds)',request.body.expires_at_utc],['trade template txid',String(request.body.template.txid)]];
 for(const [label,value] of rows){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;list.append(dt,dd);}dialog.append(list);
 const details=document.createElement('details'),summary=document.createElement('summary'),identifiers=document.createElement('p');summary.textContent='Check signature and approval tags.';identifiers.textContent='trade '+request.binding.trade_id+'; agreement '+request.binding.agreement_id+'; Approve '+request.context;details.append(summary,identifiers);dialog.append(details);
 if(review)dialog.append(review);
 const actions=document.createElement('div');actions.className='actions';const refuse=document.createElement('button'),approve=document.createElement('button');refuse.type=approve.type='button';refuse.textContent='Decline signature';approve.textContent='Approve signature';actions.append(refuse,approve);dialog.append(actions);document.body.append(dialog);
 return new Promise<boolean>((resolve,reject)=>{
  const previous=document.activeElement;let done=false;const finish=(value:boolean)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);dialog.close();dialog.remove();if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();resolve(value);},abort=()=>finish(false),timer=setTimeout(()=>finish(false),Number(remaining>30n?30n:remaining)*1000);
  refuse.onclick=()=>finish(false);approve.onclick=()=>finish(!signal?.aborted&&BigInt(Math.floor(Date.now()/1000))<signingUint(request.body.expires_at_utc));dialog.addEventListener('cancel',e=>{e.preventDefault();finish(false);});dialog.addEventListener('close',()=>finish(false));signal?.addEventListener('abort',abort,{once:true});
  try{if(signal?.aborted){finish(false);return;}keepApprovalTabFocus(dialog);dialog.showModal();heading.focus({preventScroll:true});dialog.scrollTop=0;}catch(error){clearTimeout(timer);signal?.removeEventListener('abort',abort);dialog.remove();reject(error);}
 });
}

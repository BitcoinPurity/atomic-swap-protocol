import {createConsentWarning} from './wallet-funding-transport-dialog.js';
import {signingUint} from './wallet-signing.js';
export async function approveMakerAction(request:Readonly<Record<string,unknown>>,signal:AbortSignal):Promise<boolean>{
 if(signal.aborted)return false;const publish=request.operation==='PUBLISH_ORDER';if(!publish&&request.operation!=='SIGN_ORDER'||request.funds_authorized!==false)throw Error('Invalid order approval');
 const expiry=signingUint(request.expires_at_utc),remaining=expiry-BigInt(Math.floor(Date.now()/1000));if(remaining<=0n)return false;
 const dialog=document.createElement('dialog');dialog.className='wallet-signing-dialog';dialog.setAttribute('aria-label',publish?'Publish order publicly':'Sign limit order');const h=document.createElement('h2');h.textContent=publish?'Publish order publicly':'Sign limit order';h.tabIndex=-1;h.setAttribute('autofocus','');dialog.append(h);
 const note=createConsentWarning(dialog,publish?'The order, identities, price, quantity, and mailbox will be public on the selected relays. A relay ACK only acknowledges receipt.':'Only sign and encrypt your own order, not published. Orders do not prove balance, nor book or transfer money in the chain. ');dialog.append(note);
 const list=document.createElement('dl'),body=publish?JSON.parse(request.order_json as string):(request.prepared as Record<string,unknown>).body,p=body.payload,rows=[['Direction of the sale',p.side],['Number (BTC1 minimum units)',p.amount],['Minimal mercuric (BTC1 units)',p.min_fill],['Price (sat/BTC1, exact score)',p.price.N+'/'+p.price.D],['Initiator',p.initiator_party],['Due order (UTC seconds)',body.expires_at]];
 if(publish)rows.push(['Public play',(request.relay_urls as string[]).join('\n')]);for(const [label,value] of rows){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;list.append(dt,dd);}dialog.append(list);
 const actions=document.createElement('div');actions.className='actions';const no=document.createElement('button'),yes=document.createElement('button');no.type=yes.type='button';no.textContent='Decline';yes.textContent=publish?'Approval for public release':'Sign and save order';actions.append(no,yes);dialog.append(actions);
 dialog.onkeydown=event=>{
  if(event.key!=='Tab'||event.ctrlKey||event.altKey||event.metaKey)return;
  event.preventDefault();
  const focused=document.activeElement;
  const moveToApprove=focused===no||(focused!==yes&&event.shiftKey);
  (moveToApprove?yes:no).focus();
 };
 document.body.append(dialog);
 return new Promise(resolve=>{const previous=document.activeElement;let done=false;const finish=(accepted:boolean)=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',abort);dialog.close();dialog.remove();if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();resolve(accepted);},abort=()=>finish(false),timer=setTimeout(abort,Number(remaining>30n?30n:remaining)*1000);no.onclick=()=>finish(false);yes.onclick=()=>finish(!signal.aborted&&BigInt(Math.floor(Date.now()/1000))<expiry);dialog.oncancel=e=>{e.preventDefault();finish(false);};dialog.onclose=()=>finish(false);signal.addEventListener('abort',abort,{once:true});if(signal.aborted){finish(false);return;}dialog.showModal();h.focus({preventScroll:true});dialog.scrollTop=0;});
}

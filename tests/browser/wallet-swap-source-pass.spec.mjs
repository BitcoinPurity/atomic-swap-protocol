import {test,expect} from '@playwright/test';
import {provisionMakerAccept} from '../helpers/wallet-accept-browser.mjs';

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`maker ${side}/${initiator} uses its fresh ledger ACCEPT validation for a swap source`,async({page})=>{
 await provisionMakerAccept(page,side,initiator);const result=await page.evaluate(async()=>{
  const t=makerAccept,id=t.maker.id;t.maker.close();let calls=0;
  const verifier={...t.w,prepare_wallet_accept(...args){calls++;return t.w.prepare_wallet_accept(...args);}},wallet=await t.Wallet.open(id,t.settings,t.key,verifier);
  try{const before=await wallet.exportSessionEncrypted(t.child.session_id),counts=[],requests=[];for(let i=0;i<2;i++){calls=0;const journal=await wallet.createSwapJournal(t.child.session_id,{approve:r=>{requests.push(r);return false;},clock:()=>t.context.now_utc});if(journal!==null)throw Error('refused journal created');counts.push(calls);}return {counts,requests_match:JSON.stringify(requests[0])===JSON.stringify(requests[1]),no_authority:requests.every(r=>r.funds_authorized===false),origin:await wallet.getSwapJournalInfo(t.child.session_id),session_unchanged:before===await wallet.exportSessionEncrypted(t.child.session_id)};}finally{wallet.close();}
 });expect(result).toEqual({counts:[2,2],requests_match:true,no_authority:true,origin:null,session_unchanged:true});
});

for(const changed of ['session','accept'])test(`fresh ledger source cannot authorize a journal after ${changed} ciphertext changes at approval`,async({page})=>{
 await provisionMakerAccept(page);const result=await page.evaluate(async changed=>{
  const t=makerAccept,id=t.child.session_id,slot=(changed==='accept'?'accept/':'')+t.maker.id+'/'+id,db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-local-wallet-sessions-v1',1);q.onsuccess=()=>resolve(q.result);q.onerror=reject;}),read=()=>new Promise((resolve,reject)=>{const q=db.transaction('sessions').objectStore('sessions').get(slot);q.onsuccess=()=>resolve(q.result);q.onerror=reject;}),write=value=>new Promise((resolve,reject)=>{const tx=db.transaction('sessions','readwrite');tx.objectStore('sessions').put(value,slot);tx.oncomplete=resolve;tx.onabort=reject;}),original=await read();let denied=false,approvals=0;
  try{await t.maker.createSwapJournal(id,{approve:async()=>{approvals++;const next=structuredClone(original),r=changed==='session'?next.binding:next;r.ciphertext=(r.ciphertext[0]==='0'?'1':'0')+r.ciphertext.slice(1);await write(next);return true;},clock:()=>t.context.now_utc});}catch{denied=true;}finally{await write(original);db.close();}return {denied,approvals,origin:await t.maker.getSwapJournalInfo(id),reserved:JSON.parse((await t.maker.getMakerState(t.pub.session_id)).ledger_json).reserved_amount};
 },changed);expect(result).toEqual({denied:true,approvals:1,origin:null,reserved:'100000000'});
});

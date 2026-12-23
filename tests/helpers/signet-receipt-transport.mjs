import {installWalletReceiptProposal} from './signet-wallet-receipt-proposal.mjs';
// High-chain signing remains the existing model. Reissued UTC claims are test storage fixtures for actual relay interoperability, never new Native settlement evidence.
export async function installReceiptTransport(page,options={}){
 await installWalletReceiptProposal(page,options);
 await page.evaluate(async()=>{
  const h=window.settlementHarness,{canonicalJson}=await import('/dist/canonical.js'),enc=new TextEncoder(),hex=b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join(''),bytes=s=>Uint8Array.from(s.match(/../g),n=>parseInt(n,16));
  h.receiptRow=await h.wallet.signSwapReceiptProposal(h.trade,h.readers,h.policy,h.isolationPolicy,'1',()=>true);
  h.receiptSeed=async id=>{
   const db=await new Promise(resolve=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);});let row;try{row=await new Promise((resolve,reject)=>{const tx=db.transaction('vaults','readonly'),q=tx.objectStore('vaults').get(id);tx.oncomplete=()=>resolve(q.result);tx.onabort=()=>reject(tx.error);});}finally{db.close();}
   const domain='Purity/SignetWallet/v1',base=await crypto.subtle.importKey('raw',h.unlock,'HKDF',false,['deriveKey']),key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(id),info:enc.encode(domain+'/'+row.format)},base,{name:'AES-GCM',length:256},false,['decrypt']);return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(row.iv),additionalData:enc.encode(JSON.stringify([domain,row.format,id,row.bitcoin_anchor,row.purity_anchor]))},key,bytes(row.ciphertext)));
  };
  h.modelReceiptSignature=async(q,party,now)=>{const seed=await h.receiptSeed(h.wallets[party].id),nonce=party==='maker'?'a2'.repeat(32):'b1'.repeat(32);let signer;
   try{signer=new h.proposalProvider.BrowserSignetReceiptSigner(JSON.stringify(h.contexts[party]),h.wallets[party].id,nonce,seed);const moved=signer;signer=undefined;return JSON.parse(moved.sign(q,now,crypto.getRandomValues(new Uint8Array(128))));}finally{signer?.free();seed.fill(0);}
  };
  h.peerReceipt=async(change)=>{
   const q=JSON.parse(h.receiptRow.request_json),party=h.wallet.id===h.wallets.maker.id?'taker':'maker';q.context_json=JSON.stringify(h.contexts[party]);q.binding.wallet_id=h.wallets[party].id;q.proof.local_author_pubkey=q.unsigned_event.author_pubkey=h.contexts[party][party==='maker'?'order':'take'].author_pubkey;
   q.unsigned_event.nonce=hex(crypto.getRandomValues(new Uint8Array(32)));if(change)change(q.unsigned_event.payload.receipt_body);
   const body=q.unsigned_event.payload.receipt_body,tag=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('Purity/Receipt/v1'))),raw=enc.encode(canonicalJson(body)),all=new Uint8Array(64+raw.length);all.set(tag);all.set(tag,32);all.set(raw,64);q.unsigned_event.payload.receipt_id=hex(await crypto.subtle.digest('SHA-256',all));q.proof.receipt_id=q.unsigned_event.payload.receipt_id;
   return h.modelReceiptSignature(q,party,q.unsigned_event.created_at);
  };
 });
}
export async function useCurrentReceiptClaim(page){
 const now=String(Math.floor(Date.now()/1000));
 await page.evaluate(async now=>{
  const h=window.settlementHarness,{canonicalJson}=await import('/dist/canonical.js'),q=JSON.parse(h.receiptRow.request_json),party=h.wallet.id===h.wallets.maker.id?'maker':'taker';
  q.proof.checked_at_utc=now;q.proof.expires_at_utc=String(BigInt(now)+120n);q.unsigned_event.created_at=now;q.unsigned_event.expires_at=String(BigInt(now)+600n);q.approval_deadline_utc=String(BigInt(now)+30n);
  const signed=await h.modelReceiptSignature(q,party,now),rows=await h.inputAccess.rows(),slot=rows.find(([at])=>at.startsWith('receipt-proposal/'))[0];
  h.receiptRow={...h.receiptRow,request_json:canonicalJson(q),created_at_utc:now,signed_at_utc:now,approval_deadline_utc:q.approval_deadline_utc,native_result_json:canonicalJson(signed)};await h.inputAccess.write(slot,h.receiptRow);
  const id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.w);
 },now);
 await page.clock.setFixedTime(new Date(Number(now)*1000));
}

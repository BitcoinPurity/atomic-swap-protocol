export async function prepareOwnedArchiveHistory(page,actor){
 return page.evaluate(async actor=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),unlock=Uint8Array.from(actor.unlock.match(/../g),h=>parseInt(h,16)),backup=crypto.getRandomValues(new Uint8Array(32)),wallet=await W.open(actor.id,settings,unlock,w);
  let archive;try{archive=await wallet.exportRecoveryArchive(backup);}finally{wallet.close();}
  const source_closed=await wallet.getPublic().then(()=>false,()=>true),packet=JSON.parse(archive),bytes=s=>Uint8Array.from(s.match(/../g),h=>parseInt(h,16)),key=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['decrypt']),aad=new TextEncoder().encode(JSON.stringify(['Purity/LocalWalletRecoveryArchive/v1',packet.wallet_id,packet.bitcoin_profile,packet.purity_profile])),plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(packet.iv),additionalData:aad},key,bytes(packet.ciphertext)));
  let body;try{body=JSON.parse(new TextDecoder().decode(plain));}finally{plain.fill(0);}
  if(packet.wallet_id!==actor.id||!source_closed)throw Error('owned archive source mismatch');
  const expected={wallet_id:actor.id,target_session_id:actor.session.session_id,role:actor.session.role,session_ids:body.session_rows.filter(r=>r.key.startsWith(actor.id+'/')&&r.key.split('/').length===2).map(r=>r.key.slice(65)),session_rows:body.session_rows.map(r=>r.key),sdk_rows:body.sdk_rows.map(r=>r.key)};
  window.completeOwnedArchiveFixture={w,settings,unlock,backup,archive,expected,source_closed};return expected;
 },actor);
}
export async function reviewOwnedArchiveHistory(page){
 return page.evaluate(async()=>{
  const f=window.completeOwnedArchiveFixture,{BrowserWalletRecoveryArchive:R}=await import('/dist/local-wallet.js');if(!f||!document.getElementById('wallet-status').textContent.includes('Wallet locked'))throw Error('original UI wallet still open');
  const verifier={...f.w},fetcher=fetch,send=WebSocket.prototype.send;
  let effects=0,signs=0;
  const deny=()=>{effects++;throw Error('whole owned archive attempted runtime side effect');};
  for(const name of Object.keys(verifier))if((name.startsWith('sign_')||name.startsWith('seal_'))&&typeof verifier[name]==='function')verifier[name]=()=>{signs++;throw Error('whole owned archive attempted signing');};
  const inspect=async(factory,cold)=>{
   const open=IDBFactory.prototype.open,transaction=IDBDatabase.prototype.transaction,lock=navigator.locks.request;
   const database='purity-local-wallet-recovery-quarantine-v1';
   let handle,report,archive_unchanged,recovery_opens=0;
   IDBFactory.prototype.open=function(name,...args){if(!cold||name!==database)return deny();recovery_opens++;return open.call(this,name,...args);};
   navigator.locks.request=deny;
   IDBDatabase.prototype.transaction=function(stores,mode,...args){if(this.name!==database||mode!==undefined&&mode!=='readonly')return deny();return transaction.call(this,stores,mode,...args);};
   try{
    handle=await factory();report=await handle.reviewArchiveHistory(verifier);
    archive_unchanged=await handle.exportEncrypted()===f.archive;
   }finally{
    try{handle?.close();}finally{IDBFactory.prototype.open=open;IDBDatabase.prototype.transaction=transaction;navigator.locks.request=lock;}
   }
   return {report,effects,signs,recovery_opens,archive_unchanged};
  };
  globalThis.fetch=deny;WebSocket.prototype.send=deny;
  try{
   const handle=await R.import(f.settings,f.backup,f.unlock,f.archive,verifier),id=handle.id;
   const warm=await inspect(()=>handle,false),cold=await inspect(()=>R.open(id,f.settings,f.backup,f.unlock,verifier),true);
   return {warm,cold,expected:{...f.expected,archive_id:id},archive_unchanged:warm.archive_unchanged&&cold.archive_unchanged,source_closed:f.source_closed};
  }finally{globalThis.fetch=fetcher;WebSocket.prototype.send=send;}
 });
}

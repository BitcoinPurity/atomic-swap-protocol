import {verifyWorkspaceArchiveHistory} from './workspace-archive-history-proof.mjs';
export async function reviewOwnedWorkspaceArchiveHistory(page,archive){
 const proof=await page.evaluate(async archiveId=>{
  const f=window.completeOwnedArchiveFixture;if(!f||!document.getElementById('wallet-status').textContent.includes('Wallet locked'))throw Error('original UI wallet still open');
  const {BrowserWalletRecoveryArchive:R,BrowserWalletRecoveryWorkspace:W}=await import('/dist/local-wallet.js'),{workspaceAad}=await import('/dist/wallet-recovery-workspace.js'),{canonicalJson}=await import('/dist/canonical.js');
  const source=await R.open(archiveId,f.settings,f.backup,f.unlock,f.w);let packet;try{packet=await source.exportWorkspace();}finally{source.close();}
  const workspace_source_closed=await source.exportEncrypted().then(()=>false,()=>true),key=await crypto.subtle.importKey('raw',f.backup,'AES-GCM',false,['decrypt']),bytes=s=>Uint8Array.from(s.match(/../g),h=>parseInt(h,16)),envelope=JSON.parse(packet),original=JSON.parse(f.archive),decode=async(e,aad)=>{const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(e.iv),additionalData:aad},key,bytes(e.ciphertext)));try{return JSON.parse(new TextDecoder().decode(plain));}finally{plain.fill(0);}};
  const body=await decode(envelope,workspaceAad(envelope)),base=await decode(original,new TextEncoder().encode(JSON.stringify(['Purity/LocalWalletRecoveryArchive/v1',original.wallet_id,original.bitcoin_profile,original.purity_profile])));
  const expected={sdk_rows:body.sdk_rows.map(r=>r.key),recovery_rows:body.recovery_rows.map(r=>r.key),current_sdk_matches_archive:canonicalJson(body.sdk_rows)===canonicalJson(base.sdk_rows),base_archive_unchanged:body.base_archive===f.archive};
  const verifier={...f.w},fetcher=fetch,send=WebSocket.prototype.send;let effects=0,signs=0;
  const deny=()=>{effects++;throw Error('workspace archive history attempted runtime side effect');};for(const name of Object.keys(verifier))if((name.startsWith('sign_')||name.startsWith('seal_'))&&typeof verifier[name]==='function')verifier[name]=()=>{signs++;throw Error('workspace archive history attempted signing');};
  const inspect=async(factory,cold,workspaceId)=>{
   const open=IDBFactory.prototype.open,transaction=IDBDatabase.prototype.transaction,locks=navigator.locks,lock=locks.request,database='purity-wallet-recovery-workspaces-v1';let handle,report,workspace_unchanged,recovery_opens=0,opening_locks=0,reviewing=false;
   IDBFactory.prototype.open=function(name,...args){if(!cold||name!==database)return deny();recovery_opens++;return open.call(this,name,...args);};locks.request=function(name,...args){if(reviewing||!cold||name!=='Purity/WalletRecoveryWorkspace/'+workspaceId)return deny();opening_locks++;return lock.call(this,name,...args);};
   IDBDatabase.prototype.transaction=function(stores,mode,...args){if(this.name!==database||mode!==undefined&&mode!=='readonly')return deny();return transaction.call(this,stores,mode,...args);};
   try{try{handle=await factory();reviewing=true;report=await handle.reviewWorkspaceHistory(verifier);}finally{IDBFactory.prototype.open=open;IDBDatabase.prototype.transaction=transaction;locks.request=lock;}workspace_unchanged=await handle.exportEncrypted()===packet;}finally{handle?.close();}
   return {report,effects,signs,recovery_opens,opening_locks,workspace_unchanged};
  };
  globalThis.fetch=deny;WebSocket.prototype.send=deny;
  try{const handle=await W.import(f.settings,f.backup,f.unlock,packet,verifier),id=handle.id,warm=await inspect(()=>handle,false,id),cold=await inspect(()=>W.open(id,f.settings,f.backup,f.unlock,verifier),true,id);return {warm,cold,source:{...expected,workspace_id:id},workspace_source_closed};}finally{globalThis.fetch=fetcher;WebSocket.prototype.send=send;}
 },archive.expected.archive_id);
 try{verifyWorkspaceArchiveHistory({archive,...proof});}catch(error){const counters=entry=>({recovery_opens:entry.recovery_opens,opening_locks:entry.opening_locks,effects:entry.effects,signs:entry.signs});error.message+='\nworkspace observations: '+JSON.stringify({warm:counters(proof.warm),cold:counters(proof.cold)});throw error;}return proof;
}

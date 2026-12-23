import {loadTradingPage} from './browser-load-navigation.mjs';
import {provisionMakerAccept} from './wallet-accept-browser.mjs';

export async function recoveredWalletSource(page,{bound=false}={}){
 if(bound)await provisionMakerAccept(page);else await loadTradingPage(page);
 return page.evaluate(async bound=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),codec=await import('/dist/recovered-wallet-record.js'),{canonicalJson}=await import('/dist/canonical.js'),{RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js');
  const unlock=new Uint8Array(32).fill(71),backup=new Uint8Array(32).fill(72),settings=bound?makerAccept.settings:{version:'1',network:'regtest',relays:['wss://relay-a.example/ws','wss://relay-b.example/ws'],bitcoin_chain:'https://chain-a.example/api',purity_chain:'https://chain-b.example/api',bitcoin_profile:'11'.repeat(32),purity_profile:'22'.repeat(32)},wallet=bound?makerAccept.maker:await m.BrowserLocalWallet.create(settings,unlock,w);
  let archive,workspace,bundleHandle;
  const hex=v=>[...new Uint8Array(v)].map(n=>n.toString(16).padStart(2,'0')).join(''),digest=async rows=>({count:String(rows.length),digest:hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(rows))))});
  try{
   if(bound){const swap=await wallet.createSwapJournal(makerAccept.child.session_id,{approve:()=>true,clock:()=>makerAccept.context.now_utc});swap.close();}else{await wallet.createSession('Initiator');await wallet.createSession('Participant');}
   const db=await new Promise((res,rej)=>{const q=indexedDB.open('purity-local-wallet-sessions-v1',1);q.onsuccess=()=>res(q.result);q.onerror=rej;});let rows;try{
    await new Promise((res,rej)=>{const tx=db.transaction('sessions','readwrite',{durability:'strict'});tx.objectStore('sessions').add({format:'future-owned-test',status:'unknown',ciphertext:'ab'.repeat(16)},'future-record/'+wallet.id+'/retained');tx.oncomplete=res;tx.onabort=rej;});
    rows=await new Promise((res,rej)=>{const tx=db.transaction('sessions'),keys=tx.objectStore('sessions').getAllKeys(),values=tx.objectStore('sessions').getAll();tx.oncomplete=()=>res(keys.result.map((key,i)=>({key,value:values.result[i]})).filter(r=>r.key.startsWith(wallet.id+'/')||r.key.split('/')[1]===wallet.id));tx.onabort=rej;});
   }finally{db.close();}
   const root=JSON.parse(await wallet.exportEncrypted()),sessions=await wallet.listSessions(),publicValue=await wallet.getPublic(),child=bound?makerAccept.child.session_id:null,binding=child?await wallet.getBinding(child):null,origin=child?await wallet.getSwapJournalInfo(child):null,packet=await wallet.exportRecoveryArchive(backup);
   archive=await m.BrowserWalletRecoveryArchive.import(settings,backup,unlock,packet,w);workspace=await m.BrowserWalletRecoveryWorkspace.import(settings,backup,unlock,await archive.exportWorkspace(),w);const bundle=await workspace.exportBundle(w);bundleHandle=await RecoveryBundle.open(bundle,backup,settings);const snapshot=bundleHandle.readSnapshot();
   const metadata={source_kind:'lineage',source_id:bundleHandle.id,archive_id:JSON.parse(bundleHandle.readSnapshot().source_workspaces[0].value.workspace).archive_id,installation_id:hex(crypto.getRandomValues(new Uint8Array(32))),session_manifest:await codec.recoveredWalletRowsManifest(rows,wallet.id),recovery_manifest:await digest(snapshot.recovery_rows),sdk_manifest:await digest(snapshot.sdk_rows)},key=await crypto.subtle.importKey('raw',unlock,'AES-GCM',false,['encrypt','decrypt']),record=await codec.sealRecoveredWalletRecord(root,metadata,key);
   return {settings,root,record,metadata,rows,sessions,publicValue,child,binding,origin,exact:canonicalJson(record)};
  }finally{archive?.close();workspace?.close();bundleHandle?.close();wallet.close();if(bound)makerAccept.taker.close();unlock.fill(0);backup.fill(0);}
 },bound);
}

export async function loadRecoveredWalletFixture(page,data){
 await loadTradingPage(page);await page.evaluate(async data=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),codec=await import('/dist/recovered-wallet-record.js'),open=async(name,store)=>new Promise((res,rej)=>{const q=indexedDB.open(name,1);q.onupgradeneeded=()=>q.result.createObjectStore(store);q.onsuccess=()=>res(q.result);q.onerror=rej;});
  const sessions=await open('purity-local-wallet-sessions-v1','sessions'),vaults=await open('purity-local-wallet-v1','vaults');
  const write=async(db,store,key,value,operation='put')=>new Promise((res,rej)=>{const tx=db.transaction(store,'readwrite',{durability:'strict'});if(operation==='delete')tx.objectStore(store).delete(key);else if(operation==='add')tx.objectStore(store).add(value,key);else tx.objectStore(store).put(value,key);tx.oncomplete=res;tx.onabort=rej;});
  try{for(const row of data.rows)await write(sessions,'sessions',row.key,row.value,'add');await write(vaults,'vaults',data.record.id,data.record,'add');}catch(error){sessions.close();vaults.close();throw error;}
  window.recoveredFixture={data,w,m,codec,sessions,vaults,write,unlock:()=>new Uint8Array(32).fill(71),close:()=>{sessions.close();vaults.close();}};
 },data);
}

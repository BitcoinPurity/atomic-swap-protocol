import {reviewFreshRecoveryCarriers} from './fresh-recovery-history-browser.mjs';
import {makeV2LineageFixture} from './recovery-lineage-v2-fixture.mjs';
import {loadTradingPage} from './browser-load-navigation.mjs';

export async function captureTerminalArchive(page,actor,kind){
 const source=await page.evaluate(async ({actor,kind})=>{
 const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:Wallet,BrowserWalletRecoveryArchive:Recovery,BrowserWalletRecoveryWorkspace:Workspace,BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js'),{canonicalJson}=await import('/dist/canonical.js'),settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),unhex=h=>Uint8Array.from(h.match(/../g),x=>parseInt(x,16)),hex=b=>[...b].map(x=>x.toString(16).padStart(2,'0')).join(''),unlock=unhex(actor.unlock),backup=new Uint8Array(32).fill(77),wallet=await Wallet.open(actor.id,settings,unlock,w),binding=await wallet.getBinding(actor.session.session_id),archive=await wallet.exportRecoveryArchive(backup),e=JSON.parse(archive),bk=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['encrypt','decrypt']),uk=await crypto.subtle.importKey('raw',unlock,'AES-GCM',false,['encrypt','decrypt']),enc=new TextEncoder(),aad=enc.encode(JSON.stringify(['Purity/LocalWalletRecoveryArchive/v1',actor.id,e.bitcoin_profile,e.purity_profile])),body=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(e.iv),additionalData:aad},bk,unhex(e.ciphertext)))),seal=async b=>{const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},bk,enc.encode(canonicalJson(b)));return canonicalJson({...e,iv:hex(iv),ciphertext:hex(new Uint8Array(ciphertext))});};
 try{
 const modified=structuredClone(body),session=modified.session_rows.find(r=>r.key===actor.id+'/'+actor.session.session_id).value,raw=session.session??session;
 const records=await Promise.all(modified.session_rows.filter(r=>r.key.startsWith('receipt-signature/'+actor.id+'/'+actor.session.session_id+'/')).map(async slot=>{
  const record=slot.value,route=slot.key.split('/').at(-1),ra=enc.encode(JSON.stringify(['Purity/LocalWalletAccept/v1',raw.root_hash,actor.id,actor.session.session_id,record.format,binding.trade_id+'/'+route]));
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(record.iv),additionalData:ra},uk,unhex(record.ciphertext));
  return {slot,record,ra,signed:JSON.parse(new TextDecoder().decode(plain))};
 }));
 const {slot,record,ra,signed}=records.find(r=>r.signed.kind===kind);
 signed.status='intent';signed.signed_at_utc=null;signed.event_json=null;signed.verified_record_json=null;const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:ra},uk,enc.encode(JSON.stringify(signed)));slot.value={...record,iv:hex(iv),ciphertext:hex(new Uint8Array(ciphertext))};modified.session_rows=modified.session_rows.filter(r=>!r.key.startsWith((signed.kind==='private'?'receipt-send-grant/':'public-receipt-grant/')+actor.id+'/'+actor.session.session_id+'/'));const orphan='future-terminal/'+actor.id+'/'+actor.session.session_id+'/orphan';modified.session_rows.push({key:orphan,value:{format:'opaque-preserve',ciphertext:'00'.repeat(16)}});modified.session_rows.sort((a,b)=>a.key<b.key?-1:1);const pending=await seal(modified),h=await Recovery.import(settings,backup,unlock,pending,w);
 const archiveId=h.id;
 let intent,unreviewed,workspacePacket;
 try{
  const review=await h.reviewTerminalHistory(actor.session.session_id,w);
  intent=review.receipts.some(r=>r.nonce===signed.nonce&&r.status==='intent'&&r.unresolved)&&review.unresolved_count===1;
  unreviewed=review.unreviewed_rows.includes(orphan);
  workspacePacket=await h.exportWorkspace();
 }finally{h.close();}
 const workspace=await Workspace.import(settings,backup,unlock,workspacePacket,w),workspaceId=workspace.id;
 let legacy,v3;
 try{legacy=await workspace.exportLineage(w);v3=await workspace.exportBundle(w);}finally{workspace.close();}
 const carriers=[
  {kind:'archive',packet:pending,id:archiveId},
  {kind:'workspace',packet:workspacePacket,id:workspaceId},
  {kind:'legacy',packet:legacy,format:'purity-wallet-recovery-lineage-v1',version:'1'},
  {kind:'v3',packet:v3,format:'purity-wallet-recovery-bundle-v3',version:'3'},
 ];
 for(const carrier of carriers.slice(2)){
  const imported=await Lineage.import(settings,backup,unlock,carrier.packet,w);
  carrier.id=imported.id;
  imported.close();
 }
 const corrupt=structuredClone(body),bad=corrupt.session_rows.find(r=>r.key===slot.key).value;bad.ciphertext=(bad.ciphertext[0]==='0'?'1':'0')+bad.ciphertext.slice(1);const c=await Recovery.import(settings,backup,unlock,await seal(corrupt),w);let rejected=false;try{await c.reviewTerminalHistory(actor.session.session_id,w);}catch{rejected=true;}finally{c.close();}return {intent,unreviewed,rejected,settings,walletId:actor.id,sessionId:actor.session.session_id,archiveId,workspaceId,
  carriers,nonce:signed.nonce,rowKey:slot.key,orphan,receiptKind:kind};
 }finally{wallet.close();}
 },{actor,kind});
 const {intent,unreviewed,rejected,carriers,...fixture}=source;
 const backupBytes=Array(32).fill(77),unlockBytes=Array.from(Buffer.from(actor.unlock,'hex'));
 return {intent,unreviewed,rejected,carriers,review:{...fixture,backupBytes,unlockBytes}};
}

export async function inspectTerminalArchive(browser,baseURL,source,retainMigration){
 const {intent,unreviewed,rejected,carriers,review}=source;
 const {backupBytes}=review,legacy=carriers.find(carrier=>carrier.kind==='legacy');
 const fresh=await browser.newContext({baseURL,storageState:{cookies:[],origins:[]}});
 let v2;
 try{
  const target=await fresh.newPage();
  await target.route('**/dist/trading.js',route=>route.abort());
  await loadTradingPage(target,baseURL);
  v2=await target.evaluate(makeV2LineageFixture,{packet:legacy.packet,id:legacy.id,backupBytes});
 }finally{await fresh.close();}
 const cold=await reviewFreshRecoveryCarriers(browser,baseURL,[...carriers.slice(0,3),v2,carriers[3]],review);
 retainMigration({legacy,v2,review});
 return {intent,unreviewed,rejected,cold};
}

export async function inspectTerminalArchiveSuccessor(browser,baseURL,{legacy,v2,review}){
 const {backupBytes,unlockBytes}=review;
 let carrier;
 const migration=await browser.newContext({baseURL,storageState:{cookies:[],origins:[]}});
 try{
  const target=await migration.newPage();
  await target.route('**/dist/trading.js',route=>route.abort());
  await loadTradingPage(target,baseURL);
  const successor=await target.evaluate(async({settings,packet,id,backupBytes,unlockBytes})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();
   const {BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
   const backup=Uint8Array.from(backupBytes),unlock=Uint8Array.from(unlockBytes);
   let prior;
   try{
    if((await indexedDB.databases()).length)throw Error('receipt v2 migration did not start with empty storage');
    prior=await Lineage.import(settings,backup,unlock,packet,w,{expected_digest:id});
    const next=await prior.exportBundle();
    if(await prior.exportEncrypted()!==packet)throw Error('receipt v2 migration changed original backup');
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(next));
    return {packet:next,id:Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')};
   }finally{prior?.close();backup.fill(0);unlock.fill(0);}
  },{settings:review.settings,packet:v2.packet,id:v2.id,backupBytes,unlockBytes});
  carrier={kind:'v3-from-v2',format:'purity-wallet-recovery-bundle-v3',version:'3',...successor,
   ancestors:{v2:{id:v2.id,packet:v2.packet},v1:{id:legacy.id,packet:legacy.packet}}};
 }finally{await migration.close();}
 const [proof]=await reviewFreshRecoveryCarriers(browser,baseURL,[carrier],review);
 return proof;
}

import {loadTradingPage} from './browser-load-navigation.mjs';
import {verifyLineageArchiveHistory} from './lineage-archive-history-proof.mjs';
import {verifyArchiveEnvelopeHistory} from './funded-archive-history-proof.mjs';

async function captureStage(input){
 const {data,kind,carrier,role,prior}=input,w=await import('/wasm/purity_wasm.js');await w.default();
 const {BrowserWalletRecoveryArchive:R,BrowserWalletRecoveryWorkspace:W,BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),{openBrowserJournalDatabase}=await import('/dist/browser-storage.js'),{RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js'),{workspaceAad}=await import('/dist/wallet-recovery-workspace.js'),{lineageAad}=await import('/dist/wallet-recovery-lineage.js');
 const backup=data.backup_bytes?Uint8Array.from(data.backup_bytes):new Uint8Array(32).fill(kind==='maker'?86:87),unlock=data.unlock_bytes?Uint8Array.from(data.unlock_bytes):new Uint8Array(32).fill(kind==='maker'?71:72),bytes=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16)),encoder=new TextEncoder(),key=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['decrypt']),pins={bitcoin_profile:JSON.parse(data.archive).bitcoin_profile,purity_profile:JSON.parse(data.archive).purity_profile};
 const digest=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(text)))].map(x=>x.toString(16).padStart(2,'0')).join('');
 const decode=async(packet,aad)=>{const e=JSON.parse(packet),plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(e.iv),additionalData:aad(e)},key,bytes(e.ciphertext)));try{return JSON.parse(new TextDecoder().decode(plain));}finally{plain.fill(0);}};
 const recoveryMetadata=rows=>rows.map(row=>{const family=row.key.split('/')[0];if(family!=='future')throw Error('fixture needs an explicit known recovery-row expectation');return {key:row.key,kind:family,session_id:null,status:'unreviewed',reason:'unknown-record-kind'};});
 let measured={effects:0,signs:0};const verifier={...w};for(const name of Object.keys(verifier))if(/^(sign_|seal_)/.test(name)&&typeof verifier[name]==='function')verifier[name]=()=>{measured.signs++;throw Error('carrier history attempted signing');};
 const inspect=async(factory,type,cold,id,packet)=>{
  measured={effects:0,signs:0};const counts=measured,open=IDBFactory.prototype.open,transaction=IDBDatabase.prototype.transaction,locks=navigator.locks,request=locks.request,fetcher=fetch,send=WebSocket.prototype.send,database=type==='archive'?'purity-local-wallet-recovery-quarantine-v1':'purity-wallet-recovery-workspaces-v1';let handle,report,recovery_opens=0,opening_locks=0,reviewing=false;
  const deny=()=>{counts.effects++;throw Error('carrier history accessed active runtime');};
  IDBFactory.prototype.open=function(name,...args){if(!cold||name!==database)return deny();recovery_opens++;return open.call(this,name,...args);};
  IDBDatabase.prototype.transaction=function(names,mode,...rest){if(this.name!==database||mode!==undefined&&mode!=='readonly')return deny();return transaction.call(this,names,mode,...rest);};
  locks.request=function(name,...rest){if(!cold||reviewing||type!=='lineage'||name!=='Purity/WalletRecoveryLineage/'+id)return deny();opening_locks++;return request.call(this,name,...rest);};globalThis.fetch=deny;WebSocket.prototype.send=deny;
  try{handle=await factory();reviewing=true;try{report=type==='archive'?await handle.reviewArchiveHistory(verifier):await handle.reviewLineageHistory();}finally{IDBFactory.prototype.open=open;IDBDatabase.prototype.transaction=transaction;locks.request=request;}const unchanged=await handle.exportEncrypted()===packet;return {report,...counts,recovery_opens,opening_locks,...(type==='archive'?{archive_unchanged:unchanged}:{ciphertext_unchanged:unchanged})};}
  finally{IDBFactory.prototype.open=open;IDBDatabase.prototype.transaction=transaction;locks.request=request;globalThis.fetch=fetcher;WebSocket.prototype.send=send;handle?.close();}
 };
 let archive=prior?.archive;
 if(!archive){const e=JSON.parse(data.archive),base=await decode(data.archive,e=>encoder.encode(JSON.stringify(['Purity/LocalWalletRecoveryArchive/v1',e.wallet_id,e.bitcoin_profile,e.purity_profile]))),h=await R.import(data.settings,backup,unlock,data.archive,w),id=h.id,warm=await inspect(()=>h,'archive',false,id,data.archive),cold=await inspect(()=>R.open(id,data.settings,backup,unlock,verifier),'archive',true,id,data.archive);archive={warm,cold,archive_unchanged:warm.archive_unchanged&&cold.archive_unchanged,source_closed:input.sources_closed,expected:{...data.archive_expectation,wallet_id:e.wallet_id,archive_id:id,target_session_id:kind==='maker'?data.session:data.id,role,session_ids:base.session_rows.filter(r=>r.key.startsWith(e.wallet_id+'/')&&r.key.split('/').length===2).map(r=>r.key.slice(65)),session_rows:base.session_rows.map(r=>r.key),sdk_rows:base.sdk_rows.map(r=>r.key),required_families:data.archive_expectation?.required_families??[]}};}
 if(kind==='uncreated')for(const {report}of [archive.warm,archive.cold])if(report.archive_authenticated!==true||report.root_authenticated!==true||report.sdk_rows.length!==0||report.sessions.some(s=>s.origin_status!==null||s.sdk_namespace!==null||s.sdk_status!=='not-applicable'))throw Error('uncreated carrier has an SDK-created source');
 const assertSdkEmpty=async()=>{const sdk=await openBrowserJournalDatabase();try{const count=await new Promise((resolve,reject)=>{const tx=sdk.transaction('journals'),q=tx.objectStore('journals').count();tx.oncomplete=()=>resolve(q.result);tx.onabort=reject;});if(count!==0)throw Error('carrier target SDK is occupied');}finally{sdk.close();}};await assertSdkEmpty();
 const source=prior?await L.import(data.settings,backup,unlock,prior.packet,w):await W.import(data.settings,backup,unlock,data.packet,w),options={...(data.now===undefined?{}:{clock:()=>data.now}),approve:()=>true};let packet,current,pending_inventory_projection;
 try{let migrated;
  if(kind==='uncreated')current={};
  else if(kind==='maker'){
   let sourceFile;
   if(prior){
    const directory=await source.listOrderGroups(),entry=directory.groups.find(g=>g.parent_session_id===data.parent&&g.order_id===data.order);
    if(!entry||entry.status!=='candidate')throw Error('successor G source absent');
    sourceFile=entry.source_file_id;
    migrated=await source.migrateOrderGroup(sourceFile,data.parent,data.order,options);
   }else migrated=await source.migrateOrderGroup(data.parent,data.order,w,options);
   if(!migrated)throw Error('G migration rejected');
   current=Object.fromEntries(await Promise.all(migrated.group.swaps.map(async row=>[row.namespace,await row.swap.getRecoveryCheckpoint()])));
   if(data.pendingInventory){
    const expected=data.pendingInventory,transaction=IDBDatabase.prototype.transaction,fetcher=fetch,socket=WebSocket,send=socket.prototype.send;
    let effects=0,cold;
    const deny=()=>{effects++;throw Error('pending inventory cold read attempted a write or network operation');};
    IDBDatabase.prototype.transaction=function(stores,mode,...rest){
     if(mode!==undefined&&mode!=='readonly')return deny();
     return transaction.call(this,stores,mode,...rest);
    };
    globalThis.fetch=deny;
    globalThis.WebSocket=new Proxy(socket,{construct:deny});
    socket.prototype.send=deny;
    try{
     const live=await migrated.group.order.read();
     migrated.group.order.close();
     for(const row of migrated.group.swaps)row.swap.close();
     cold=prior?await source.openMigratedOrderGroup(sourceFile,data.parent,data.order):
      await source.openMigratedOrderGroup(data.parent,data.order,w);
     const reopened=await cold.group.order.read(),ledger=JSON.parse(reopened.ledger_json);
     const flags=['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized',
      'inventory_release_authorized','receipt_authorized','recovery_reactivated'];
     pending_inventory_projection={
      original_ledger:await digest(reopened.ledger_json)===expected.ledger_digest,
      cold_ledger_exact:reopened.ledger_json===live.ledger_json,
      revision_unchanged:reopened.revision===live.revision,
      reservation_unchanged:ledger.reserved_amount===expected.reserved_amount&&ledger.remaining_amount===expected.remaining_amount,
      no_authority:[migrated.group,cold.group].every(group=>group.recovery_only===true&&flags.every(flag=>group[flag]===false)),
      effects,
     };
    }finally{
     cold?.group.order.close();
     for(const row of cold?.group.swaps??[])row.swap.close();
     IDBDatabase.prototype.transaction=transaction;
     globalThis.fetch=fetcher;
     globalThis.WebSocket=socket;
     socket.prototype.send=send;
    }
   }
  }
  else{if(prior){const directory=await source.listTakerSessions(),entry=directory.sessions.find(s=>s.session_id===data.id);if(!entry||entry.status!=='candidate')throw Error('successor S source absent');migrated=await source.migrateTakerSession(entry.source_file_id,data.id,options);}else migrated=await source.migrateTakerSession(data.id,w,options);if(!migrated)throw Error('S migration rejected');const checkpoint=await migrated.swap.getRecoveryCheckpoint();current={[checkpoint.namespace]:checkpoint};}
  packet=prior?(carrier==='v3'?await source.exportBundle():await source.exportLineage()):(carrier==='v3'?await source.exportBundle(w):await source.exportLineage(w));
  if(kind==='uncreated')await assertSdkEmpty();
 }finally{source.close();}
 const source_closed=await source.exportEncrypted().then(()=>false,()=>true),rootId=await digest(packet),captures={...(prior?.captures??{}),[rootId]:current},nodes=new Map(),sources=new Map();let retained=[];
 const add=async(id,envelope,body,version,parents)=>{if(nodes.has(id))return;if(!captures[id])throw Error('node has no independently captured checkpoint');for(const row of body.source_workspaces){const decoded=await decode(row.value.workspace,workspaceAad);sources.set(row.key,recoveryMetadata(decoded.recovery_rows));}nodes.set(id,{lineage_id:id,source_workspace_id:envelope.source_workspace_id,backup_version:version,prior_backups:[...parents].sort(),source_workspaces:body.source_workspaces.map(r=>r.key),migration_rows:body.migration_rows.map(r=>r.key),order_groups:[...new Set(body.migration_rows.filter(r=>r.key.startsWith('order-migration/')).map(r=>r.key.split('/').slice(2).join('/')))].sort(),taker_sessions:[...new Set(body.migration_rows.filter(r=>r.key.startsWith('session-migration/')).map(r=>r.key.split('/')[3]))].sort(),sdk_keys:body.sdk_rows.map(r=>r.key),current_sdk_checkpoints:captures[id],current_order_revisions:Object.fromEntries(body.sdk_rows.filter(r=>r.key.startsWith('wallet-order:')).map(r=>[r.key,r.value.revision])),recovery_rows:recoveryMetadata(body.recovery_rows)});};
 const legacy=async text=>{const e=JSON.parse(text),body=await decode(text,lineageAad),id=await digest(text);for(const row of body.prior_backups)await legacy(row.value.backup);await add(id,e,body,e.format.split('-v').at(-1),body.prior_backups.map(r=>r.key.slice(8)));};
 if(carrier==='legacy')await legacy(packet);
 else{const h=await RecoveryBundle.open(packet,backup,pins);try{const inventory=h.getFileInventory();retained=[...inventory.prior_bundles.map(p=>'lineage/'+p.file_id),...JSON.parse(packet).frames.map(f=>'bundle-frame/'+f.id)];const visit=async file=>{const v=h.readSnapshot(file);for(const row of v.legacy_backups)await legacy(row.value.backup);for(const p of v.prior_bundles)await visit(p.file_id);await add(file,v,{...v,prior_backups:v.legacy_backups},'3',[...v.legacy_backups.map(r=>r.key.slice(8)),...v.prior_bundles.map(p=>p.file_id)]);};await visit(h.id);}finally{h.close();}}
 const handle=await L.import(data.settings,backup,unlock,packet,verifier);if(handle.id!==rootId)throw Error('packet digest identity mismatch');const expected={lineage_id:rootId,workspace_ids:[...sources.keys()].sort(),nodes:[...nodes.values()],source_recovery_rows:Object.fromEntries(sources),retained_bundle_frame_rows:retained},warm=await inspect(()=>handle,'lineage',false,rootId,packet),cold=await inspect(()=>L.open(rootId,data.settings,backup,unlock,verifier),'lineage',true,rootId,packet);if(kind==='uncreated')await assertSdkEmpty();backup.fill(0);unlock.fill(0);return {proof:{archive,warm,cold,expected,source_closed,...(pending_inventory_projection?{pending_inventory_projection}:{})},packet,captures,fresh_sdk_empty:true,...(kind==='uncreated'?{sdk_still_empty:true}:{})};
}

export async function reviewNativeLineageFixture(sourcePage,browser,data,kind,carrier,role){
 const sources_closed=await sourcePage.evaluate(async()=>await makerAccept.maker.getPublic().then(()=>false,()=>true)&&await makerAccept.taker.getPublic().then(()=>false,()=>true));if(sources_closed!==true)throw Error('original lineage source still open');
 let context=await browser.newContext(),first;
 try{const page=await context.newPage();await loadTradingPage(page);first=await page.evaluate(captureStage,{data,kind,carrier,role,sources_closed});verifyLineageArchiveHistory(first.proof);}finally{await context.close();}
 context=await browser.newContext();
 try{const page=await context.newPage();await loadTradingPage(page);const second=await page.evaluate(captureStage,{data,kind,carrier,role,prior:{packet:first.packet,captures:first.captures,archive:first.proof.archive}});verifyLineageArchiveHistory(second.proof);return {initial:first.proof,successor:second.proof,initial_context_closed:true,initial_fresh_sdk_empty:first.fresh_sdk_empty,successor_fresh_sdk_empty:second.fresh_sdk_empty};}finally{await context.close();}
}

export async function prepareOwnedLineageArchiveHistory(sourcePage,archive,{preserveUncreated=false}={}){
 if(preserveUncreated){
  verifyArchiveEnvelopeHistory(archive);
  for(const {report}of [archive.warm,archive.cold])if(report.sdk_rows.length!==0||report.sessions.some(s=>s.origin_status!==null||s.sdk_namespace!==null||s.sdk_status!=='not-applicable'))throw Error('owned source is not an uncreated SDK archive');
 }
 const data=await sourcePage.evaluate(async({expected,preserveUncreated})=>{
  const f=window.completeOwnedArchiveFixture;
  if(!f||f.source_closed!==true||!document.getElementById('wallet-status').textContent.includes('Wallet locked'))throw Error('original owned archive source still open');
  if(f.expected.wallet_id!==expected.wallet_id||f.expected.target_session_id!==expected.target_session_id)throw Error('owned lineage archive identity mismatch');
  const {BrowserWalletRecoveryArchive:R,BrowserWalletRecoveryWorkspace:W}=await import('/dist/local-wallet.js');
  const source=await R.open(expected.archive_id,f.settings,f.backup,f.unlock,f.w);let packet;
  try{if(await source.exportEncrypted()!==f.archive)throw Error('owned lineage archive identity mismatch');packet=await source.exportWorkspace();}finally{source.close();}
  const archive_closed=await source.exportEncrypted().then(()=>false,()=>true),workspace=await W.import(f.settings,f.backup,f.unlock,packet,f.w);let group;
  try{if(!preserveUncreated){const g=await workspace.listOrderGroups(f.w),t=await workspace.listTakerSessions(f.w);const groups=g.groups.filter(v=>v.session_ids.includes(expected.target_session_id)),sessions=t.sessions.filter(v=>v.session_id===expected.target_session_id);if(groups.length+sessions.length!==1)throw Error('owned source has no unique created lineage route');group=groups[0];}}finally{workspace.close();}
  const workspace_closed=await workspace.exportEncrypted().then(()=>false,()=>true);
  return {settings:f.settings,archive:f.archive,packet,backup_bytes:Array.from(f.backup),unlock_bytes:Array.from(f.unlock),archive_expectation:expected,sources_closed:archive_closed&&workspace_closed,kind:preserveUncreated?'uncreated':group?'maker':'taker',parent:group?.parent_session_id,order:group?.order_id,session:expected.target_session_id,id:expected.target_session_id,role:expected.role};
 },{expected:archive.expected,preserveUncreated});
 if(data.sources_closed!==true)throw Error('original owned archive source still open');
 return data;
}

export async function reviewPreparedLineageArchiveHistory(browser,data,carrier){
 if(data.sources_closed!==true)throw Error('original owned archive source still open');
 const verifyPending=proof=>{
  if(!data.pendingInventory)return;
  const result=proof.pending_inventory_projection;
  if(!result||result.effects!==0||!result.original_ledger||!result.cold_ledger_exact||
   !result.revision_unchanged||!result.reservation_unchanged||!result.no_authority)
   throw Error('recovered inventory projection differs from the original ledger or cold read');
 };
 let context,first;
 try{
  context=await browser.newContext();
  try{const page=await context.newPage();await loadTradingPage(page);first=await page.evaluate(captureStage,{data,kind:data.kind,carrier,role:data.role,sources_closed:true});verifyLineageArchiveHistory(first.proof);verifyPending(first.proof);}finally{await context.close();}
  context=await browser.newContext();
  try{const page=await context.newPage();await loadTradingPage(page);const second=await page.evaluate(captureStage,{data,kind:data.kind,carrier,role:data.role,prior:{packet:first.packet,captures:first.captures,archive:first.proof.archive}});verifyLineageArchiveHistory(second.proof);verifyPending(second.proof);return {kind:data.kind,initial:first.proof,successor:second.proof,initial_context_closed:true,initial_fresh_sdk_empty:first.fresh_sdk_empty,successor_fresh_sdk_empty:second.fresh_sdk_empty,...(data.kind==='uncreated'?{initial_sdk_still_empty:first.sdk_still_empty,successor_sdk_still_empty:second.sdk_still_empty}:{})};}finally{await context.close();}
 }finally{data.backup_bytes.fill(0);data.unlock_bytes.fill(0);}
}

export async function reviewOwnedLineageArchiveHistory(sourcePage,browser,archive,carrier,options){
 const data=await prepareOwnedLineageArchiveHistory(sourcePage,archive,options);
 return reviewPreparedLineageArchiveHistory(browser,data,carrier);
}

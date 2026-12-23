import {loadTradingPage} from './browser-load-navigation.mjs';

export async function reviewFreshRecoveryCarriers(browser,baseURL,carriers,fixture){
 const cold=[];
 for(const carrier of carriers){
  const fresh=await browser.newContext({baseURL,storageState:{cookies:[],origins:[]}});
  let failed=false;
  try{
   const target=await fresh.newPage();
   await target.route('**/dist/trading.js',route=>route.abort());
   await loadTradingPage(target,baseURL);
   if(carrier.ancestors){
    const {packet,ancestors:{v1,v2},...metadata}=carrier;
    const input=await target.evaluateHandle(value=>value,{...fixture,carrier:{...metadata,packet:'',ancestors:{
     v1:{id:v1.id,packet:''},v2:{id:v2.id,packet:''},
    }}});
    let readFailed=false;
    try{
     // Keep each automation message below the browser pipe limit while preserving the full strings.
     const chunkSize=1024*1024;
     for(const [source,text] of [['root',packet],['v1',v1.packet],['v2',v2.packet]]){
      for(let offset=0;offset<text.length;offset+=chunkSize){
       await input.evaluate((value,{source,chunk})=>{
        const file=source==='root'?value.carrier:value.carrier.ancestors[source];
        file.packet+=chunk;
       },{source,chunk:text.slice(offset,offset+chunkSize)});
      }
     }
     cold.push(await target.evaluate(readFreshArchiveHistory,input));
    }catch(error){readFailed=true;throw error;}
    finally{try{await input.dispose();}catch(error){if(!readFailed)throw error;}}
   }else{
    cold.push(await target.evaluate(readFreshArchiveHistory,{...fixture,carrier}));
   }
  }catch(error){failed=true;throw error;}
  finally{try{await fresh.close();}catch(error){if(!failed)throw error;}}
 }
 return cold;
}

async function readFreshArchiveHistory({settings,walletId,sessionId,archiveId,workspaceId,carrier,nonce,rowKey,orphan,receiptKind,backupBytes,unlockBytes,inventory,funding,control,missingSdk}){
 const w=await import('/wasm/purity_wasm.js');
 await w.default();
 const {BrowserWalletRecoveryArchive:Archive,BrowserWalletRecoveryWorkspace:Workspace,BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
 const {canonicalJson}=await import('/dist/canonical.js');

 const {kind,packet,id,version}=carrier;
 const database=kind==='archive'?'purity-local-wallet-recovery-quarantine-v1':'purity-wallet-recovery-workspaces-v1';
 const Type=kind==='archive'?Archive:kind==='workspace'?Workspace:Lineage;
 const backup=Uint8Array.from(backupBytes),unlock=Uint8Array.from(unlockBytes);
 const fresh=(await indexedDB.databases()).length===0&&localStorage.length===0&&sessionStorage.length===0;
 if(!fresh)throw Error('fresh recovery context contains prior state');
 const open=IDBFactory.prototype.open,transaction=IDBDatabase.prototype.transaction,fetcher=fetch,socket=WebSocket,send=socket.prototype.send;
 let effects=0,importing=true,handle;
 const deny=()=>{effects++;throw Error('fresh recovery attempted a runtime side effect');};
 const verifier={...w};
 for(const name of Object.keys(verifier))if(/^(sign_|seal_)/.test(name)&&typeof verifier[name]==='function')verifier[name]=deny;
 IDBFactory.prototype.open=function(name,...args){
  if(name!==database)return deny();
  return open.call(this,name,...args);
 };
 IDBDatabase.prototype.transaction=function(stores,mode,...args){
  if(this.name!==database||mode!==undefined&&mode!=='readonly'&&(!importing||mode!=='readwrite'))return deny();
  return transaction.call(this,stores,mode,...args);
 };
 globalThis.fetch=deny;
 globalThis.WebSocket=new Proxy(socket,{construct:deny});
 socket.prototype.send=deny;
 try{
  const imported=await Type.import(settings,backup,unlock,packet,verifier,{expected_digest:id});
  imported.close();
  importing=false;
  const closed=await imported.exportEncrypted().then(()=>false,()=>true);
  handle=await Type.open(id,settings,backup,unlock,verifier);
  const exact_bytes=await handle.exportEncrypted()===packet;
  const report=kind==='archive'?await handle.reviewArchiveHistory(verifier):kind==='workspace'?
   await handle.reviewWorkspaceHistory(verifier):await handle.reviewLineageHistory();
  const histories=[];
  let carrierIdentity=true,predecessorExact=true,ancestorsExact;
  if(version){
   const workspace=report.source_workspaces.find(row=>row.workspace_id===workspaceId)?.history;
   const root=report.nodes.find(row=>row.lineage_id===id);
   carrierIdentity=JSON.parse(packet).format===carrier.format&&report.lineage_id===id&&report.archive_id===archiveId&&
    report.wallet_id===walletId&&report.container_authenticated===true&&root?.container_authenticated===true&&
    root.source_workspace_id===workspaceId&&root.backup_version===version;
   histories.push(workspace,root.history);
   if(carrier.ancestors){
    const {v1,v2}=carrier.ancestors;
    const priorV1=report.nodes.find(node=>node.lineage_id===v1.id);
    const priorV2=report.nodes.find(node=>node.lineage_id===v2.id);
    carrierIdentity=carrierIdentity&&version==='3'&&report.nodes.length===3&&
     priorV1?.container_authenticated===true&&priorV1.source_workspace_id===workspaceId&&priorV1.backup_version==='1'&&
     priorV1.prior_backups.length===0&&priorV2?.container_authenticated===true&&priorV2.source_workspace_id===workspaceId&&
     priorV2.backup_version==='2'&&JSON.stringify(priorV2.prior_backups)===JSON.stringify([v1.id])&&
     JSON.stringify(root.prior_backups)===JSON.stringify([v1.id,v2.id].sort());
    histories.push(priorV2.history,priorV1.history);
    const {RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js');
    const bundle=await RecoveryBundle.open(packet,backup,settings);
    try{ancestorsExact=bundle.readLegacyFile(v2.id)===v2.packet&&bundle.readLegacyFile(v1.id)===v1.packet;}
    finally{bundle.close();}
   }
   if(carrier.prior){
    const prior=report.nodes.find(node=>node.lineage_id===carrier.prior.id);
    carrierIdentity=carrierIdentity&&report.nodes.length===2&&prior?.container_authenticated===true&&
     prior.source_workspace_id===workspaceId&&prior.backup_version==='1';
    histories.push(prior.history);
    if(version==='3'){
     const {RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js');
     const bundle=await RecoveryBundle.open(packet,backup,settings);
     try{predecessorExact=bundle.readLegacyFile(carrier.prior.id)===carrier.prior.packet;}
     finally{bundle.close();}
    }else{
     const {lineageAad}=await import('/dist/wallet-recovery-lineage.js');
     const envelope=JSON.parse(packet),bytes=text=>Uint8Array.from(text.match(/../g),value=>parseInt(value,16));
     const key=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['decrypt']);
     const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(envelope.iv),
      additionalData:lineageAad(envelope)},key,bytes(envelope.ciphertext)));
     try{
      const entries=JSON.parse(new TextDecoder().decode(plain)).prior_backups;
      predecessorExact=version==='2'&&entries.length===1&&entries[0].key==='lineage/'+carrier.prior.id&&
       entries[0].value.id===carrier.prior.id&&entries[0].value.backup===carrier.prior.packet;
     }finally{plain.fill(0);}
    }
   }
  }else if(kind==='workspace'){
   carrierIdentity=report.workspace_id===workspaceId;
   histories.push(report);
  }
  const archives=histories.length?histories.map(r=>r.original_archive):[report];
  const identity=carrierIdentity&&histories.every(r=>r.archive_id===archiveId&&r.wallet_id===walletId&&
   r.workspace_authenticated===true&&r.root_authenticated===true)&&archives.every(r=>
   r.archive_id===archiveId&&r.wallet_id===walletId&&r.archive_authenticated===true&&r.root_authenticated===true);
  const flags=['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized',
   'broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'];
  const no_authority=[report,...histories,...archives].every(r=>r.recovery_only===true&&flags.every(flag=>r[flag]===false));
  const rows=archives.map(r=>{
   const session=r.sessions.find(s=>s.session_id===sessionId);
   if(missingSdk){
    const sdk=r.sdk_rows.find(row=>row.key===missingSdk.namespace);
    const unknown=r.session_rows.find(row=>row.key===missingSdk.unknown);
    const orphan=r.session_rows.find(row=>row.key===missingSdk.orphan);
    return {
     missing_original:session?.sdk_namespace===missingSdk.namespace&&session.sdk_status==='missing'&&
      session.sdk_outbox_total===null&&session.sdk_outbox_pending===null&&sdk?.session_id===sessionId&&
      sdk.status==='missing'&&sdk.checkpoint===null&&sdk.funding_released===null&&
      sdk.secret_exposure_possible===null&&sdk.settled===null&&r.unreviewed_sdk_rows.includes(missingSdk.namespace),
     unknown:unknown?.session_id===missingSdk.unknownSession&&unknown.status==='unreviewed'&&
      unknown.reason==='unknown-record-kind'&&r.unreviewed_session_rows.includes(missingSdk.unknown),
     orphan:orphan?.session_id===missingSdk.orphanSession&&orphan.status==='orphan'&&
      orphan.reason==='missing-session'&&r.orphan_session_rows.includes(missingSdk.orphan),
    };
   }
   if(control){
    const history=session?.control_recovery_history,entry=history?.records[0];
    return {
     pending:history?.sdk_history_present===true&&history.records.length===1&&entry.status===control.status&&
      entry.sdk_found===control.sdkFound&&entry.reconcile_required===(control.status==='commit-intent'&&control.sdkFound)&&
      entry.unresolved===true,
     exact_identity:entry?.nonce===control.nonce&&entry.context===control.context&&entry.sdk_revision===control.sdkRevision,
     authenticated:r.session_rows.some(row=>row.key===rowKey&&row.session_id===sessionId&&
      row.kind==='control-recovery'&&row.status==='verified'&&row.record_status===control.status&&row.unresolved===true),
    };
   }
   if(funding){
    const send=session?.funds_history.disclosures.find(row=>row.nonce===funding.nonce);
    return {
     unknown:send?.operation==='BROADCAST_FUNDING'&&send.status==='completed'&&
      send.result_state==='unknown'&&send.unresolved===true&&session.funds_pending>0,
     exact_identity:send?.txid===funding.txid&&send.wtxid===funding.wtxid&&
      send.attempts===funding.attempts&&send.sdk_transaction_reference===true,
     authenticated:r.session_rows.some(row=>row.key==='funding-disclosure/'+walletId+'/'+sessionId+'/'+funding.nonce&&
      row.session_id===sessionId&&row.kind==='funding-disclosure'&&row.status==='verified'&&
      row.record_status==='completed'&&row.unresolved===true),
    };
   }
   if(inventory){
    const order=r.orders.find(row=>row.parent_session_id===inventory.parentSessionId);
    return {
     pending:session?.terminal_pending===inventory.pending&&session.terminal_history.inventory_resolution?.status==='prepared'&&
      session.terminal_history.inventory_resolution.unresolved===true,
     exact_history:canonicalJson(session?.terminal_history??null)===canonicalJson(inventory.terminalHistory),
     authenticated:r.session_rows.some(row=>row.key===inventory.resolutionKey&&row.session_id===inventory.parentSessionId&&
      row.kind==='inventory-resolution'&&row.status==='verified'),
     reservation:order?.inventory_pending===true&&order.reserved_amount===inventory.reserved&&order.remaining_amount===inventory.remaining,
    };
   }
   const intent=session?.terminal_history.receipts.find(row=>row.nonce===nonce);
   return {
    intent:intent?.kind===receiptKind&&intent.status==='intent'&&intent.unresolved===true&&
     intent.event_id===null&&session.terminal_pending===1,
    authenticated:r.session_rows.some(row=>row.key===rowKey&&row.session_id===sessionId&&
     row.kind==='receipt-signature'&&row.status==='verified'),
    unreviewed:r.unreviewed_session_rows.includes(orphan)&&r.session_rows.some(row=>row.key===orphan&&row.status==='unreviewed'),
   };
  });
  const missing_baselines=missingSdk?histories.map(r=>{
   const sdk=r.sdk_rows.find(row=>row.key===missingSdk.namespace);
   const session=r.sessions.find(row=>row.session_id===sessionId);
   return sdk?.session_id===sessionId&&sdk.status==='missing-baseline'&&sdk.reason==='missing-original-sdk'&&
    session?.sdk_status==='missing-baseline'&&session.sidecar_history===null&&
    r.unreviewed_sdk_rows.includes(missingSdk.namespace);
  }):undefined;
  const databases=await indexedDB.databases();
  const isolated=databases.length===1&&databases[0].name===database&&localStorage.length===0&&sessionStorage.length===0;
  return {kind,...(receiptKind===undefined?{}:{receipt_kind:receiptKind}),fresh,isolated,closed,exact_bytes,identity,no_authority,effects,
   ...(carrier.ancestors?{ancestors_exact:ancestorsExact}:{}),
   ...(control||missingSdk?{predecessor_exact:predecessorExact}:{}),
   ...(missingSdk?{missing_baselines}:{}),rows};
 }finally{
  handle?.close();
  backup.fill(0);
  unlock.fill(0);
  IDBFactory.prototype.open=open;
  IDBDatabase.prototype.transaction=transaction;
  globalThis.fetch=fetcher;
  globalThis.WebSocket=socket;
  socket.prototype.send=send;
 }
}

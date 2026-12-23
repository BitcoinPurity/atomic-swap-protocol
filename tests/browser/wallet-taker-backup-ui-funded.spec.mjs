import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';import {archivedPublicSpendSources} from '../helpers/archive-observation.mjs';import {fundedWorkspaceTakerSource} from '../helpers/workspace-taker.mjs';import {configureBackupUI,uploadBackupUI,approveBackupUI,waitBackupUIOperation} from '../helpers/wallet-backup-ui.mjs';
async function restoreFundedTakerLineage(browser,baseURL,data,input){
 const context=await browser.newContext({baseURL,storageState:{cookies:[],origins:[]}});
 try{
  const page=await context.newPage();
  await page.route('**/dist/trading.js',route=>route.abort());
  await loadTradingPage(page,baseURL);
  const {settings,unlock,id,digest}=data;
  return await page.evaluate(async({settings,unlock,id,digest,input})=>{
   const w=await import('/wasm/purity_wasm.js');
   await w.default();
   const {BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
   const {RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js');
   const {canonicalJson}=await import('/dist/canonical.js');
   const backup=new Uint8Array(32).fill(87);
   const key=Uint8Array.from(unlock.match(/../g),x=>parseInt(x,16));
   const fresh=(await indexedDB.databases()).length===0&&localStorage.length===0&&sessionStorage.length===0;
   const fetcher=fetch,socket=WebSocket,transaction=IDBDatabase.prototype.transaction;
   let network=0,signs=0,writes=0,approvals=0,handle,bundle;
   const deny=()=>{network++;throw Error('lineage recovery cannot access the network');};
   globalThis.fetch=deny;
   globalThis.WebSocket=new Proxy(socket,{construct:deny});
   const verifier={...w};
   for(const name of ['sign_wallet_swap_funding','sign_wallet_swap_spend','sign_wallet_funding_fee'])
    verifier[name]=()=>{signs++;throw Error('lineage recovery cannot sign a spend');};
   try{
    if(!fresh)throw Error('lineage recovery requires a blank profile');
    handle=await Lineage.import(settings,backup,key,input.packet,verifier);
    const file=handle.id,version=(await handle.getSummary()).backup_version;
    const candidate=(await handle.listTakerSessions()).sessions.find(row=>row.session_id===id);
    if(candidate?.status!=='candidate'||candidate.source_file_id!==input.source)
     throw Error('lineage selected a different taker or source');
    const view=await handle.reviewTakerSession(input.source,id);
    const migrated=await handle.migrateTakerSession(input.source,id,{approve:request=>{
     if(request.file_id!==file||request.session_id!==id||request.wallet_id!==candidate.wallet_id)
      throw Error('approval belongs to a different lineage or taker');
     approvals++;
     return true;
    }});
    const saved=await migrated.swap.withWriter(async writer=>(await writer.read()).snapshot);
    const normal=structuredClone(saved);
    normal.state.recovery_only=true;
    delete normal.private_material.recovery_origin;
    delete normal.private_material.recovery_registrations;
    const currentDigest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(normal))))]
     .map(x=>x.toString(16).padStart(2,'0')).join('');
    const checkpoint=await migrated.swap.getRecoveryCheckpoint();
    const successor=input.previous?null:await handle.exportBundle();
    if(input.previous)bundle=await RecoveryBundle.open(input.packet,backup,settings);
    const predecessorExact=!bundle||bundle.readLegacyFile(input.source)===input.previous;
    handle.close();
    IDBDatabase.prototype.transaction=function(stores,mode,...args){
     if(mode!==undefined&&mode!=='readonly'){writes++;throw Error('cold recovery attempted to write');}
     return transaction.call(this,stores,mode,...args);
    };
    handle=await Lineage.open(file,settings,backup,key,verifier);
    const cold=await handle.openMigratedTakerSession(input.source,id);
    const coldSame=canonicalJson(await cold.swap.getRecoveryCheckpoint())===canonicalJson(checkpoint);
    const flags=['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized',
     'inventory_release_authorized','receipt_authorized','recovery_reactivated'];
    const noAuthority=[migrated.report,cold.report].every(report=>flags.every(flag=>report[flag]===false));
    return {file,successor,proof:{
     fresh,version,exact:currentDigest===digest,role:saved.state.role,funded:saved.state.funding_released,
     exposure:saved.state.secret_exposure_possible,known:!!(saved.private_material.observed_secret||saved.private_material.observed_mempool_preimage),
     sourceExact:view.source_file_id===input.source&&canonicalJson(view.validated_migration_ids)===canonicalJson(input.path),
     migrated:migrated.report.status==='completed',cold:cold.report.status==='completed',coldSame,noAuthority,
     isolated:saved.state.recovery_only===true,predecessorExact,packetExact:await handle.exportEncrypted()===input.packet,
     network,signs,writes,approvals,
    }};
   }finally{
    handle?.close();
    bundle?.close();
    backup.fill(0);
    key.fill(0);
    globalThis.fetch=fetcher;
    globalThis.WebSocket=socket;
    IDBDatabase.prototype.transaction=transaction;
   }
  },{settings,unlock,id,digest,input});
 }finally{await context.close();}
}
for(const side of ['SELL','BUY'])for(const party of ['maker','taker'])test(`actual funded taker ${side} ${party} UI preserves the complete funded state and public secret without network authority`,async({page,context,browser,baseURL},testInfo)=>{test.setTimeout(360000);const service=await walletWatchServers();try{let original;await archivedPublicSpendSources(page,context,service,side,party,f=>original=f);let data;await original.hold(async()=>{data=await fundedWorkspaceTakerSource(original.pages.taker,original.parties.taker);});const target=await browser.newContext();try{const p=await target.newPage();await configureBackupUI(p,data.settings);await uploadBackupUI(p,{...data,backup_hex:'57'.repeat(32)});await p.evaluate(()=>{window.takerNetwork=0;window.restoreTakerNetwork=fetch;globalThis.fetch=()=>{window.takerNetwork++;throw Error('isolated recovery cannot query chains');};});await p.locator('#backup-restore-taker').selectOption({index:1});await p.locator('#backup-restore-taker-review').click();await waitBackupUIOperation(p,'taker-review');await expect(p.locator('#backup-restore-status')).toContainText('Selected taker source review complete');await p.locator('#backup-restore-taker-migrate').click();await approveBackupUI(p,'Queued recovery of selected single session','taker-migrate');await expect(p.locator('#backup-restore-status')).toContainText('Taker session recovered in isolation');const id=await p.locator('#backup-restore-id').inputValue();await p.locator('#backup-restore-taker-cold').click();await waitBackupUIOperation(p,'taker-cold');await expect(p.locator('#backup-restore-status')).toContainText('Taker cold-reopen review complete');const report=JSON.parse(await p.locator('#backup-restore-result').textContent());for(const key of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])expect(report[key],key).toBe(false);await expect(p.locator('#wallet-status')).toContainText('Wallet locked');await p.evaluate(()=>{globalThis.fetch=window.restoreTakerNetwork;});const r=await p.evaluate(async({data,id})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserWalletRecoveryWorkspace:W}=await import('/dist/local-wallet.js'),{canonicalJson}=await import('/dist/canonical.js'),unlock=Uint8Array.from(data.unlock.match(/../g),x=>parseInt(x,16)),h=await W.open(id,data.settings,new Uint8Array(32).fill(87),unlock,w);try{const result=await h.openMigratedTakerSession(data.id,w),s=await result.swap.withWriter(async wr=>(await wr.read()).snapshot),normal=structuredClone(s);normal.state.recovery_only=true;delete normal.private_material.recovery_origin;delete normal.private_material.recovery_registrations;const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(normal))))].map(x=>x.toString(16).padStart(2,'0')).join('');return {packet:await h.exportLineage(w),exact:digest===data.digest,funded:s.state.funding_released,role:s.state.role,exposure:s.state.secret_exposure_possible,known:!!(s.private_material.observed_secret||s.private_material.observed_mempool_preimage),network:window.takerNetwork};}finally{h.close();unlock.fill(0);}}, {data,id});const {packet,...workspace}=r;
 expect(workspace).toEqual({exact:true,funded:true,role:data.role,exposure:data.exposure,known:data.known,network:0});
 expect(JSON.parse(packet).format).toBe('purity-wallet-recovery-lineage-v2');
 const expected={fresh:true,exact:true,role:data.role,funded:true,exposure:data.exposure,known:data.known,
  sourceExact:true,migrated:true,cold:true,coldSame:true,noAuthority:true,isolated:true,predecessorExact:true,packetExact:true,
  network:0,signs:0,writes:0,approvals:1};
 const legacy=await restoreFundedTakerLineage(browser,baseURL,data,{packet,source:id,path:[id]});
 expect(legacy.proof).toEqual({...expected,version:'2'});
 const successor=await restoreFundedTakerLineage(browser,baseURL,data,{
  packet:legacy.successor,source:legacy.file,path:[id,legacy.file],previous:packet,
 });
 expect(successor.proof).toEqual({...expected,version:'3'});
 await testInfo.attach('funded-taker-v2-and-v3-cold',{body:JSON.stringify({side,initiator:party,legacy:legacy.proof,successor:successor.proof}),
  contentType:'application/json'});}finally{await target.close();}}finally{service.close();}});

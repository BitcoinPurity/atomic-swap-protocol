import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';import {archivedPublicSpendSources} from '../helpers/archive-observation.mjs';import {fundedWorkspaceOrderSource} from '../helpers/workspace-funded-order.mjs';import {fundedWorkspaceTakerSource} from '../helpers/workspace-taker.mjs';
for(const kind of ['maker','taker'])test(`whole ${kind} funded wallet retains public knowledge and frozen obligations through actual new-device installation`,async({page,context,browser})=>{test.setTimeout(600000);const service=await walletWatchServers();let first,second,third,fourth,original;try{await archivedPublicSpendSources(page,context,service,'SELL','maker',f=>{original=f;});let source,originalSessions;
 await original.hold(async()=>{
  const actor=original.parties[kind],sourcePage=original.pages[kind];
  source=kind==='maker'?await fundedWorkspaceOrderSource(sourcePage,actor,true):await fundedWorkspaceTakerSource(sourcePage,actor);
  originalSessions=await sourcePage.evaluate(async({actor,settings})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();
   const {BrowserLocalWallet:Wallet}=await import('/dist/local-wallet.js');
   const unlock=Uint8Array.from(actor.unlock.match(/../g),value=>parseInt(value,16));
   let wallet;
   try{
    wallet=await Wallet.open(actor.id,settings,unlock,w);
    return (await wallet.listSessions()).map(({session_id,role,maker_origin})=>({session_id,role,maker_origin:maker_origin??null})).sort((a,b)=>a.session_id.localeCompare(b.session_id));
   }finally{wallet?.close();unlock.fill(0);}
  },{actor,settings:source.settings});
  source.wallet_id=actor.id;
 });first=await browser.newContext();second=await browser.newContext();const p=await first.newPage();await loadTradingPage(p);const data=await p.evaluate(async({d,kind})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),unlock=Uint8Array.from(d.unlock.match(/../g),x=>parseInt(x,16)),backup=new Uint8Array(32).fill(kind==='maker'?84:87),h=await m.BrowserWalletRecoveryWorkspace.import(d.settings,backup,unlock,d.packet,w);try{if(kind==='maker')await h.migrateOrderGroup(d.parent,d.order,w,{approve:()=>true});else await h.migrateTakerSession(d.id,w,{approve:()=>true});return {...d,file:h.id,bundle:await h.exportBundle(w)};}finally{h.close();unlock.fill(0);backup.fill(0);}},{d:source,kind});const q=await second.newPage();await loadTradingPage(q);const r=await q.evaluate(async({d,kind})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),{canonicalJson}=await import('/dist/canonical.js'),unlock=Uint8Array.from(d.unlock.match(/../g),x=>parseInt(x,16)),backup=new Uint8Array(32).fill(kind==='maker'?84:87),h=await m.BrowserWalletRecoveryLineage.import(d.settings,backup,unlock,d.bundle,w);let view;try{const target=kind==='maker'?await h.migrateOrderGroup(d.file,d.parent,d.order,{approve:()=>true}):await h.migrateTakerSession(d.file,d.id,{approve:()=>true}),swap=kind==='maker'?target.group.swaps[0].swap:target.swap,snapshot=await swap.withWriter(async writer=>(await writer.read()).snapshot),normalized=structuredClone(snapshot);normalized.state.recovery_only=true;delete normalized.private_material.recovery_origin;delete normalized.private_material.recovery_registrations;const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(normalized))))].map(n=>n.toString(16).padStart(2,'0')).join(''),before=canonicalJson(await swap.getRecoveryCheckpoint()),installed=await h.installWallet({approve:()=>true}),cold=await h.openWalletInstallation(),same=before===canonicalJson(await swap.getRecoveryCheckpoint());view=await m.BrowserLocalWallet.openRecovered(installed.wallet_id,d.settings,unlock,w);return {exact:digest===(d.normalized_digest??d.digest),funded:snapshot.state.funding_released,exposed:snapshot.state.secret_exposure_possible,known:!!(snapshot.private_material.observed_secret||snapshot.private_material.observed_mempool_preimage),role:snapshot.state.role,isolated:snapshot.state.recovery_only,status:installed.status,cold:cold.status,same,exact_wallet:installed.wallet_id===d.wallet_id,sessionBindings:(await view.listSessions()).map(({session_id,role,maker_origin})=>({session_id,role,maker_origin:maker_origin??null})).sort((a,b)=>a.session_id.localeCompare(b.session_id)),authority:installed.funds_authorized,installedSource:h.id,successor:await h.exportBundle()};}finally{view?.close();h.close();unlock.fill(0);backup.fill(0);}},{d:data,kind});expect(r).toMatchObject({exact:true,funded:true,known:true,role:kind==='maker'?'Initiator':'Participant',isolated:true,status:'completed',cold:'completed',same:true,authority:false});expect(r.exposed).toBe(kind==='maker');expect(r.exact_wallet).toBe(true);expect(originalSessions).toHaveLength(kind==='maker'?2:1);expect(r.sessionBindings).toEqual(originalSessions);await test.info().attach('funded-install-session-bindings',{body:JSON.stringify({kind,exact_wallet:true,exact_sessions:true,session_count:originalSessions.length}),contentType:'application/json'});
 third=await browser.newContext();
 const successorPage=await third.newPage();
 await loadTradingPage(successorPage);
 const registration=await successorPage.evaluate(async({data,kind,installedSource,successor})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
  const unlock=Uint8Array.from(data.unlock.match(/../g),value=>parseInt(value,16));
  const backup=new Uint8Array(32).fill(kind==='maker'?84:87);
  let lineage;
  try{
   lineage=await Lineage.import(data.settings,backup,unlock,successor,w);
   const review=await lineage.reviewLineageHistory();
   const original=review.nodes.find(node=>node.lineage_id===installedSource);
   const current=review.nodes.find(node=>node.lineage_id===lineage.id);
   const install=current.history.recovery_rows.find(row=>row.kind==='wallet-install'&&row.source_id===installedSource);
   const migration=current.migration_rows.find(row=>row.source_id===installedSource&&row.kind===(kind==='maker'?'order-migration':'session-migration'));
   const observed={
    prior_present:!!original,
    earlier_graph:original?.migration_graph_validated===true&&original.migration_completed===true,
    current_migration: migration?.status??null,
    current_migration_proven:migration?.source_chain_validated===true,
    install:install&&{status:install.install_status,source_manifests:install.source_manifests_validated,
     sdk_history:install.sdk_baseline_history_validated,source_graph:install.source_graph_verified,reason:install.reason},
    permissions:[review.funds_authorized,review.signing_authorized,review.broadcast_authorized,
     review.secret_exposure_authorized,review.inventory_release_authorized,review.receipt_authorized,review.recovery_reactivated],
    packet_exact:await lineage.exportEncrypted()===successor,
   };
   const options={approve:()=>true};
   let migrationAfterInstall;
   if(kind==='maker'){
    const group=(await lineage.listOrderGroups()).groups.find(row=>row.parent_session_id===data.parent&&row.order_id===data.order);
    migrationAfterInstall=await lineage.migrateOrderGroup(group.source_file_id,data.parent,data.order,options);
   }else{
    const session=(await lineage.listTakerSessions()).sessions.find(row=>row.session_id===data.id);
    migrationAfterInstall=await lineage.migrateTakerSession(session.source_file_id,data.id,options);
   }
   const installationAfterMigration=await lineage.installWallet(options);
   return {
    observed,containingNode:lineage.id,descendant:await lineage.exportBundle(),
    migrationCompleted:migrationAfterInstall?.report.status==='completed',
    installationCompleted:installationAfterMigration?.status==='completed',
   };
  }finally{lineage?.close();unlock.fill(0);backup.fill(0);}
 },{data,kind,installedSource:r.installedSource,successor:r.successor});
 await test.info().attach('installed-registration-qualification',{body:JSON.stringify(registration.observed),contentType:'application/json'});
 expect(registration.observed).toEqual({
  prior_present:true,earlier_graph:true,current_migration:'verified',current_migration_proven:true,
  install:{status:'completed',source_manifests:true,sdk_history:true,source_graph:true,reason:null},
  permissions:Array(7).fill(false),packet_exact:true,
 });

 expect(registration.migrationCompleted).toBe(true);
 expect(registration.installationCompleted).toBe(true);
 fourth=await browser.newContext();
 const descendantPage=await fourth.newPage();
 await loadTradingPage(descendantPage);
 const descendant=await descendantPage.evaluate(async ({data,kind,installedSource,containingNode,descendant})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
  const unlock=Uint8Array.from(data.unlock.match(/../g),value=>parseInt(value,16));
  const backup=new Uint8Array(32).fill(kind==='maker'?84:87);
  let lineage;
  try{
   lineage=await Lineage.import(data.settings,backup,unlock,descendant,w);
   const review=await lineage.reviewLineageHistory();
   const previous=review.nodes.find(node=>node.lineage_id===containingNode);
   const current=review.nodes.find(node=>node.lineage_id===lineage.id);
   const install=node=>node.history.recovery_rows.find(row=>row.kind==='wallet-install'&&row.source_id===installedSource);
   const laterMigration=current.migration_rows.find(row=>row.source_id===containingNode&&row.kind===(kind==='maker'?'order-migration':'session-migration'));
   return {
    later_migration:laterMigration?.source_chain_validated===true,
    previous_graph:install(previous)?.source_graph_verified===true,
    descendant_install:install(current)&&{status:install(current).install_status,source_graph:install(current).source_graph_verified,reason:install(current).reason},
    packet_exact:await lineage.exportEncrypted()===descendant,
    permissions:[review.funds_authorized,review.signing_authorized,review.broadcast_authorized,
     review.secret_exposure_authorized,review.inventory_release_authorized,review.receipt_authorized,review.recovery_reactivated],
   };
  }finally{lineage?.close();unlock.fill(0);backup.fill(0);}
 },{data,kind,installedSource:r.installedSource,containingNode:registration.containingNode,descendant:registration.descendant});
 await test.info().attach('installed-registration-descendant',{body:JSON.stringify(descendant),contentType:'application/json'});
 expect(descendant).toEqual({
  later_migration:true,previous_graph:true,descendant_install:{status:'completed',source_graph:true,reason:null},
  packet_exact:true,permissions:Array(7).fill(false),
 });

 }finally{await first?.close();await second?.close();await third?.close();await fourth?.close();if(original)await Promise.all(Object.values(original.pages).map(p=>p.isClosed()?Promise.resolve():p.close()));service.close();}});

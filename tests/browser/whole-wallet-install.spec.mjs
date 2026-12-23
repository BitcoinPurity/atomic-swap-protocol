import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {wholeWalletSource,openWholeWalletTarget} from '../helpers/whole-wallet-install.mjs';
import {test,expect} from '@playwright/test';

test('whole-wallet installation retains uncreated sessions and opaque pending rows on a fresh device while ordinary open stays disabled',async({page,browser})=>{
 test.setTimeout(180000);await loadTradingPage(page);const source=await page.evaluate(async()=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),settings={version:'1',network:'regtest',relays:['wss://relay-a.example/ws','wss://relay-b.example/ws'],bitcoin_chain:'https://chain-a.example/api',purity_chain:'https://chain-b.example/api',bitcoin_profile:'11'.repeat(32),purity_profile:'22'.repeat(32)},unlock=new Uint8Array(32).fill(71),backup=new Uint8Array(32).fill(72),wallet=await m.BrowserLocalWallet.create(settings,unlock,w);let archive,workspace;
  try{await wallet.createSession('Initiator');await wallet.createSession('Participant');const publicValue=await wallet.getPublic(),sessions=await wallet.listSessions();const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-local-wallet-sessions-v1',1);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});try{await new Promise((resolve,reject)=>{const tx=db.transaction('sessions','readwrite',{durability:'strict'});tx.objectStore('sessions').add({format:'future-owned-pending-test',status:'unknown',ciphertext:'ab'.repeat(16)},'future-pending/'+wallet.id+'/retained');tx.oncomplete=resolve;tx.onabort=reject;});}finally{db.close();}archive=await m.BrowserWalletRecoveryArchive.import(settings,backup,unlock,await wallet.exportRecoveryArchive(backup),w);workspace=await m.BrowserWalletRecoveryWorkspace.import(settings,backup,unlock,await archive.exportWorkspace(),w);return {wallet_id:wallet.id,settings,publicValue,sessions,bundle:await workspace.exportBundle(w)};}finally{archive?.close();workspace?.close();wallet.close();unlock.fill(0);backup.fill(0);}
 });const context=await browser.newContext();try{const p=await context.newPage();await loadTradingPage(p);const result=await p.evaluate(async source=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const m=await import('/dist/local-wallet.js'),unlock=new Uint8Array(32).fill(71),backup=new Uint8Array(32).fill(72),lineage=await m.BrowserWalletRecoveryLineage.import(source.settings,backup,unlock,source.bundle,w);let view;
  try{const review=await lineage.reviewWalletInstallation(),before=await m.BrowserLocalWallet.list();let approvals=0;const installed=await lineage.installWallet({approve:q=>{approvals++;return q.operation==='INSTALL_RECOVERED_WALLET'&&q.wallet_id===source.wallet_id&&q.funds_authorized===false;}});view=await m.BrowserLocalWallet.openRecovered(source.wallet_id,source.settings,unlock,w);const publicValue=await view.getPublic(),sessions=await view.listSessions();let ordinaryDenied=false;try{await m.BrowserLocalWallet.open(source.wallet_id,source.settings,unlock,w);}catch{ordinaryDenied=true;}return {before,approvals,review,installed,publicValue,sessions,ordinaryDenied};}finally{view?.close();lineage.close();unlock.fill(0);backup.fill(0);}
 },source);expect(result.before).toEqual([]);expect(result.approvals).toBe(1);expect(result.publicValue).toEqual(source.publicValue);expect(result.sessions).toEqual(source.sessions);expect(result.ordinaryDenied).toBe(true);expect(result.installed).toMatchObject({wallet_id:source.wallet_id,recovery_only:true,runtime_restored:false,funds_authorized:false});
 }finally{await context.close();}
});
for(const boundary of ['prepared','sessions','recovery','root','completed'])test(`whole wallet ${boundary} interruption preserves intent and exact records for explicit retry or reconciliation`,async({page,browser})=>{
 test.setTimeout(180000);const source=await wholeWalletSource(page),context=await browser.newContext();try{const p=await context.newPage();await openWholeWalletTarget(p,source);const r=await p.evaluate(async boundary=>{const t=wholeWallet,add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;let hit=false;const fail=function(value,key,original){const db=this.transaction.db.name,isIntent=typeof key==='string'&&key.startsWith('wallet-install/');if(!hit&&(boundary==='prepared'&&isIntent||boundary==='sessions'&&db==='purity-local-wallet-sessions-v1'||boundary==='recovery'&&db==='purity-local-wallet-recovery-quarantine-v1'&&!isIntent||boundary==='root'&&db==='purity-local-wallet-v1'||boundary==='completed'&&isIntent&&original===put)){hit=true;throw Error('injected owned installation interruption');}return Reflect.apply(original,this,[value,key]);};IDBObjectStore.prototype.add=function(v,k){return fail.call(this,v,k,add);};IDBObjectStore.prototype.put=function(v,k){return fail.call(this,v,k,put);};let failed=false;try{await t.lineage.installWallet({approve:()=>true});}catch{failed=true;}finally{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;}const rows=await t.read('archives'),hasIntent=rows.some(r=>r.key.startsWith('wallet-install/')),root=(await t.read('vaults')).length;let implicit=false,calls=0;if(boundary!=='prepared')try{await t.lineage.installWallet({approve:()=>{calls++;return true;}});}catch{implicit=true;}if(boundary==='prepared'){let missing=false;try{await t.lineage.openWalletInstallation();}catch{missing=true;}t.close();return {hit,failed,hasIntent,root,missing};}const before=JSON.stringify([await t.read('archives'),await t.read('sessions'),await t.read('vaults'),await t.read('journals')]),cold=await t.lineage.openWalletInstallation(),after=JSON.stringify([await t.read('archives'),await t.read('sessions'),await t.read('vaults'),await t.read('journals')]);let wrongMode=false;try{await t.lineage[boundary==='completed'?'retryWalletInstallation':'reconcileWalletInstallation']({approve:()=>{throw Error('wrong mode must not ask');}});}catch{wrongMode=true;}const method=boundary==='completed'?'reconcileWalletInstallation':'retryWalletInstallation',requests=[],done=await t.lineage[method]({approve:q=>{requests.push(q.operation);return true;}}),h=await t.m.BrowserLocalWallet.openRecovered(t.source.wallet_id,t.source.settings,t.unlock,t.w);try{return {hit,failed,hasIntent,root,implicit,calls,cold:cold.status,coldSame:before===after,wrongMode,status:done.status,operations:requests,retained:JSON.stringify(await t.read('sessions'))===JSON.stringify(t.source.sessionRows),sessions:(await h.listSessions()).length};}finally{h.close();t.close();}},boundary);
 if(boundary==='prepared'){expect(r).toMatchObject({hit:true,failed:true,hasIntent:false,root:0,missing:true});}else expect(r).toEqual({hit:true,failed:true,hasIntent:true,root:boundary==='completed'?1:0,implicit:true,calls:0,cold:'prepared',coldSame:true,wrongMode:true,status:'completed',operations:[boundary==='completed'?'RECONCILE_RECOVERED_WALLET':'RETRY_RECOVERED_WALLET'],retained:true,sessions:2});
 }finally{await context.close();}
});

test('whole wallet approval refusal and existing source-owned conflicts do not install or overwrite records',async({page,browser})=>{test.setTimeout(180000);const source=await wholeWalletSource(page),context=await browser.newContext();try{const p=await context.newPage();await openWholeWalletTarget(p,source);const r=await p.evaluate(async()=>{const t=wholeWallet,deny=async f=>{try{await f();return false;}catch{return true;}},refused=await t.lineage.installWallet({approve:()=>false}),nonboolean=await deny(()=>t.lineage.installWallet({approve:()=>1})),empty=(await t.read('vaults')).length===0&&(await t.read('sessions')).length===0&&(await t.read('archives')).length===0,out={};for(const store of ['vaults','sessions','archives','journals']){const key=store==='vaults'?t.source.wallet_id:store==='sessions'?t.source.sessionRows[0].key:store==='archives'?'future/'+t.source.archive_id+'/conflict':'wallet-order:'+t.source.wallet_id+'/'+'ab'.repeat(32)+'/'+'cd'.repeat(32),value={ownedConflict:true};await t.write(store,key,value);let calls=0;out[store]=await deny(()=>t.lineage.installWallet({approve:()=>{calls++;return true;}}))&&calls===0&&(await t.read(store)).some(r=>r.key===key&&r.value.ownedConflict===true);await t.write(store,key,null,'delete');}t.close();return {refused:refused===null,nonboolean,empty,...out};});expect(Object.values(r),JSON.stringify(r)).not.toContain(false);}finally{await context.close();}});

test('whole wallet late source, target, key and callback changes never bypass the original intent boundary',async({page,browser})=>{test.setTimeout(180000);const source=await wholeWalletSource(page),context=await browser.newContext();try{const p=await context.newPage();await openWholeWalletTarget(p,source);const r=await p.evaluate(async()=>{const t=wholeWallet,deny=async f=>{try{await f();return false;}catch{return true;}},slot='lineage/'+t.lineage.id,original=(await t.read('workspaces')).find(r=>r.key===slot).value;let asked=0;const sourceChanged=await deny(()=>t.lineage.installWallet({approve:async()=>{asked++;await t.write('workspaces',slot,{...original,invalid:true});return true;}})),zero=(await t.read('archives')).length===0;await t.write('workspaces',slot,original);const extra='future/'+t.source.wallet_id+'/new',targetChanged=await deny(()=>t.lineage.installWallet({approve:async()=>{await t.write('sessions',extra,{future:true});return true;}})),stillZero=(await t.read('archives')).length===0;await t.write('sessions',extra,null,'delete');const opts={approve:()=>true},installing=t.lineage.installWallet(opts);opts.approve=()=>{throw Error('late callback');};opts.clock=()=>{throw Error('late clock');};const done=await installing;t.close();return {sourceChanged,asked,zero,targetChanged,stillZero,status:done.status};});expect(r).toEqual({sourceChanged:true,asked:1,zero:true,targetChanged:true,stillZero:true,status:'completed'});}finally{await context.close();}});

test('complete backup carries installation intents and all session records to another fresh device',async({page,browser})=>{test.setTimeout(180000);const source=await wholeWalletSource(page),first=await browser.newContext(),second=await browser.newContext();try{const p=await first.newPage();await openWholeWalletTarget(p,source);const next=await p.evaluate(async()=>{const t=wholeWallet;await t.lineage.installWallet({approve:()=>true});const {canonicalJson}=await import('/dist/canonical.js'),installed=(await t.read('archives')).filter(r=>r.key.startsWith('wallet-install/')),packet=await t.lineage.exportBundle(),{RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js'),b=await RecoveryBundle.open(packet,t.backup,t.source.settings);try{return {...t.source,bundle:packet,prior:installed,hasIntent:b.readSnapshot().recovery_rows.some(r=>r.key===installed[0].key&&canonicalJson(r.value)===canonicalJson(installed[0].value))};}finally{b.close();t.close();}});expect(next.hasIntent).toBe(true);const q=await second.newPage();await openWholeWalletTarget(q,next);const r=await q.evaluate(async()=>{const t=wholeWallet,{canonicalJson}=await import('/dist/canonical.js'),done=await t.lineage.installWallet({approve:()=>true}),rows=await t.read('archives'),kept=t.source.prior.every(r=>rows.some(v=>r.key===v.key&&canonicalJson(r.value)===canonicalJson(v.value))),h=await t.m.BrowserLocalWallet.openRecovered(t.source.wallet_id,t.source.settings,t.unlock,t.w);try{return {status:done.status,kept,intents:rows.filter(r=>r.key.startsWith('wallet-install/')).length,exact:JSON.stringify(await t.read('sessions'))===JSON.stringify(t.source.sessionRows),sessions:(await h.listSessions()).length};}finally{h.close();t.close();}});expect(r).toEqual({status:'completed',kept:true,intents:2,exact:true,sessions:2});}finally{await first.close();await second.close();}});
test('wallet installation cancels a queued lock and close during crypto, keeping prepared data without root publication',async({page,browser})=>{test.setTimeout(180000);const source=await wholeWalletSource(page),context=await browser.newContext();try{const p=await context.newPage();await openWholeWalletTarget(p,source);const r=await p.evaluate(async()=>{const t=wholeWallet;let release,entered;const ready=new Promise(r=>entered=r),held=navigator.locks.request('Purity/LocalWallet/'+t.source.wallet_id,async()=>{entered();await new Promise(r=>release=r);});await ready;const stop=new AbortController(),options={signal:stop.signal,approve:()=>true},pending=t.lineage.installWallet(options).then(()=>false,()=>true);options.signal=new AbortController().signal;stop.abort();const cancelled=await pending;release();await held;const encrypt=crypto.subtle.encrypt.bind(crypto.subtle);let hit=false;crypto.subtle.encrypt=async(...args)=>{const result=await encrypt(...args),aad=new TextDecoder().decode(args[0].additionalData??new Uint8Array());if(!hit&&/Purity\/WalletInstall\/v[12]/.test(aad)){hit=true;t.lineage.close();}return result;};let closed=false;try{await t.lineage.installWallet({approve:()=>true});}catch{closed=true;}finally{crypto.subtle.encrypt=encrypt;}const root=(await t.read('vaults')).length,intent=(await t.read('archives')).some(r=>r.key.startsWith('wallet-install/'));t.close();return {cancelled,hit,closed,root,intent};});expect(r).toEqual({cancelled:true,hit:true,closed:true,root:0,intent:false});}finally{await context.close();}});

test('target changes after installation intent encryption prevent even its first durable write',async({page,browser})=>{test.setTimeout(180000);const source=await wholeWalletSource(page),context=await browser.newContext();try{const p=await context.newPage();await openWholeWalletTarget(p,source);const r=await p.evaluate(async()=>{const t=wholeWallet,encrypt=crypto.subtle.encrypt.bind(crypto.subtle);let hit=false;crypto.subtle.encrypt=async(...args)=>{const result=await encrypt(...args),aad=new TextDecoder().decode(args[0].additionalData??new Uint8Array());if(!hit&&/Purity\/WalletInstall\/v[12]/.test(aad)){hit=true;await t.write('journals','wallet-order:'+t.source.wallet_id+'/'+'aa'.repeat(32)+'/'+'bb'.repeat(32),{changed:true});}return result;};let rejected=false;try{await t.lineage.installWallet({approve:()=>true});}catch{rejected=true;}finally{crypto.subtle.encrypt=encrypt;}const root=(await t.read('vaults')).length,intents=(await t.read('archives')).length,sessions=(await t.read('sessions')).length,kept=(await t.read('journals')).length;t.close();return {hit,rejected,root,intents,sessions,kept};});expect(r).toEqual({hit:true,rejected:true,root:0,intents:0,sessions:0,kept:1});}finally{await context.close();}});
test('a pending installation marker for the same wallet under another archive blocks a competing restore',async({page,browser})=>{test.setTimeout(180000);const source=await wholeWalletSource(page),context=await browser.newContext();try{const p=await context.newPage();await openWholeWalletTarget(p,source);const r=await p.evaluate(async()=>{const t=wholeWallet,slot='wallet-install/'+'ee'.repeat(32)+'/'+t.source.wallet_id+'/'+'dd'.repeat(32);await t.write('archives',slot,{unknownPending:true});let rejected=false,calls=0;try{await t.lineage.installWallet({approve:()=>{calls++;return true;}});}catch{rejected=true;}const result={rejected,calls,root:(await t.read('vaults')).length,kept:(await t.read('archives')).some(r=>r.key===slot&&r.value.unknownPending===true)};t.close();return result;});expect(r).toEqual({rejected:true,calls:0,root:0,kept:true});}finally{await context.close();}});

test('flat wallet installation rechecks authenticated frames without repeatedly hashing the complete backup',async({page,browser})=>{
 test.setTimeout(180000);
 const source=await wholeWalletSource(page),context=await browser.newContext();
 try{
  const p=await context.newPage();
  await openWholeWalletTarget(p,source);
  const result=await p.evaluate(async()=>{
   const t=wholeWallet,stored=await t.read('workspaces');
   const frame=stored.find(row=>row.key.startsWith('bundle-frame/'));
   const digest=crypto.subtle.digest;
   const packet=new TextEncoder().encode(t.source.bundle);
   let fullReads=0,atApproval=0,tamperDuringRead=true;
   crypto.subtle.digest=async function(algorithm,bytes){
    const data=ArrayBuffer.isView(bytes)?new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength):new Uint8Array(bytes);
    const result=await Reflect.apply(digest,this,[algorithm,bytes]);
    if(data.length===packet.length&&data.every((value,index)=>value===packet[index])){
     fullReads++;
     if(tamperDuringRead&&fullReads===2)await t.write('workspaces',frame.key,null,'delete');
    }
    return result;
   };
   try{
    let earlyRejected=false,earlyApproval=false;
    try{await t.lineage.installWallet({approve:()=>{earlyApproval=true;return false;}});}catch{earlyRejected=true;}
    tamperDuringRead=false;
    await t.write('workspaces',frame.key,frame.value);
    let sourceRejected=false;
    try{
     await t.lineage.installWallet({approve:async()=>{
      await t.write('workspaces',frame.key,null,'delete');
      return true;
     }});
    }catch{sourceRejected=true;}
    const noWrites=(await t.read('vaults')).length===0&&(await t.read('archives')).length===0&&(await t.read('sessions')).length===0;
    await t.write('workspaces',frame.key,frame.value);
    fullReads=0;
    const done=await t.lineage.installWallet({approve:()=>{atApproval=fullReads;return true;}});
    return {earlyRejected,earlyApproval,sourceRejected,noWrites,atApproval,fullReads,status:done.status};
   }finally{crypto.subtle.digest=digest;t.close();}
  });
  expect(result.earlyRejected).toBe(true);
  expect(result.earlyApproval).toBe(false);
  expect(result.sourceRejected).toBe(true);
  expect(result.noWrites).toBe(true);
  expect(result.status).toBe('completed');
  expect(result.atApproval).toBe(2);
  expect(result.fullReads).toBe(result.atApproval);
 }finally{await context.close();}
});

test('whole wallet reuses its decoded workspace only within the current installation review',async({page,browser})=>{
 test.setTimeout(180000);
 const source=await wholeWalletSource(page),context=await browser.newContext();
 try{
  const p=await context.newPage();
  await openWholeWalletTarget(p,source);
  const result=await p.evaluate(async()=>{
   const t=wholeWallet,decrypt=crypto.subtle.decrypt,counts=[];
   let workspaces=0;
   crypto.subtle.decrypt=function(algorithm,key,data){
    const aad=new TextDecoder().decode(algorithm.additionalData);
    if(aad.startsWith('["Purity/WalletRecoveryWorkspace/v1",'))workspaces++;
    return Reflect.apply(decrypt,this,[algorithm,key,data]);
   };
   try{
    for(let review=0;review<2;review++){
     workspaces=0;
     const result=await t.lineage.reviewWalletInstallation();
     counts.push({workspaces,status:result.status,source_authenticated:result.source_authenticated,funds_authorized:result.funds_authorized});
    }
    return {counts,untouched:(await t.read('archives')).length===0&&(await t.read('vaults')).length===0};
   }finally{crypto.subtle.decrypt=decrypt;t.close();}
  });
  expect(result).toEqual({counts:Array.from({length:2},()=>({workspaces:2,status:'unprepared',source_authenticated:true,funds_authorized:false})),untouched:true});
 }finally{await context.close();}
});

test('successor export reuses wallet workspace authentication only within each export',async({page,browser})=>{
 test.setTimeout(180000);
 const source=await wholeWalletSource(page),context=await browser.newContext();
 try{
  const target=await context.newPage();
  await openWholeWalletTarget(target,source);
  const result=await target.evaluate(async()=>{
   const t=wholeWallet,{RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js');
   const original=crypto.subtle.decrypt,counts=[];
   let workspaceReads=0;
   crypto.subtle.decrypt=function(algorithm,key,data){
    const aad=new TextDecoder().decode(algorithm.additionalData);
    if(aad.startsWith('["Purity/WalletRecoveryWorkspace/v1",'))workspaceReads++;
    return Reflect.apply(original,this,[algorithm,key,data]);
   };
   try{
    const before=await t.lineage.exportEncrypted();
    const rows=await t.read('workspaces');
    for(let attempt=0;attempt<2;attempt++){
     workspaceReads=0;
     const packet=await t.lineage.exportBundle();
     const reads=workspaceReads,bundle=await RecoveryBundle.open(packet,t.backup,t.source.settings);
     try{
      const root=bundle.readSnapshot(),prior=bundle.readSnapshot(t.lineage.id);
      counts.push({reads,workspaceExact:JSON.stringify(root.source_workspaces)===JSON.stringify(prior.source_workspaces),priorExact:bundle.getFileInventory().prior_bundles.some(value=>value.file_id===t.lineage.id)});
     }finally{bundle.close();}
    }
    return {counts,sourceExact:before===await t.lineage.exportEncrypted(),rowsExact:JSON.stringify(rows)===JSON.stringify(await t.read('workspaces'))};
   }finally{crypto.subtle.decrypt=original;t.close();}
  });
  expect(result).toEqual({counts:Array.from({length:2},()=>({reads:6,workspaceExact:true,priorExact:true})),sourceExact:true,rowsExact:true});
 }finally{await context.close();}
});

test('successor history reuses an authenticated workspace within each readonly review',async({page,browser})=>{
 test.setTimeout(180000);
 const source=await wholeWalletSource(page),context=await browser.newContext();
 try{
  const target=await context.newPage();
  await openWholeWalletTarget(target,source);
  const result=await target.evaluate(async()=>{
   const t=wholeWallet,{BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
   const successor=await t.lineage.exportBundle();
   const lineage=await Lineage.import(t.source.settings,t.backup,t.unlock,successor,t.w);
   const decrypt=crypto.subtle.decrypt,counts=[];
   let workspaceReads=0,archiveReads=0;
   crypto.subtle.decrypt=function(algorithm,key,data){
    const domain=new TextDecoder().decode(algorithm.additionalData);
    if(domain.startsWith('["Purity/WalletRecoveryWorkspace/v1",'))workspaceReads++;
    if(domain.startsWith('["Purity/LocalWalletRecoveryArchive/v1",'))archiveReads++;
    return Reflect.apply(decrypt,this,[algorithm,key,data]);
   };
   try{
    const before=await t.read('workspaces');
    for(let attempt=0;attempt<2;attempt++){
     workspaceReads=archiveReads=0;
     const review=await lineage.reviewLineageHistory();
     const archived=review.source_workspaces[0].history.original_archive;
     counts.push({reads:workspaceReads,archiveReads,nodes:review.nodes.length,workspaces:review.source_workspaces.length,
      sameArchive:review.nodes.every(node=>JSON.stringify(node.history.original_archive)===JSON.stringify(archived)),
      recoveryOnly:review.recovery_only,fundsAuthorized:review.funds_authorized});
    }
    return {counts,storageExact:JSON.stringify(before)===JSON.stringify(await t.read('workspaces')),
     packetExact:await lineage.exportEncrypted()===successor};
   }finally{crypto.subtle.decrypt=decrypt;lineage.close();t.close();}
  });
  expect(result).toEqual({counts:Array.from({length:2},()=>({reads:2,archiveReads:2,nodes:2,workspaces:1,sameArchive:true,recoveryOnly:true,fundsAuthorized:false})),
   storageExact:true,packetExact:true});
 }finally{await context.close();}
});

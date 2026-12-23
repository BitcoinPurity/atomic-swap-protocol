import {test} from 'node:test';
import assert from 'node:assert/strict';
import canonicalize from 'canonicalize';
import {BrowserWalletRecoveryLineage as Lineage} from '../../web/dist/local-wallet.js';
import {fixture as workspaceFixture,pure,wallet,pins,ids} from '../helpers/workspace-history-fixture.mjs';

const enc=s=>new TextEncoder().encode(s),hex=b=>Buffer.from(b).toString('hex');
async function fixture({empty=false,depth=2,mutate}={}){
 const f=await workspaceFixture({empty});f.reader.close();const seal=async(body,prior)=>{await mutate?.(body,prior,f);body.prior_backups.sort((a,b)=>a.key<b.key?-1:1);body.recovery_rows.sort((a,b)=>a.key<b.key?-1:1);body.migration_rows.sort((a,b)=>a.key<b.key?-1:1);const iv=crypto.getRandomValues(new Uint8Array(12)),packet=canonicalize({format:'purity-wallet-recovery-lineage-v2',source_workspace_id:f.source.id,archive_id:f.archive_id,wallet_id:wallet,...pins,iv:hex(iv),ciphertext:hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc(JSON.stringify(['Purity/WalletRecoveryLineage/v2',f.source.id,f.archive_id,wallet,pins.bitcoin_profile,pins.purity_profile]))},f.backup,enc(canonicalize(body))))}),id=hex(await crypto.subtle.digest('SHA-256',enc(packet)));return {format:'purity-wallet-recovery-lineage-quarantine-v1',id,backup:packet};};
 const bodies=[],records=[];
 for(let i=0;i<depth;i++){const body={format:'purity-wallet-recovery-lineage-body-v2',source_workspaces:[{key:f.source.id,value:f.source}],prior_backups:records.length?[{key:'lineage/'+records.at(-1).id,value:records.at(-1)}]:[],migration_rows:[],recovery_rows:structuredClone(f.recovery_rows),sdk_rows:structuredClone(f.current_sdk)};bodies.push(body);records.push(await seal(body,i));}
 const source=records.at(-1),state={source:structuredClone(source),reads:0},db={transaction(name,mode){assert.equal(name,'workspaces');assert.ok(mode===undefined||mode==='readonly');state.reads++;const tx={objectStore:()=>({get(id){assert.equal(id,'lineage/'+source.id);const q={};queueMicrotask(()=>{q.result=structuredClone(state.source);tx.oncomplete?.();});return q;}})};return tx;},close(){}};
 return {...f,reader:new Lineage(db,structuredClone(source),f.backup,f.unlock,pins,f.verifier,{close(){}}),state,source,records,bodies};
}

test('lineage full review traverses every retained node and workspace without treating unknown history as completed recovery',async()=>{
 const f=await fixture();try{assert.equal(typeof f.reader.reviewLineageHistory,'function');const r=await pure(()=>f.reader.reviewLineageHistory());assert.equal(r.format,'purity-wallet-recovery-lineage-history-v1');assert.equal(r.lineage_id,f.source.id);assert.equal(r.archive_id,f.archive_id);assert.equal(r.wallet_id,wallet);assert.deepEqual(r.nodes.map(n=>n.lineage_id),f.records.map(r=>r.id).sort());assert.deepEqual(r.source_workspaces.map(w=>w.workspace_id),[f.bodies[0].source_workspaces[0].key]);for(const node of r.nodes){assert.equal(node.container_authenticated,true);assert.deepEqual(node.history.sessions.map(s=>s.session_id),ids);assert.deepEqual(node.history.sdk_rows.map(r=>r.key),f.current_sdk.map(r=>r.key));assert.equal(node.history.sdk_rows[0].status,'missing');assert.deepEqual(node.history.unreviewed_recovery_rows,f.recovery_rows.map(r=>r.key));assert.deepEqual(node.migration_rows,[]);assert.deepEqual(node.order_groups,[]);assert.deepEqual(node.taker_sessions,[]);}assert.equal(r.nodes.find(n=>n.lineage_id===f.source.id).prior_backups.length,1);for(const k of ['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])assert.equal(r[k],false);assert.equal(r.recovery_only,true);assert.ok(Object.isFrozen(r.nodes));for(const word of ['seed_hex','identity_key_hex','encryption_key_hex','secret_hex','signed_context_json','ledger_json','"value":','"ciphertext"','unknown-recovery','orphan-sidecar'])assert.equal(JSON.stringify(r).includes(word),false);assert.deepEqual(f.state.source,f.source);assert.ok(f.state.reads>=2);}finally{f.reader.close();}
});
test('empty lineage still authenticates every provided historical container',async()=>{const f=await fixture({empty:true,depth:3});try{assert.equal(typeof f.reader.reviewLineageHistory,'function');const r=await pure(()=>f.reader.reviewLineageHistory());assert.equal(r.nodes.length,3);for(const node of r.nodes){assert.deepEqual(node.history.sessions,[]);assert.deepEqual(node.history.sdk_rows,[]);assert.deepEqual(node.history.recovery_rows,[]);}assert.equal(r.records_validated,false);}finally{f.reader.close();}});
for(const kind of ['migration-route','migration-cipher','install-cipher'])test(`lineage review rejects known ${kind} instead of hiding it as unknown`,async()=>{const f=await fixture({mutate:(body)=>{if(kind==='install-cipher')body.recovery_rows.push({key:'wallet-install/'+body.source_workspaces[0].value.workspace.match(/"archive_id":"([0-9a-f]+)"/)[1]+'/'+wallet+'/'+'3'.repeat(64),value:{format:'bad-known-install'}});else body.migration_rows.push({key:'order-migration/'+body.source_workspaces[0].key+'/'+ids[0]+'/'+(kind==='migration-route'?'not-hex':'3'.repeat(64)),value:{format:'bad-known-migration'}});}});try{assert.equal(typeof f.reader.reviewLineageHistory,'function');await assert.rejects(pure(()=>f.reader.reviewLineageHistory()));assert.deepEqual(f.state.source,f.source);}finally{f.reader.close();}});
test('lineage captures verifier and original cancellation before decrypting, retaining a changed source as an error',async()=>{
 const f=await fixture(),decrypt=crypto.subtle.decrypt;assert.equal(typeof f.reader.reviewLineageHistory,'function');let first=true;crypto.subtle.decrypt=async function(...args){if(first){first=false;f.verifier.derive_wallet_signer_public=()=>{throw Error('replacement verifier');};}return decrypt.apply(this,args);};try{assert.equal((await pure(()=>f.reader.reviewLineageHistory())).nodes.length,2);}finally{crypto.subtle.decrypt=decrypt;f.reader.close();}
 const g=await fixture(),stop=new AbortController(),options={signal:stop.signal};first=true;crypto.subtle.decrypt=async function(...args){if(first){first=false;options.signal=new AbortController().signal;stop.abort();}return decrypt.apply(this,args);};try{await assert.rejects(g.reader.reviewLineageHistory(options));}finally{crypto.subtle.decrypt=decrypt;g.reader.close();}
 const h=await fixture();first=true;crypto.subtle.decrypt=async function(...args){if(first){first=false;h.state.source.backup+=' ';}return decrypt.apply(this,args);};try{await assert.rejects(h.reader.reviewLineageHistory());}finally{crypto.subtle.decrypt=decrypt;h.reader.close();}
});
test('one lineage evaluation UTC covers all original archives, workspace views and current node views',async()=>{const f=await fixture(),clock=Date.now,decrypt=crypto.subtle.decrypt;assert.equal(typeof f.reader.reviewLineageHistory,'function');Date.now=()=>200000;let first=true;crypto.subtle.decrypt=async function(...args){if(first){first=false;Date.now=()=>500000;}return decrypt.apply(this,args);};try{const r=await pure(()=>f.reader.reviewLineageHistory());assert.equal(r.evaluated_at_utc,'200');for(const node of r.nodes){assert.equal(node.history.evaluated_at_utc,'200');assert.equal(node.history.original_archive.evaluated_at_utc,'200');}for(const workspace of r.source_workspaces)assert.equal(workspace.history.evaluated_at_utc,'200');}finally{Date.now=clock;crypto.subtle.decrypt=decrypt;f.reader.close();}});
test('cancelled or closed lineage history never reads its store',async()=>{const f=await fixture(),stop=new AbortController();try{assert.equal(typeof f.reader.reviewLineageHistory,'function');stop.abort();await assert.rejects(f.reader.reviewLineageHistory({signal:stop.signal}));assert.equal(f.state.reads,0);f.reader.close();await assert.rejects(f.reader.reviewLineageHistory());assert.equal(f.state.reads,0);}finally{f.reader.close();}});

async function withInstallation({opaqueSdk=false,badManifest=false}={}){
 return fixture({mutate:async(body,index,f)=>{
  if(index!==1)return;const {sealRecoveredWalletRecord,recoveredWalletRowsManifest}=await import('../../web/dist/recovered-wallet-record.js'),{sealWalletInstallation}=await import('../../web/dist/wallet-install-record.js'),bytes=s=>Uint8Array.from(s.match(/../g),h=>parseInt(h,16)),open=async(packet,domain)=>{const e=JSON.parse(packet),raw=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(e.iv),additionalData:enc(JSON.stringify(domain))},f.backup,bytes(e.ciphertext)));try{return JSON.parse(new TextDecoder().decode(raw));}finally{raw.fill(0);}},workspace=await open(f.source.workspace,['Purity/WalletRecoveryWorkspace/v1',f.archive_id,wallet,pins.bitcoin_profile,pins.purity_profile]),original=await open(workspace.base_archive,['Purity/LocalWalletRecoveryArchive/v1',wallet,pins.bitcoin_profile,pins.purity_profile]),prior=body.prior_backups[0].value,priorEnvelope=JSON.parse(prior.backup),priorBody=await open(prior.backup,['Purity/WalletRecoveryLineage/v2',priorEnvelope.source_workspace_id,f.archive_id,wallet,pins.bitcoin_profile,pins.purity_profile]),sdk_sources=opaqueSdk?[{key:'1'.repeat(64),value:{format:'unknown-sdk',ciphertext:'not-authenticated'}}]:[],manifest=async rows=>({count:String(rows.length),digest:hex(await crypto.subtle.digest('SHA-256',enc(canonicalize(rows))))}),session_manifest=await recoveredWalletRowsManifest(original.session_rows,wallet),recovery=[{key:f.archive_id,value:{format:'purity-local-wallet-recovery-quarantine-v1',id:f.archive_id,archive:workspace.base_archive}},...priorBody.recovery_rows].sort((a,b)=>a.key<b.key?-1:1),metadata={source_kind:'lineage',source_id:prior.id,archive_id:f.archive_id,installation_id:'4'.repeat(64),session_manifest:badManifest?{...session_manifest,digest:'f'.repeat(64)}:session_manifest,recovery_manifest:await manifest(recovery),sdk_manifest:await manifest(sdk_sources)},root=await sealRecoveredWalletRecord(original.root,metadata,f.unlock),document={format:'purity-wallet-install-document-v2',sdk_sources,source_id:prior.id,archive_id:f.archive_id,wallet_id:wallet,status:'prepared',root,requests:[{operation:'INSTALL_RECOVERED_WALLET',nonce:'5'.repeat(64),issued_at_utc:'100',expires_at_utc:'130'}]},record=await sealWalletInstallation(document,f.unlock);body.recovery_rows.push({key:'wallet-install/'+f.archive_id+'/'+wallet+'/'+prior.id,value:record});
 }});
}
test('installation source manifests authenticate the referenced history without claiming activation or completed approval',async()=>{const f=await withInstallation();try{const r=await pure(()=>f.reader.reviewLineageHistory()),row=r.nodes.find(n=>n.lineage_id===f.source.id).history.recovery_rows.find(r=>r.kind==='wallet-install');assert.equal(row.install_status,'prepared');assert.equal(row.source_manifests_validated,true);assert.equal(row.sdk_baseline_history_validated,true);assert.equal(row.source_graph_verified,true);assert.equal(row.status,'verified');assert.equal(r.recovery_reactivated,false);const g=await withInstallation({badManifest:true});try{await assert.rejects(pure(()=>g.reader.reviewLineageHistory()));}finally{g.reader.close();}}finally{f.reader.close();}});
test('an opaque SDK baseline cannot become graph-verified just because the install manifest commits it',async()=>{const f=await withInstallation({opaqueSdk:true});try{const r=await pure(()=>f.reader.reviewLineageHistory()),history=r.nodes.find(n=>n.lineage_id===f.source.id).history,row=history.recovery_rows.find(r=>r.kind==='wallet-install');assert.equal(row.source_manifests_validated,true);assert.equal(row.sdk_baseline_history_validated,false);assert.equal(row.source_graph_verified,false);assert.equal(row.status,'intrinsic-only');assert.equal(row.reason,'unverified-sdk-baseline');assert.ok(history.unreviewed_recovery_rows.includes(row.key));}finally{f.reader.close();}});

test('v3 bundle history reads every retained frame and legacy node from its held readonly store without opening runtime databases',{timeout:10000},async()=>{
 const f=await fixture(),{RecoveryBundle,RecoveryBundleKey}=await import('../../web/dist/wallet-recovery-bundle.js'),{bundleStorageRows}=await import('../../web/dist/wallet-recovery-bundle-store.js'),raw=new Uint8Array(32).fill(8),bundle=await RecoveryBundle.create({source_workspace_id:f.bodies[0].source_workspaces[0].key,archive_id:f.archive_id,wallet_id:wallet,...pins,source_workspaces:f.bodies[0].source_workspaces,legacy_backups:[{key:'lineage/'+f.source.id,value:f.source}],migration_rows:[],recovery_rows:f.recovery_rows,sdk_rows:f.current_sdk},raw),stored=bundleStorageRows(bundle),rows=new Map(stored.rows.map(r=>[r.key,structuredClone(r.value)])),key=await RecoveryBundleKey.import(raw);f.reader.close();rows.set('lineage/'+stored.record.id,structuredClone(stored.record));
 let reads=0, beforeRead;
 const db={transaction(name,mode){assert.equal(name,'workspaces');assert.ok(mode===undefined||mode==='readonly');reads++;beforeRead?.(reads);let pending=0,aborted=false;const tx={abort(){aborted=true;queueMicrotask(()=>tx.onabort?.());},objectStore:()=>({get(id){pending++;const q={};queueMicrotask(()=>{if(aborted)return;q.result=structuredClone(rows.get(id));q.onsuccess?.();if(!--pending&&!aborted)tx.oncomplete?.();});return q;}})};return tx;},close(){}},h=new Lineage(db,stored.record,f.backup,f.unlock,pins,f.verifier,key);
 const packet=bundle.exportEncrypted(),originalEncode=TextEncoder.prototype.encode;
 let completePacketEncodings=0;
 TextEncoder.prototype.encode=function(value){if(value===packet)completePacketEncodings++;return originalEncode.call(this,value);};
 try{
  const report=await pure(()=>h.reviewLineageHistory());assert.equal(report.lineage_id,bundle.id);assert.equal(report.nodes.length,3);assert.equal(report.nodes.find(n=>n.lineage_id===bundle.id).backup_version,'3');assert.deepEqual(report.retained_bundle_frame_rows,stored.rows.map(r=>r.key));assert.ok(report.retained_bundle_frame_rows.some(k=>k.startsWith('bundle-frame/')));assert.equal(report.records_validated,false);
  assert.equal(completePacketEncodings,3);
  assert.equal(reads,3);
  const frame=stored.rows.find(r=>r.key.startsWith('bundle-frame/'));
  beforeRead=read=>{if(read===6)rows.delete(frame.key);};
  await assert.rejects(pure(()=>h.reviewLineageHistory()));
  assert.equal(reads,6);
  rows.set(frame.key,{...frame.value,id:'f'.repeat(64)});
  await assert.rejects(pure(()=>h.reviewLineageHistory()));
 }finally{TextEncoder.prototype.encode=originalEncode;h.close();bundle.close();raw.fill(0);}
});

test('v3 lineage distinguishes missing current recovery records from authenticated prior records',async()=>{
 const f=await withInstallation(),{RecoveryBundle,RecoveryBundleKey}=await import('../../web/dist/wallet-recovery-bundle.js');
 const {bundleStorageRows}=await import('../../web/dist/wallet-recovery-bundle-store.js');
 const backup=new Uint8Array(32).fill(8);
 const key=await RecoveryBundleKey.import(backup);
 const originalRows=f.bodies.at(-1).recovery_rows;
 const source=f.bodies[0].source_workspaces[0].key;
 const missingMigrations=[
  {key:'order-migration/'+source+'/'+ids[0]+'/'+'6'.repeat(64),value:null},
  {key:'session-migration/'+source+'/'+wallet+'/'+ids[1],value:null},
 ];
 const bundle=await RecoveryBundle.create({
  source_workspace_id:f.bodies[0].source_workspaces[0].key,archive_id:f.archive_id,wallet_id:wallet,...pins,
  source_workspaces:f.bodies[0].source_workspaces,legacy_backups:[{key:'lineage/'+f.source.id,value:f.source}],
  migration_rows:missingMigrations,recovery_rows:originalRows.map(({key})=>({key,value:null})),sdk_rows:f.current_sdk,
 },key);
 const stored=bundleStorageRows(bundle),rows=new Map(stored.rows.map(row=>[row.key,row.value]));
 rows.set('lineage/'+stored.record.id,stored.record);
 const db={
  transaction(name,mode){
   assert.equal(name,'workspaces');assert.ok(mode===undefined||mode==='readonly');
   let pending=0;
   const tx={objectStore:()=>({get(id){
    const request={};pending++;
    queueMicrotask(()=>{request.result=structuredClone(rows.get(id));request.onsuccess?.();if(!--pending)tx.oncomplete?.();});
    return request;
   }}),close(){}};
   return tx;
  },
  close(){},
 };
 const lineage=new Lineage(db,stored.record,f.backup,f.unlock,pins,f.verifier,key);
 try{
  const report=await pure(()=>lineage.reviewLineageHistory());
  const node=report.nodes.find(node=>node.lineage_id===bundle.id),current=node.history;
  assert.equal(node.migration_graph_validated,false);
  assert.equal(node.migration_completed,false);
  assert.deepEqual(node.migration_rows.map(row=>[row.key,row.status,row.reason,row.source_chain_validated]),
   missingMigrations.map(row=>[row.key,'missing','missing-current-migration',false]));
  assert.deepEqual(node.unreviewed_migration_rows,missingMigrations.map(row=>row.key));
  const previous=report.nodes.find(node=>node.lineage_id===f.source.id).history;
  const install=previous.recovery_rows.find(row=>row.kind==='wallet-install');
  assert.equal(install.source_graph_verified,true);
  assert.deepEqual(current.recovery_rows.map(row=>[row.key,row.status,row.reason]),
   originalRows.map(row=>[row.key,'missing','missing-current-record']));
  assert.deepEqual(current.unreviewed_recovery_rows,originalRows.map(row=>row.key));
  assert.equal(current.recovery_rows.find(row=>row.kind==='wallet-install').source_graph_verified,false);
  assert.equal(report.funds_authorized,false);
  assert.equal(report.recovery_reactivated,false);
 }finally{lineage.close();f.reader.close();bundle.close();backup.fill(0);}
});

test('v3 lineage import checks stored frames without rebuilding the authenticated packet',async()=>{
 const {RecoveryBundle}=await import('../../web/dist/wallet-recovery-bundle.js');
 const f=await fixture({empty:true}),backup=new Uint8Array(32).fill(8),unlock=new Uint8Array(32).fill(7);
 const bundle=await RecoveryBundle.create({
  source_workspace_id:f.bodies[0].source_workspaces[0].key,archive_id:f.archive_id,wallet_id:wallet,...pins,
  source_workspaces:f.bodies[0].source_workspaces,legacy_backups:[{key:'lineage/'+f.source.id,value:f.source}],
  migration_rows:[],recovery_rows:f.recovery_rows,sdk_rows:f.current_sdk,
 },backup);
 const settings={version:'1',network:'regtest',...pins,relays:['ws://127.0.0.1:10000','ws://127.0.0.1:10001'],
  bitcoin_chain:'http://127.0.0.1:10002',purity_chain:'http://127.0.0.1:10003'};
 const packet=bundle.exportEncrypted(),originalEncode=TextEncoder.prototype.encode,originalDecrypt=crypto.subtle.decrypt;
 const saved=new Map(['indexedDB','navigator','isSecureContext'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 try{
  for(const mode of ['valid','changed','cancelled']){
   const items=new Map(),stop=new AbortController();
   let wholePacketEncodings=0,readonlyTransactions=0,workspaceDecryptions=0;
   const db={
    transaction(name,access,options){
     assert.equal(name,'workspaces');
     if(access==='readwrite')assert.equal(options.durability,'strict');
     const read=access!=='readwrite'?++readonlyTransactions:0;
     if(read===1&&mode==='changed'){
      const frame=[...items.keys()].find(k=>k.startsWith('bundle-frame/'));
      items.get(frame).value.ciphertext+='00';
     }
     if(read===1&&mode==='cancelled')stop.abort();
     let pending=0,aborted=false;
     const queue=produce=>{
      const request={};pending++;
      queueMicrotask(()=>{
       if(aborted)return;
       request.result=produce();request.onsuccess?.();
       if(!--pending&&!aborted)tx.oncomplete?.();
      });
      return request;
     };
     const tx={durability:'strict',abort(){aborted=true;queueMicrotask(()=>tx.onabort?.());},objectStore:()=>({
      get:key=>queue(()=>structuredClone(items.get(key))),
      getKey:key=>queue(()=>items.has(key)?key:undefined),
      add:(value,key)=>queue(()=>{assert.equal(items.has(key),false);items.set(key,structuredClone(value));}),
     })};
     return tx;
    },
    close(){},
   };
   Object.defineProperties(globalThis,{
    isSecureContext:{configurable:true,value:true},
    indexedDB:{configurable:true,value:{open(){const request={result:db};queueMicrotask(()=>request.onsuccess());return request;}}},
    navigator:{configurable:true,value:{locks:{async request(_name,{signal},run){signal?.throwIfAborted();return run();}}}},
   });
   TextEncoder.prototype.encode=function(value){
    if(value===packet)wholePacketEncodings++;
    return originalEncode.call(this,value);
   };
   crypto.subtle.decrypt=function(algorithm,...args){
    if(new TextDecoder().decode(algorithm.additionalData).startsWith('["Purity/WalletRecoveryWorkspace/v1",'))workspaceDecryptions++;
    return originalDecrypt.call(this,algorithm,...args);
   };
   const importing=Lineage.import(settings,backup,unlock,packet,f.verifier,{signal:stop.signal,expected_digest:bundle.id});
   if(mode==='valid'){
    const opened=await importing;try{assert.equal(opened.id,bundle.id);}finally{opened.close();}
    assert.equal(wholePacketEncodings,2);
    assert.equal(readonlyTransactions,1);
    assert.equal(workspaceDecryptions,2);
   }else await assert.rejects(importing);
  }
 }finally{
  TextEncoder.prototype.encode=originalEncode;crypto.subtle.decrypt=originalDecrypt;
  for(const [k,d]of saved){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}
  f.reader.close();bundle.close();backup.fill(0);unlock.fill(0);
 }
});

import {reviewNativeLineageFixture} from '../helpers/lineage-archive-history-browser.mjs';
import {test,expect} from '@playwright/test';
import {workspaceOrderSource,openWorkspaceOrderTarget} from '../helpers/workspace-order-migration.mjs';
import {workspaceTakerSource,openTakerTarget} from '../helpers/workspace-taker.mjs';

async function read(page){
 return page.evaluate(async()=>{
  const t=lineageView,open=IDBFactory.prototype.open,transaction=IDBDatabase.prototype.transaction,lock=navigator.locks.request,fetcher=fetch,send=WebSocket.prototype.send;let effects=0;t.native.signs=0;const deny=()=>{effects++;throw Error('lineage history accessed active runtime');};
  IDBFactory.prototype.open=deny;navigator.locks.request=deny;globalThis.fetch=deny;WebSocket.prototype.send=deny;
  IDBDatabase.prototype.transaction=function(names,mode,...rest){if(this.name!=='purity-wallet-recovery-workspaces-v1'||mode!==undefined&&mode!=='readonly')return deny();return transaction.call(this,names,mode,...rest);};
  try{return {report:await t.h.reviewLineageHistory(),effects,signs:t.native.signs};}finally{IDBFactory.prototype.open=open;IDBDatabase.prototype.transaction=transaction;navigator.locks.request=lock;globalThis.fetch=fetcher;WebSocket.prototype.send=send;}
 });
}
async function reopen(page){await page.evaluate(async()=>{const t=lineageView,id=t.h.id,before=await t.h.exportEncrypted();t.h.close();t.h=await t.L.open(id,t.data.settings,t.backup,t.unlock,t.verifier);if(await t.h.exportEncrypted()!==before)throw Error('cold lineage bytes changed');});}
async function installSource(page,data,kind,carrier){
 if(kind==='maker')await openWorkspaceOrderTarget(page,data);else await openTakerTarget(page,data);
 await page.evaluate(async({kind,carrier})=>{
  const t=kind==='maker'?workspaceOrder:takerRecovery,{BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),backup=new Uint8Array(32).fill(kind==='maker'?86:87),unlock=new Uint8Array(32).fill(kind==='maker'?71:72),data=t.data,workspace=t.h.id,options={clock:()=>data.now,approve:()=>true};
  if(kind==='maker')await t.h.migrateOrderGroup(data.parent,data.order,t.w,options);else await t.h.migrateTakerSession(data.id,t.w,options);
  const packet=carrier==='v3'?await t.h.exportBundle(t.w):await t.h.exportLineage(t.w);t.h.close();
  const native={signs:0},verifier={...t.w};for(const name of Object.keys(verifier))if(/^sign_/.test(name)&&typeof verifier[name]==='function')verifier[name]=()=>{native.signs++;throw Error('historical lineage review attempted signing');};
  const h=await L.import(data.settings,backup,unlock,packet,verifier);window.lineageView={L,h,data,kind,carrier,backup,unlock,verifier,native,workspace,options,packet};
 },{kind,carrier});
}
async function successor(page,browser){
 let occupied;
 if(await page.evaluate(()=>lineageView.kind==='taker'))occupied=await page.evaluate(async()=>{
  const t=lineageView,{openBrowserJournalDatabase}=await import('/dist/browser-storage.js'),{canonicalJson}=await import('/dist/canonical.js'),directory=await t.h.listTakerSessions(),namespace=directory.sessions.find(s=>s.session_id===t.data.id)?.namespace;if(!namespace)throw Error('occupied target namespace missing');
  const digest=async()=>{const db=await openBrowserJournalDatabase();try{const value=await new Promise((resolve,reject)=>{const tx=db.transaction('journals'),q=tx.objectStore('journals').get(namespace);tx.oncomplete=()=>resolve(q.result);tx.onabort=reject;});if(value===undefined)throw Error('original migrated target absent');return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(value))))].map(x=>x.toString(16).padStart(2,'0')).join('');}finally{db.close();}};
  const before=await digest();let approvals=0,rejected=false;try{await t.h.migrateTakerSession(t.workspace,t.data.id,{...t.options,approve:()=>{approvals++;return true;}});}catch{rejected=true;}
  if(!rejected||approvals!==0||await digest()!==before)throw Error('occupied target protection changed');return {rejected:true,approvals:0,sdk_unchanged:true};
 });
 const source=await page.evaluate(async()=>{const t=lineageView,result={previous:t.h.id,packet:await t.h.exportEncrypted(),data:t.data,kind:t.kind,carrier:t.carrier,workspace:t.workspace};t.h.close();return result;}),context=await browser.newContext();
 try{const next=await context.newPage();if(source.kind==='maker')await openWorkspaceOrderTarget(next,source.data);else await openTakerTarget(next,source.data);
  const ids=await next.evaluate(async source=>{
   const t=source.kind==='maker'?workspaceOrder:takerRecovery,{BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),{openBrowserJournalDatabase}=await import('/dist/browser-storage.js'),backup=new Uint8Array(32).fill(source.kind==='maker'?86:87),unlock=new Uint8Array(32).fill(source.kind==='maker'?71:72),native={signs:0},verifier={...t.w};t.h.close();for(const name of Object.keys(verifier))if(/^sign_/.test(name)&&typeof verifier[name]==='function')verifier[name]=()=>{native.signs++;throw Error('historical lineage review attempted signing');};
   const db=await openBrowserJournalDatabase();try{const count=await new Promise((resolve,reject)=>{const tx=db.transaction('journals'),q=tx.objectStore('journals').count();tx.oncomplete=()=>resolve(q.result);tx.onabort=reject;});if(count!==0)throw Error('successor target context is not empty');}finally{db.close();}
   let h=await L.import(source.data.settings,backup,unlock,source.packet,verifier);const options={clock:()=>source.data.now,approve:()=>true};if(source.kind==='maker')await h.migrateOrderGroup(source.workspace,source.data.parent,source.data.order,options);else await h.migrateTakerSession(source.workspace,source.data.id,options);
   const packet=source.carrier==='v3'?await h.exportBundle():await h.exportLineage();h.close();h=await L.import(source.data.settings,backup,unlock,packet,verifier);window.lineageView={L,h,data:source.data,kind:source.kind,carrier:source.carrier,backup,unlock,verifier,native,workspace:source.workspace,options,packet};return {previous:source.previous,current:h.id,fresh_sdk_empty:true};
  },source);return {...ids,occupied_target:occupied??null,context,page:next};
 }catch(error){await context.close();throw error;}
}
function stable(value){if(Array.isArray(value))return value.map(stable);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>k!=='evaluated_at_utc').map(([k,v])=>[k,stable(v)]));return value;}
function checked(entry,kind,depth){
 expect(entry.effects).toBe(0);expect(entry.signs).toBe(0);const r=entry.report;expect(r.format).toBe('purity-wallet-recovery-lineage-history-v1');expect(r.nodes).toHaveLength(depth);expect(r.source_workspaces).toHaveLength(1);const basis=r.source_workspaces[0].history;expect(basis.unreviewed_recovery_rows).toEqual(kind==='maker'?['future/'+r.archive_id+'/unresolved']:[]);if(kind==='maker')expect(basis.recovery_rows.find(row=>row.key==='future/'+r.archive_id+'/unresolved').status).toBe('unreviewed');
 for(const flag of ['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])expect(r[flag]).toBe(false);
 for(const node of r.nodes){expect(node.history.evaluated_at_utc).toBe(r.evaluated_at_utc);expect(node.history.original_archive.evaluated_at_utc).toBe(r.evaluated_at_utc);expect(node.container_authenticated).toBe(true);expect(node.migration_graph_validated).toBe(true);expect(node.migration_completed).toBe(true);expect(node.unreviewed_migration_rows).toEqual([]);expect(node.migration_rows.every(row=>row.status==='verified'&&row.source_chain_validated)).toBe(true);const swaps=node.history.sdk_rows.filter(s=>s.kind==='swap'&&s.status==='verified');expect(swaps).toHaveLength(1);expect(swaps[0].registration_lineage_verified).toBe(true);expect(node.history.unreviewed_sdk_rows).toEqual([]);if(kind==='maker'){expect(node.order_groups).toHaveLength(1);expect(node.order_groups[0].status).toBe('completed');expect(node.order_groups[0].order_group_validated).toBe(true);expect(node.taker_sessions).toEqual([]);expect(node.history.sessions).toHaveLength(4);expect(node.history.unreviewed_recovery_rows).toEqual([]);}else{expect(node.taker_sessions).toHaveLength(1);expect(node.taker_sessions[0].status).toBe('completed');expect(node.taker_sessions[0].intent_validated).toBe(true);expect(node.order_groups).toEqual([]);expect(node.history.sessions).toHaveLength(3);expect(node.history.unreviewed_recovery_rows).toEqual([]);}}
 for(const text of ['seed_hex','identity_key_hex','encryption_key_hex','secret_hex','signed_context_json','ledger_json','"ciphertext"','"value":'])expect(JSON.stringify(r)).not.toContain(text);
}

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const projected of [false,true])test(`complete lineage Native G ${side}/${initiator}/${projected?'projection':'ledger'} audits legacy and v3 successors without active storage`,async({page,browser})=>{
 test.setTimeout(180000);const data=await workspaceOrderSource(page,projected,side,initiator,{unknown:true,uncreated:true,includeArchive:true}),evidence=[];
 for(const carrier of ['legacy','v3']){let context=await browser.newContext();try{let p=await context.newPage();await installSource(p,data,'maker',carrier);const warm=await read(p);checked(warm,'maker',1);await reopen(p);const cold=await read(p);checked(cold,'maker',1);expect(stable(cold.report)).toEqual(stable(warm.report));const ids=await successor(p,browser);await context.close();context=ids.context;p=ids.page;expect(ids.fresh_sdk_empty).toBe(true);const next=await read(p);checked(next,'maker',2);expect(next.report.nodes.map(n=>n.lineage_id)).toContain(ids.previous);expect(next.report.lineage_id).toBe(ids.current);await reopen(p);const nextCold=await read(p);checked(nextCold,'maker',2);expect(stable(nextCold.report)).toEqual(stable(next.report));evidence.push({carrier,warm,cold,successor:next,successor_cold:nextCold,successor_context:{fresh_sdk_empty:ids.fresh_sdk_empty,occupied_target:ids.occupied_target},cold_equal:true,successor_cold_equal:true});await p.evaluate(()=>lineageView.h.close());}finally{await context.close();}}
 const owned=[];for(const carrier of ['legacy','v3'])owned.push({carrier,...await reviewNativeLineageFixture(page,browser,data,'maker',carrier,initiator==='maker'?'Initiator':'Participant')});await test.info().attach('owned-lineage-archive-history',{body:JSON.stringify({side,initiator,kind:'maker',projected,evidence:owned}),contentType:'application/json'});
 await test.info().attach('lineage-complete-history',{body:JSON.stringify({side,initiator,kind:'maker',projected,evidence}),contentType:'application/json'});
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`complete lineage Native S ${side}/${initiator} audits v2 and v3 successors without active storage`,async({page,browser})=>{
 test.setTimeout(180000);const data=await workspaceTakerSource(page,initiator,{side,uncreated:true}),evidence=[];
 for(const carrier of ['legacy','v3']){let context=await browser.newContext();try{let p=await context.newPage();await installSource(p,data,'taker',carrier);const warm=await read(p);checked(warm,'taker',1);await reopen(p);const cold=await read(p);checked(cold,'taker',1);expect(stable(cold.report)).toEqual(stable(warm.report));const ids=await successor(p,browser);await context.close();context=ids.context;p=ids.page;expect(ids.fresh_sdk_empty).toBe(true);const next=await read(p);checked(next,'taker',2);expect(next.report.nodes.map(n=>n.lineage_id)).toContain(ids.previous);expect(next.report.lineage_id).toBe(ids.current);await reopen(p);const nextCold=await read(p);checked(nextCold,'taker',2);expect(stable(nextCold.report)).toEqual(stable(next.report));evidence.push({carrier,warm,cold,successor:next,successor_cold:nextCold,successor_context:{fresh_sdk_empty:ids.fresh_sdk_empty,occupied_target:ids.occupied_target},cold_equal:true,successor_cold_equal:true});await p.evaluate(()=>lineageView.h.close());}finally{await context.close();}}
 const owned=[];for(const carrier of ['legacy','v3'])owned.push({carrier,...await reviewNativeLineageFixture(page,browser,data,'taker',carrier,data.role)});await test.info().attach('owned-lineage-archive-history',{body:JSON.stringify({side,initiator,kind:'taker',projected:null,evidence:owned}),contentType:'application/json'});
 await test.info().attach('lineage-complete-history',{body:JSON.stringify({side,initiator,kind:'taker',projected:null,evidence}),contentType:'application/json'});
});

for(const kind of ['maker','taker'])test(`${kind} successor history reuses the same workspace through the migration graph`,async({page,browser})=>{
 test.setTimeout(180000);
 const data=kind==='maker'?await workspaceOrderSource(page,true,'SELL','maker',{unknown:true,uncreated:true,includeArchive:true}):
  await workspaceTakerSource(page,'maker',{side:'SELL',uncreated:true});
 const context=await browser.newContext();
 let next;
 try{
  const source=await context.newPage();
  await installSource(source,data,kind,'v3');
  next=await successor(source,browser);
  await next.page.evaluate(()=>{
   const original=crypto.subtle.decrypt;
   let reads=0;
   crypto.subtle.decrypt=function(algorithm,...args){
    const aad=new TextDecoder().decode(algorithm.additionalData);
    if(aad.startsWith('["Purity/WalletRecoveryWorkspace/v1",'))reads++;
    return Reflect.apply(original,this,[algorithm,...args]);
   };
   lineageView.takeWorkspaceReads=()=>{const value=reads;reads=0;return value;};
   lineageView.restoreDecrypt=()=>{crypto.subtle.decrypt=original;};
  });
  try{
   const first=await read(next.page),firstReads=await next.page.evaluate(()=>lineageView.takeWorkspaceReads());
   const second=await read(next.page),secondReads=await next.page.evaluate(()=>lineageView.takeWorkspaceReads());
   checked(first,kind,2);
   checked(second,kind,2);
   expect(stable(first.report)).toEqual(stable(second.report));
   expect([firstReads,secondReads]).toEqual([2,2]);
  }finally{await next.page.evaluate(()=>lineageView.restoreDecrypt());}
 }finally{await next?.context.close();await context.close();}
});

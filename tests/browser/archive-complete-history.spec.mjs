import {test,expect} from '@playwright/test';
import {reviewFreshRecoveryCarriers} from '../helpers/fresh-recovery-history-browser.mjs';
import {makeV2LineageFixture} from '../helpers/recovery-lineage-v2-fixture.mjs';
import {provisionMakerAccept} from '../helpers/wallet-accept-browser.mjs';

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const projected of [false,true])test(`whole archive Native ${side}/${initiator}/${projected?'projection':'legacy-ledger'} covers all owned sessions without live fallback`,async({page,browser,baseURL})=>{
 test.setTimeout(120000);await provisionMakerAccept(page,side,initiator);
 const {freshInput,...result}=await page.evaluate(async projected=>{
  const t=makerAccept,w=t.w,{BrowserWalletRecoveryArchive:R,BrowserWalletRecoveryWorkspace:W,BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),{BrowserMakerOrderJournal:M}=await import('/dist/order-journal.js'),{canonicalJson}=await import('/dist/canonical.js'),backup=new Uint8Array(32).fill(84),unlock=new Uint8Array(32).fill(71),extra=await t.maker.createSession('Participant'),journal=await t.maker.createSwapJournal(t.child.session_id,{approve:()=>true,clock:()=>t.context.now_utc});
  await journal.withWriter(async writer=>{const saved=await writer.read(),next=structuredClone(saved.snapshot);next.outbox.push({action_id:'local-pending-metadata',kind:'RECOVERY_METADATA',payload:{private_marker:'must-not-leave-page'},acknowledged:false});await writer.commit(saved.revision,next);});journal.close();
  const info=await t.maker.getSwapJournalInfo(t.child.session_id),state=await t.maker.getMakerState(t.pub.session_id),order=JSON.parse(state.ledger_json).order_id,key=await crypto.subtle.importKey('raw',unlock,'AES-GCM',false,['encrypt','decrypt']);if(projected){const p=await M.openWalletProjection(t.maker.id,t.pub.session_id,state.ledger_json,key,w,{clock:()=>t.context.now_utc,check:()=>{}});p.close();}
  const packet=JSON.parse(await t.maker.exportRecoveryArchive(backup)),encode=new TextEncoder(),bytes=s=>Uint8Array.from(s.match(/../g),h=>parseInt(h,16)),hex=b=>[...new Uint8Array(b)].map(v=>v.toString(16).padStart(2,'0')).join(''),bk=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['encrypt','decrypt']),aad=encode.encode(JSON.stringify(['Purity/LocalWalletRecoveryArchive/v1',packet.wallet_id,packet.bitcoin_profile,packet.purity_profile])),plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(packet.iv),additionalData:aad},bk,bytes(packet.ciphertext)));let body;try{body=JSON.parse(new TextDecoder().decode(plain));}finally{plain.fill(0);}
  const unknown='future/'+t.maker.id+'/'+extra.session_id+'/opaque',orphan='signing/'+t.maker.id+'/'+'fe'.repeat(32)+'/'+'ef'.repeat(32);body.session_rows.push({key:unknown,value:{private_marker:'opaque-preserved'}},{key:orphan,value:{private_marker:'orphan-preserved'}});body.session_rows.sort((a,b)=>a.key<b.key?-1:1);const seal=async value=>{const iv=crypto.getRandomValues(new Uint8Array(12));return canonicalJson({...packet,iv:hex(iv),ciphertext:hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},bk,encode.encode(canonicalJson(value))))});},archive=await seal(body),expectedRows=body.session_rows.map(r=>r.key),expectedSdk=body.sdk_rows.map(r=>r.key),expectedSessions=[t.pub.session_id,t.child.session_id,extra.session_id].sort();
  t.maker.close();t.taker.close();const source_closed=await t.maker.getPublic().then(()=>false,()=>true)&&await t.taker.getPublic().then(()=>false,()=>true);let h=await R.import(t.settings,backup,unlock,archive,w);const saved=await h.exportEncrypted(),archiveId=h.id;
  const probes=[];const inspect=async(handle)=>{const open=IDBFactory.prototype.open,transaction=IDBDatabase.prototype.transaction,lock=navigator.locks.request,fetcher=fetch,send=WebSocket.prototype.send,v={...w};let effects=0,signs=0;const deny=()=>{effects++;throw Error('whole archive accessed active runtime');};for(const name of Object.keys(v))if(/^sign_/.test(name)&&typeof v[name]==='function')v[name]=()=>{signs++;throw Error('whole archive attempted signing');};IDBFactory.prototype.open=deny;navigator.locks.request=deny;globalThis.fetch=deny;WebSocket.prototype.send=deny;IDBDatabase.prototype.transaction=function(names,mode,...rest){if(mode!==undefined&&mode!=='readonly')return deny();return transaction.call(this,names,mode,...rest);};try{return {review:await handle.reviewArchiveHistory(v),effects,signs};}finally{probes.push({effects,signs});IDBFactory.prototype.open=open;IDBDatabase.prototype.transaction=transaction;navigator.locks.request=lock;globalThis.fetch=fetcher;WebSocket.prototype.send=send;}};
  let warm,cold,missing,omission_rejected=false;const rejected=[];try{warm=await inspect(h);if(saved!==await h.exportEncrypted())throw Error('review mutated source');h.close();h=await R.open(archiveId,t.settings,backup,unlock,w);cold=await inspect(h);}finally{h.close();}
  const incomplete=structuredClone(body),row=incomplete.sdk_rows.find(r=>r.key===info.namespace);row.value=null;const incompletePacket=await seal(incomplete);
  let absent=await R.import(t.settings,backup,unlock,incompletePacket,w);
  let workspacePacket,missingArchiveId;
  try{
   missing=(await inspect(absent)).review;
   missingArchiveId=absent.id;
   workspacePacket=await absent.exportWorkspace();
  }finally{absent.close();}
  const workspace=await W.import(t.settings,backup,unlock,workspacePacket,w);
  const workspaceId=workspace.id;
  const carriers=[{kind:'archive',packet:incompletePacket,id:missingArchiveId},{kind:'workspace',packet:workspacePacket,id:workspaceId}];
  try{
   const legacy=await workspace.exportLineage(w);
   const prior=await L.import(t.settings,backup,unlock,legacy,w);
   const priorId=prior.id;
   prior.close();
   const v3=await workspace.exportBundle(w);
   const current=await L.import(t.settings,backup,unlock,v3,w);
   try{
    carriers.push({kind:'legacy',id:priorId,packet:legacy,format:'purity-wallet-recovery-lineage-v1',version:'1'},
     {kind:'v3',id:current.id,packet:v3,format:'purity-wallet-recovery-bundle-v3',version:'3',prior:{id:priorId,packet:legacy}});
   }finally{current.close();}
  }finally{workspace.close();}
  const freshInput={carriers,settings:t.settings,walletId:packet.wallet_id,sessionId:t.child.session_id,
   archiveId:missingArchiveId,workspaceId,backupBytes:Array.from(backup),unlockBytes:Array.from(unlock),
   missingSdk:{namespace:info.namespace,unknown,orphan,unknownSession:extra.session_id,orphanSession:'fe'.repeat(32)}};
  const omitted=structuredClone(body);omitted.sdk_rows=omitted.sdk_rows.filter(r=>r.key!==info.namespace);absent=await R.import(t.settings,backup,unlock,await seal(omitted),w);try{await inspect(absent);}catch{omission_rejected=true;}finally{absent.close();}
  for(const kind of projected?['sdk-cipher','projection-cipher']:['sdk-cipher']){const changed=structuredClone(body),row=changed.sdk_rows.find(r=>kind==='sdk-cipher'?r.key===info.namespace:r.key.startsWith('wallet-order:'));row.value.ciphertext=(row.value.ciphertext.startsWith('00')?'01':'00')+row.value.ciphertext.slice(2);const bad=await R.import(t.settings,backup,unlock,await seal(changed),w);try{await inspect(bad);rejected.push({kind,rejected:false});}catch{rejected.push({kind,rejected:true});}finally{bad.close();}}
  return {freshInput,source_closed,warm,cold,missing,omission_rejected,rejected,probes,expectedRows,expectedSdk,expectedSessions,unknown,orphan,namespace:info.namespace,parent:t.pub.session_id,child:t.child.session_id,order};
 },projected);
 expect(result.probes.length).toBe(projected?6:5);expect(result.probes.every(p=>p.effects===0&&p.signs===0)).toBe(true);expect(result.rejected).toHaveLength(projected?2:1);expect(result.rejected.every(r=>r.rejected)).toBe(true);expect(result.source_closed).toBe(true);expect(result.omission_rejected).toBe(true);for(const entry of [result.warm,result.cold]){expect(entry.effects).toBe(0);expect(entry.signs).toBe(0);const r=entry.review;expect(r.sessions.map(s=>s.session_id)).toEqual(result.expectedSessions);expect(r.session_rows.map(r=>r.key)).toEqual(result.expectedRows);expect(r.sdk_rows.map(r=>r.key)).toEqual(result.expectedSdk);expect(r.unreviewed_session_rows).toEqual([result.unknown,result.orphan].sort());expect(r.orphan_session_rows).toEqual([result.orphan]);expect(r.unreviewed_sdk_rows).toEqual([]);expect(r.sessions.find(s=>s.session_id===result.child)).toMatchObject({sdk_status:'verified',sdk_outbox_total:1,sdk_outbox_pending:1});expect(r.orders).toHaveLength(1);expect(r.orders[0]).toMatchObject({parent_session_id:result.parent,order_id:result.order,projection_status:projected?'verified':'absent'});expect(r.sdk_rows.find(s=>s.key===result.namespace)).toMatchObject({status:'verified',outbox_total:1,outbox_pending:1});expect(r.recovery_only).toBe(true);for(const flag of ['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])expect(r[flag]).toBe(false);for(const text of ['seed_hex','secret_hex','identity_key_hex','encryption_key_hex','key_hex','signed_context_json','ledger_json','must-not-leave-page','opaque-preserved','orphan-preserved','"value":'])expect(JSON.stringify(r)).not.toContain(text);}
 const {evaluated_at_utc:current,...cold}=result.cold.review,{evaluated_at_utc:previous,...warm}=result.warm.review;expect(cold).toEqual(warm);expect(BigInt(current)>=BigInt(previous)).toBe(true);expect(result.missing.sessions.find(s=>s.session_id===result.child)).toMatchObject({sdk_status:'missing',sdk_outbox_total:null,sdk_outbox_pending:null});expect(result.missing.sdk_rows.find(s=>s.key===result.namespace)).toMatchObject({status:'missing',checkpoint:null,funding_released:null,secret_exposure_possible:null,settled:null});
 const {carriers,...fixture}=freshInput;
 const legacy=carriers.find(carrier=>carrier.kind==='legacy');
 const v2=await page.evaluate(makeV2LineageFixture,{packet:legacy.packet,id:legacy.id,backupBytes:fixture.backupBytes});
 carriers.splice(3,0,v2);
 const fresh=await reviewFreshRecoveryCarriers(browser,baseURL,carriers,fixture);
 const historyCounts={archive:0,workspace:1,legacy:2,'legacy-v2':3,v3:3};
 expect(fresh).toEqual(Object.entries(historyCounts).map(([kind,historyCount])=>({
  kind,fresh:true,isolated:true,closed:true,exact_bytes:true,identity:true,no_authority:true,effects:0,
  predecessor_exact:true,missing_baselines:Array(historyCount).fill(true),
  rows:Array(Math.max(1,historyCount)).fill({missing_original:true,unknown:true,orphan:true}),
 })));
 await test.info().attach('fresh-missing-sdk-history',{body:JSON.stringify({side,initiator,projected,fresh}),contentType:'application/json'});
 await test.info().attach('archive-complete-history',{body:JSON.stringify({side,initiator,projected,...result,cold_equal:true}),contentType:'application/json'});
});

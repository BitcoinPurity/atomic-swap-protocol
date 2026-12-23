import {reviewOwnedLineageArchiveHistory} from '../helpers/lineage-archive-history-browser.mjs';
import {reviewOwnedWorkspaceArchiveHistory} from '../helpers/workspace-archive-history-browser.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {prepareOwnedArchiveHistory,reviewOwnedArchiveHistory} from '../helpers/funded-archive-history-browser.mjs';
import {verifyWholeArchiveHistory} from '../helpers/funded-archive-history-proof.mjs';
async function setup(page){await loadTradingPage(page);await page.evaluate(async()=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:Wallet,BrowserWalletRecoveryArchive:Recovery}=await import('/dist/local-wallet.js');window.fundsHistoryTest={w,Wallet,Recovery,unlock:new Uint8Array(32).fill(71),backup:new Uint8Array(32).fill(72),settings:{version:'1',network:'regtest',relays:['wss://relay-a.example/ws','wss://relay-b.example/ws'],bitcoin_chain:'https://chain-a.example/api',purity_chain:'https://chain-b.example/api',bitcoin_profile:'11'.repeat(32),purity_profile:'22'.repeat(32)}};});}
test('unbound archived session history is readonly and missing SDK never grants an unfunded or recovery result',async({page})=>{await setup(page);const result=await page.evaluate(async()=>{const t=fundsHistoryTest,w=await t.Wallet.create(t.settings,t.unlock,t.w),session=await w.createSession('Initiator'),archive=await w.exportRecoveryArchive(t.backup),h=await t.Recovery.import(t.settings,t.backup,t.unlock,archive,t.w),review=await h.reviewWalletHistory(session.session_id,t.w),unchanged=archive===await h.exportEncrypted();h.close();w.close();return {review,unchanged};});expect(result.unchanged).toBe(true);expect(result.review).toMatchObject({format:'purity-local-wallet-recovery-funds-history-v1',sdk_present:false,signatures:[],disclosures:[],unreviewed_rows:[],records_validated:false,source_latestness_verified:false,recovery_only:true,funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false});});

import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionParticipantRedeemUI} from '../helpers/wallet-participant-redeem-ui.mjs';
async function readFreshPendingFunds({settings,walletId,sessionId,archiveId,workspaceId,carrier,signing,disclosure,unlockHex}){
 const w=await import('/wasm/purity_wasm.js');
 await w.default();
 const {BrowserWalletRecoveryArchive:Archive,BrowserWalletRecoveryWorkspace:Workspace,BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
 const {kind,packet,id,version}=carrier;
 const database=kind==='archive'?'purity-local-wallet-recovery-quarantine-v1':'purity-wallet-recovery-workspaces-v1';
 const Type=kind==='archive'?Archive:kind==='workspace'?Workspace:Lineage;
 const backup=new Uint8Array(32).fill(75),unlock=Uint8Array.from(unlockHex.match(/../g),x=>parseInt(x,16));
 const fresh=(await indexedDB.databases()).length===0&&localStorage.length===0&&sessionStorage.length===0;
 if(!fresh)throw Error('fresh recovery context contains prior state');
 const open=IDBFactory.prototype.open,transaction=IDBDatabase.prototype.transaction,fetcher=fetch,socket=WebSocket,send=socket.prototype.send;
 let effects=0,importing=true,handle;
 const deny=()=>{effects++;throw Error('fresh funds recovery attempted a runtime side effect');};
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
 try {
  const imported=await Type.import(settings,backup,unlock,packet,verifier,{expected_digest:id});
  imported.close();
  importing=false;
  const closed=await imported.exportEncrypted().then(()=>false,()=>true);
  handle=await Type.open(id,settings,backup,unlock,verifier);
  const exact_bytes=await handle.exportEncrypted()===packet;
  const report=kind==='archive'?await handle.reviewArchiveHistory(verifier):kind==='workspace'?
   await handle.reviewWorkspaceHistory(verifier):await handle.reviewLineageHistory();
  const flags=['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'];
  const archives=[],workspaceReports=[];
  let carrierIdentity=true;
  if(version){
   const source=report.source_workspaces.find(row=>row.workspace_id===workspaceId)?.history;
   const root=report.nodes.find(row=>row.lineage_id===id);
   carrierIdentity=JSON.parse(packet).format===carrier.format&&report.lineage_id===id&&report.archive_id===archiveId&&
    report.wallet_id===walletId&&report.container_authenticated===true&&root?.container_authenticated===true&&
    root.source_workspace_id===workspaceId&&root.backup_version===version;
   workspaceReports.push(source,root.history);
   if(carrier.prior){
    const prior=report.nodes.find(node=>node.lineage_id===carrier.prior);
    carrierIdentity=carrierIdentity&&report.nodes.length===2&&prior?.container_authenticated===true&&
     prior.source_workspace_id===workspaceId&&prior.backup_version==='1';
    workspaceReports.push(prior?.history);
   }
  }else if(kind==='workspace'){
   carrierIdentity=report.workspace_id===workspaceId;
   workspaceReports.push(report);
  }else{
   archives.push(report);
  }
  archives.push(...workspaceReports.map(r=>r.original_archive));
  const identity=carrierIdentity&&workspaceReports.every(r=>r?.archive_id===archiveId&&r.wallet_id===walletId&&
   r.workspace_authenticated===true&&r.root_authenticated===true)&&archives.every(r=>
   r.archive_id===archiveId&&r.wallet_id===walletId&&r.archive_authenticated===true&&r.root_authenticated===true);
  const no_authority=[report,...workspaceReports,...archives].every(r=>r.recovery_only===true&&flags.every(flag=>r[flag]===false));
  const rows=archives.map(r=>{
   const selectedSession=r.sessions.find(s=>s.session_id===sessionId);
   const signature=selectedSession?.funds_history.signatures.find(s=>s.nonce===signing.nonce);
   const sent=selectedSession?.funds_history.disclosures.find(s=>s.nonce===disclosure.nonce);
   return {
    signing:signature?.status==='approved'&&signature.unresolved===true&&signature.txid===null,
    disclosure:sent?.status==='attempted'&&sent.unresolved===true&&sent.result_state===null,
    authenticated_rows:[signing.key,disclosure.key].every((key,index)=>r.session_rows.some(row=>
     row.key===key&&row.session_id===sessionId&&row.status==='verified'&&
     row.record_status===['approved','attempted'][index]&&row.unresolved===true)),
   };
  });
  const databases=await indexedDB.databases();
  const isolated=databases.length===1&&databases[0].name===database&&localStorage.length===0&&sessionStorage.length===0;
  return {kind,fresh,isolated,closed,exact_bytes,identity,no_authority,effects,rows};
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
for(const [side,party] of [['SELL','maker'],['BUY','taker']])test(`owned funds history ${side}/${party} validates both parties and preserves unknown signing without active-store reads`,async({page,context,browser,baseURL})=>{
 test.setTimeout(300000);const service=await walletWatchServers();try{const f=await provisionParticipantRedeemUI(page,context,service,side,party),results=[],participant=f.participant;await participant.locator('#participant-redeem-stage').click();await participant.getByRole('button',{name:'Approve Preparation of Participant candidate for conversion',exact:true}).click();await participant.getByRole('button',{name:'Approve signature',exact:true}).click();await expect(participant.locator('#participant-redeem-status')).toContainText('Original redeem candidate saved');service.setFundingSummary(await participant.evaluate(()=>window.participantRedeemSummary));await participant.locator('#participant-redeem-send').click();await participant.getByRole('button',{name:'Approve Disclose Participant’s original redeem transaction',exact:true}).click();await participant.getByRole('button',{name:'Approve Broadcast of Participant’s original exchange transactions',exact:true}).click();await expect(participant.locator('#participant-redeem-status')).toContainText('reported receipt of the Participant original redeem transaction');await f.hold(async()=>{for(const name of ['maker','taker'])results.push(await f.pages[name].evaluate(async actor=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:Wallet,BrowserWalletRecoveryArchive:Recovery}=await import('/dist/local-wallet.js'),{canonicalJson}=await import('/dist/canonical.js'),settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),unhex=h=>Uint8Array.from(h.match(/../g),x=>parseInt(x,16)),hex=b=>[...b].map(x=>x.toString(16).padStart(2,'0')).join(''),unlock=unhex(actor.unlock),backup=new Uint8Array(32).fill(75),wallet=await Wallet.open(actor.id,settings,unlock,w),archive=await wallet.exportRecoveryArchive(backup),binding=await wallet.getBinding(actor.session.session_id),h=await Recovery.import(settings,backup,unlock,archive,w),get=IDBObjectStore.prototype.get;let reads=0,review,error;IDBObjectStore.prototype.get=function(...args){if(['purity-local-wallet-v1','purity-local-wallet-sessions-v1','purity-swap-browser-v1'].includes(this.transaction.db.name)){reads++;throw Error('active funds history fallback');}return get.apply(this,args);};try{review=await h.reviewWalletHistory(actor.session.session_id,w);}catch(e){error=String(e?.message??e);}finally{IDBObjectStore.prototype.get=get;}const exact=archive===await h.exportEncrypted();h.close();
 const e=JSON.parse(archive),backupKey=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['encrypt','decrypt']),unlockKey=await crypto.subtle.importKey('raw',unlock,'AES-GCM',false,['encrypt','decrypt']),aad=new TextEncoder().encode(JSON.stringify(['Purity/LocalWalletRecoveryArchive/v1',actor.id,e.bitcoin_profile,e.purity_profile])),body=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(e.iv),additionalData:aad},backupKey,unhex(e.ciphertext)))),seal=async b=>{const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},backupKey,new TextEncoder().encode(canonicalJson(b)));return canonicalJson({...e,iv:hex(iv),ciphertext:hex(new Uint8Array(ciphertext))});},selected=body.session_rows.find(r=>r.key.startsWith('signing/'+actor.id+'/'+actor.session.session_id+'/')),session=body.session_rows.find(r=>r.key===actor.id+'/'+actor.session.session_id).value,rawSession=session.session??session,record=selected.value,signingAad=new TextEncoder().encode(JSON.stringify(['Purity/LocalWalletSigning/v1',rawSession.root_hash,actor.id,actor.session.session_id,record.binding_id,record.nonce])),signed=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(record.iv),additionalData:signingAad},unlockKey,unhex(record.ciphertext))));signed.status='approved';signed.signed_at_utc=null;signed.result_json=null;const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:signingAad},unlockKey,new TextEncoder().encode(JSON.stringify(signed))),unknown=structuredClone(body);unknown.session_rows.find(r=>r.key===selected.key).value={...record,iv:hex(iv),ciphertext:hex(new Uint8Array(ciphertext))};const orphan='future-record/'+actor.id+'/'+actor.session.session_id+'/orphan';unknown.session_rows.push({key:orphan,value:{format:'opaque-preserve',ciphertext:'00'.repeat(16)}});unknown.session_rows.sort((a,b)=>a.key<b.key?-1:1);const u=await Recovery.import(settings,backup,unlock,await seal(unknown),w);let unknownReview;try{unknownReview=await u.reviewWalletHistory(actor.session.session_id,w);}finally{u.close();}
 const unknownSend=structuredClone(body),disclosureRow=unknownSend.session_rows.find(r=>r.key.startsWith('funding-disclosure/'+actor.id+'/'+actor.session.session_id+'/')),d=disclosureRow.value,route=disclosureRow.key.split('/').at(-1),disclosureAad=new TextEncoder().encode(JSON.stringify(['Purity/LocalWalletAccept/v1',rawSession.root_hash,actor.id,actor.session.session_id,d.format,binding.trade_id+'/'+route]));const sourceBody=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(d.iv),additionalData:disclosureAad},unlockKey,unhex(d.ciphertext))));sourceBody.status='attempted';sourceBody.closed_at_utc=null;sourceBody.result=null;const di=crypto.getRandomValues(new Uint8Array(12)),dc=await crypto.subtle.encrypt({name:'AES-GCM',iv:di,additionalData:disclosureAad},unlockKey,new TextEncoder().encode(JSON.stringify(sourceBody)));disclosureRow.value={...d,iv:hex(di),ciphertext:hex(new Uint8Array(dc))};const du=await Recovery.import(settings,backup,unlock,await seal(unknownSend),w);let unknownDisclosure;try{unknownDisclosure=(await du.reviewWalletHistory(actor.session.session_id,w)).disclosures.some(r=>r.status==='attempted'&&r.unresolved===true);}finally{du.close();}
 const {BrowserWalletRecoveryWorkspace:Workspace,BrowserWalletRecoveryLineage:Lineage}=await import('/dist/local-wallet.js');
 unknownSend.session_rows.find(r=>r.key===selected.key).value=unknown.session_rows.find(r=>r.key===selected.key).value;
 const pendingPacket=await seal(unknownSend),pendingArchive=await Recovery.import(settings,backup,unlock,pendingPacket,w);
 const pendingArchiveId=pendingArchive.id;
 let workspacePacket;
 try {
  workspacePacket=await pendingArchive.exportWorkspace();
 } finally {
  pendingArchive.close();
 }
 const workspace=await Workspace.import(settings,backup,unlock,workspacePacket,w);
 const workspaceId=workspace.id;
 let legacyPacket,bundlePacket;
 try {
  legacyPacket=await workspace.exportLineage(w);
  bundlePacket=await workspace.exportBundle(w);
 } finally {
  workspace.close();
 }
 const carriers=[
  {kind:'archive',id:pendingArchiveId,packet:pendingPacket},
  {kind:'workspace',id:workspaceId,packet:workspacePacket},
  {kind:'legacy',packet:legacyPacket,format:'purity-wallet-recovery-lineage-v1',version:'1'},
  {kind:'v3',packet:bundlePacket,format:'purity-wallet-recovery-bundle-v3',version:'3'},
 ];
 for(const carrier of carriers.slice(2)){
  const imported=await Lineage.import(settings,backup,unlock,carrier.packet,w);
  carrier.id=imported.id;
  imported.close();
 }
 const {lineageAad}=await import('/dist/wallet-recovery-lineage.js');
 const legacy=carriers[2],legacyEnvelope=JSON.parse(legacy.packet);
 const legacyPlain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(legacyEnvelope.iv),
  additionalData:lineageAad(legacyEnvelope)},backupKey,unhex(legacyEnvelope.ciphertext)));
 try {
  // Keep the original workspace and v1 ancestor in a v2 history-only fixture.
  const legacyBody=JSON.parse(new TextDecoder().decode(legacyPlain));
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const v2={...legacyEnvelope,format:'purity-wallet-recovery-lineage-v2',iv:hex(iv)};
  const v2Body={...legacyBody,format:'purity-wallet-recovery-lineage-body-v2',prior_backups:[{
   key:'lineage/'+legacy.id,value:{format:'purity-wallet-recovery-lineage-quarantine-v1',id:legacy.id,backup:legacy.packet},
  }]};
  const encoded=new TextEncoder().encode(canonicalJson(v2Body));
  try {
   v2.ciphertext=hex(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:lineageAad(v2)},backupKey,encoded)));
  } finally {
   encoded.fill(0);
  }
  const packet=canonicalJson(v2);
  const imported=await Lineage.import(settings,backup,unlock,packet,w);
  carriers.splice(3,0,{kind:'legacy-v2',id:imported.id,packet,format:v2.format,version:'2',prior:legacy.id});
  imported.close();
 } finally {
  legacyPlain.fill(0);
 }
 const pendingSource={
  settings,walletId:actor.id,sessionId:actor.session.session_id,archiveId:pendingArchiveId,workspaceId,carriers,
  signing:{key:selected.key,nonce:signed.body.nonce},disclosure:{key:disclosureRow.key,nonce:sourceBody.nonce},
 };

 const corrupt=structuredClone(body),bad=corrupt.session_rows.find(r=>r.key===selected.key).value;bad.ciphertext=(bad.ciphertext[0]==='0'?'1':'0')+bad.ciphertext.slice(1);const c=await Recovery.import(settings,backup,unlock,await seal(corrupt),w);let rejected=false;try{await c.reviewWalletHistory(actor.session.session_id,w);}catch{rejected=true;}finally{c.close();}const missing=structuredClone(body);missing.sdk_rows=missing.sdk_rows.map(r=>/^[0-9a-f]{64}$/.test(r.key)?{...r,value:null}:r);const m=await Recovery.import(settings,backup,unlock,await seal(missing),w);let missingReview;try{missingReview=await m.reviewWalletHistory(actor.session.session_id,w);}finally{m.close();wallet.close();}return {review,error,reads,exact,unknownDisclosure,pendingSource,unknown:unknownReview.signatures.some(s=>s.status==='approved'&&s.unresolved===true),orphan:unknownReview.unreviewed_rows.includes(orphan),rejected,missing:missingReview.sdk_present===false&&missingReview.signatures.every(s=>s.sdk_transaction_reference===false)};},f.parties[name]));});for(const r of results){expect(r.error).toBeUndefined();expect(r.reads).toBe(0);expect(r.exact&&r.unknown&&r.unknownDisclosure&&r.orphan&&r.rejected&&r.missing).toBe(true);expect(r.review.sdk_present).toBe(true);expect(r.review.signatures.length).toBeGreaterThanOrEqual(1);expect(r.review.disclosures.length).toBeGreaterThanOrEqual(2);expect(r.review.signatures.every(s=>s.status==='signed'&&s.sdk_transaction_reference===true)).toBe(true);expect(r.review.disclosures.every(s=>s.sdk_transaction_reference===true)).toBe(true);for(const k of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])expect(r.review[k]).toBe(false);}
 const freshReports=[];
 const expectedCarriers=['archive','workspace','legacy','legacy-v2','v3'];
 for(const [index,name] of ['maker','taker'].entries()){
  const {pendingSource}=results[index];
  expect(pendingSource.carriers.map(carrier=>carrier.kind)).toEqual(expectedCarriers);
  const reports=[];
  for(const carrier of pendingSource.carriers){
   const fresh=await browser.newContext({baseURL,storageState:{cookies:[],origins:[]}});
   try {
    const target=await fresh.newPage();
    await target.route('**/dist/trading.js',route=>route.abort());
    await loadTradingPage(target,baseURL);
    const {carriers,...source}=pendingSource;
    const report=await target.evaluate(readFreshPendingFunds,{...source,carrier,unlockHex:f.parties[name].unlock});
    expect(report).toEqual({
     kind:carrier.kind,
     fresh:true,isolated:true,closed:true,exact_bytes:true,identity:true,no_authority:true,effects:0,
     rows:Array(carrier.prior?3:carrier.version?2:1).fill({signing:true,disclosure:true,authenticated_rows:true}),
    });
    reports.push(report);
   } finally {
    await fresh.close();
   }
  }
  freshReports.push(reports);
 }
 await test.info().attach('pending-funds-fresh-proof',{body:JSON.stringify(freshReports),contentType:'application/json'});
 }finally{service.close();}
});

import {prepareOwnedFeeSend} from '../helpers/wallet-funding-fee-send.mjs';
for(const kind of ['CPFP','CANCEL'])test(`archived ${kind} own fee signature and disclosure use original binding context`,async({page,browser})=>{
 test.setTimeout(300000);const service=await walletWatchServers();try{await prepareOwnedFeeSend(page,service,'SELL','maker');const result=await page.evaluate(async kind=>{const f=walletFunding,o=ownedFee,stop=new AbortController();await f.runSwapWatch({signal:stop.signal,observe:async(_s,a)=>{await o.stage(a,kind);await a.dispatchFundingFee({...o.dispatch,approve:()=>true,approveDisclosure:()=>true});stop.abort();}});const {BrowserWalletRecoveryArchive:Recovery}=await import('/dist/local-wallet.js'),archive=await f.wallet.exportRecoveryArchive(new Uint8Array(32).fill(75)),unlock=new Uint8Array(32).fill(f.wallet===makerAccept.maker?71:72),h=await Recovery.import(makerAccept.settings,new Uint8Array(32).fill(75),unlock,archive,makerAccept.w);try{return await h.reviewWalletHistory(f.id,makerAccept.w);}finally{h.close();}},kind);const sign=result.signatures.find(s=>s.operation==='SIGN_FUNDING_FEE'),sent=result.disclosures.find(d=>d.kind==='funding-fee');expect(sign.status).toBe('signed');expect(sign.sdk_transaction_reference).toBe(true);expect(sent.status).toBe('completed');expect(sent.sdk_transaction_reference).toBe(true);expect(result.recovery_reactivated).toBe(false);
 const actor=await page.evaluate(async()=>{const f=walletFunding,t=makerAccept,session=await f.wallet.getSession(f.id),actor={id:f.wallet.id,unlock:'47'.repeat(32),session:{session_id:f.id,role:session.role}};localStorage.setItem('purity-trading-public-v1',JSON.stringify({...t.settings,relays:f.urls,bitcoin_chain:f.configs.bitcoin.endpoint,purity_chain:f.configs.purity.endpoint}));localStorage.setItem('purity-wallet-selected-v1',actor.id);t.maker.close();t.taker.close();return actor;});
 await page.reload();await expect(page.locator('#wallet-id option[value="'+actor.id+'"]')).toHaveCount(1);await page.locator('#wallet-id').selectOption(actor.id);await page.getByLabel('Wallet unlock key').fill(actor.unlock);await page.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet unlocked');await page.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet locked');
 await prepareOwnedArchiveHistory(page,actor);const proof=await reviewOwnedArchiveHistory(page);Object.assign(proof.expected,{funding_released:true,required_families:['signing','funding-fee-disclosure'],record_counts:{'funding-fee-disclosure':1},controls:[],disclosures:[{kind:'funding-fee',txid:sent.txid}]});verifyWholeArchiveHistory(proof);proof.workspace=await reviewOwnedWorkspaceArchiveHistory(page,proof);
 const lineage=[];for(const carrier of ['legacy','v3'])lineage.push({carrier,...await reviewOwnedLineageArchiveHistory(page,browser,proof,carrier)});await test.info().attach('fee-owned-lineage-history',{body:JSON.stringify({kind,evidence:lineage}),contentType:'application/json'});
 await test.info().attach('fee-whole-archive-history',{body:Buffer.from(JSON.stringify({kind,proof})),contentType:'application/json'});
 }finally{service.close();}
});

import {provisionRefundUI} from '../helpers/wallet-refund-ui.mjs';
test('archived both-leg refund signatures and disclosure history remain readonly after timeout',async({page,context,browser})=>{
 test.setTimeout(600000);const service=await walletWatchServers();try{const f=await provisionRefundUI(page,context,service,'SELL','maker');for(const p of f.pagesArray){await p.locator('#refund-prepare').click();await p.getByRole('button',{name:'Approve signature',exact:true}).click();await expect(p.locator('#refund-status')).toContainText('Original refund signature saved');await p.locator('#refund-queue').click();await p.getByRole('button',{name:'Approve Queue the original refund transaction',exact:true}).click();await expect(p.locator('#refund-status')).toContainText('queued independently');service.setFundingSummary(await p.evaluate(()=>window.refundSummary));await p.locator('#refund-broadcast').click();await p.getByRole('button',{name:'Approve Disclose your signed refund transaction',exact:true}).click();await p.getByRole('button',{name:'Approve Broadcast the original refund transaction',exact:true}).click();await expect(p.locator('#refund-status')).toContainText('reported receipt of the original refund transaction');}
 await f.hold(async()=>{for(const name of ['maker','taker']){const result=await f.pages[name].evaluate(async actor=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:Wallet,BrowserWalletRecoveryArchive:Recovery}=await import('/dist/local-wallet.js'),settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),unlock=Uint8Array.from(actor.unlock.match(/../g),x=>parseInt(x,16)),backup=new Uint8Array(32).fill(75),wallet=await Wallet.open(actor.id,settings,unlock,w);try{const text=await wallet.exportRecoveryArchive(backup),h=await Recovery.import(settings,backup,unlock,text,w);try{return await h.reviewWalletHistory(actor.session.session_id,w);}finally{h.close();}}finally{wallet.close();}},f.parties[name]);expect(result.signatures.some(s=>s.operation==='SIGN_HTLC_SPEND'&&s.sdk_transaction_reference)).toBe(true);expect(result.disclosures.some(d=>d.kind==='refund'&&d.status==='completed'&&d.sdk_transaction_reference)).toBe(true);expect(result.recovery_reactivated).toBe(false);}});
 const wholeArchives=[];
 const lineageProofs=[];
 for(const name of ['maker','taker']){
  const owned=f.pages[name];await owned.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();await expect(owned.locator('#wallet-watch-status')).toContainText('Stopped');await owned.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(owned.locator('#wallet-status')).toContainText('Wallet locked');
 }
 for(const name of ['maker','taker']){
  const owned=f.pages[name],txid=await owned.evaluate(()=>window.refundSummary.txid);await prepareOwnedArchiveHistory(owned,f.parties[name]);const proof=await reviewOwnedArchiveHistory(owned);
  Object.assign(proof.expected,{funding_released:true,required_families:['signing','refund-disclosure'],record_counts:{'refund-disclosure':1},controls:[],disclosures:[{kind:'refund',txid}]});verifyWholeArchiveHistory(proof);proof.workspace=await reviewOwnedWorkspaceArchiveHistory(owned,proof);wholeArchives.push({party:name,...proof});
  const evidence=[];for(const carrier of ['legacy','v3'])evidence.push({carrier,...await reviewOwnedLineageArchiveHistory(owned,browser,proof,carrier)});lineageProofs.push({party:name,evidence});
 }
 await test.info().attach('refund-owned-lineage-history',{body:JSON.stringify({proofs:lineageProofs}),contentType:'application/json'});
 await test.info().attach('refund-whole-archive-history',{body:Buffer.from(JSON.stringify({proofs:wholeArchives})),contentType:'application/json'});
 }finally{service.close();}
});

test('history review captures original signal/verifier and rejects changed or closed archive source',async({page})=>{await setup(page);const result=await page.evaluate(async()=>{const t=fundsHistoryTest,w=await t.Wallet.create(t.settings,t.unlock,t.w),s=await w.createSession('Participant'),text=await w.exportRecoveryArchive(t.backup),h=await t.Recovery.import(t.settings,t.backup,t.unlock,text,t.w),decrypt=crypto.subtle.decrypt.bind(crypto.subtle),deny=async fn=>{try{await fn();return false;}catch{return true;}},stop=new AbortController(),options={signal:stop.signal};let once=false;crypto.subtle.decrypt=async function(...args){if(!once){once=true;options.signal=new AbortController().signal;stop.abort();}return decrypt(...args);};let cancelled;try{cancelled=await deny(()=>h.reviewWalletHistory(s.session_id,t.w,options));}finally{crypto.subtle.decrypt=decrypt;}const verifier={...t.w};once=false;crypto.subtle.decrypt=async function(...args){if(!once){once=true;verifier.derive_wallet_signer_public=()=>{throw Error('changed verifier');};}return decrypt(...args);};let captured;try{captured=(await h.reviewWalletHistory(s.session_id,verifier)).funds_history_authenticated;}finally{crypto.subtle.decrypt=decrypt;}
 const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-local-wallet-recovery-quarantine-v1',1);q.onsuccess=()=>resolve(q.result);q.onerror=reject;});once=false;crypto.subtle.decrypt=async function(...args){if(!once){once=true;await new Promise((resolve,reject)=>{const tx=db.transaction('archives','readwrite'),store=tx.objectStore('archives'),q=store.get(h.id);q.onsuccess=()=>store.put({...q.result,archive:' '+q.result.archive},h.id);tx.oncomplete=resolve;tx.onabort=reject;});}return decrypt(...args);};let changed;try{changed=await deny(()=>h.reviewWalletHistory(s.session_id,t.w));}finally{crypto.subtle.decrypt=decrypt;db.close();h.close();}const closed=await deny(()=>h.reviewWalletHistory(s.session_id,t.w));w.close();return {cancelled,captured,changed,closed};});expect(result).toEqual({cancelled:true,captured:true,changed:true,closed:true});});

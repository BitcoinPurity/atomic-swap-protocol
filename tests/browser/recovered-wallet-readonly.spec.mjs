import {test,expect} from '@playwright/test';
import {recoveredWalletSource,loadRecoveredWalletFixture} from '../helpers/recovered-wallet.mjs';

test('a late replacement of an ordinary public getter cannot leak the inner wallet or create a recovered session',async({page,browser})=>{
 test.setTimeout(180000);const data=await recoveredWalletSource(page),context=await browser.newContext();try{
  const p=await context.newPage();await loadRecoveredWalletFixture(p,data);const r=await p.evaluate(async()=>{
   const t=recoveredFixture,W=t.m.BrowserLocalWallet,h=await W.openRecovered(t.data.record.id,t.data.settings,t.unlock(),t.w),original=W.prototype.getPublic;W.prototype.getPublic=async function(){return this;};
   try{const value=await h.getPublic(),leaked=value instanceof W;let created=false;if(leaked){try{await value.createSession('Participant');created=true;}catch{}}return {leaked,created,publicMatches:JSON.stringify(value)===JSON.stringify(t.data.publicValue)};}finally{W.prototype.getPublic=original;h.close();t.close();}
  });expect(r).toEqual({leaked:false,created:false,publicMatches:true});
 }finally{await context.close();}
});

for(const bound of [false,true])test(`recovered root readonly view preserves actual ${bound?'bound creator':'uncreated'} sessions and cannot become an ordinary wallet`,async({page,browser})=>{
 test.setTimeout(180000);const data=await recoveredWalletSource(page,{bound}),context=await browser.newContext();try{
  const p=await context.newPage();await loadRecoveredWalletFixture(p,data);const result=await p.evaluate(async()=>{
   const t=recoveredFixture;let ordinary=false;try{await t.m.BrowserLocalWallet.open(t.data.record.id,t.data.settings,t.unlock(),t.w);}catch{ordinary=true;}
   const fetcher=fetch;let network=0;globalThis.fetch=()=>{network++;throw Error('readonly wallet cannot use chain services');};let h;
   try{h=await t.m.BrowserLocalWallet.openRecovered(t.data.record.id,t.data.settings,t.unlock(),t.w);const info=await h.getRecoveryInfo(),sessions=await h.listSessions(),publicValue=await h.getPublic(),one=await h.getSession(sessions[0].session_id),binding=t.data.child?await h.getBinding(t.data.child):await h.getBinding(sessions[0].session_id),origin=t.data.child?await h.getSwapJournalInfo(t.data.child):null,list=await t.m.BrowserLocalWallet.list();return {ordinary,info,sessions,publicValue,one,binding,origin,list,network,exact:await h.exportEncrypted()===t.data.exact,normalInstance:h instanceof t.m.BrowserLocalWallet,methods:['createSession','createMakerOrder','createTake','createAccept','createSwapJournal','openSwapJournal','watchCreatedSwap','signFunding','signHtlcSpend','exportRecoveryArchive'].every(k=>typeof h[k]==='undefined')};}
   finally{h?.close();globalThis.fetch=fetcher;t.close();}
  });
  expect(result.ordinary&&result.exact&&result.methods).toBe(true);expect(result.normalInstance).toBe(false);expect(result.network).toBe(0);expect(result.publicValue).toEqual(data.publicValue);expect(result.sessions).toEqual(data.sessions);expect(result.one).toEqual(data.sessions[0]);expect(result.binding).toEqual(data.binding);expect(result.origin).toEqual(data.origin);
  expect(result.list).toEqual([{id:data.record.id,bitcoin_profile:data.settings.bitcoin_profile,purity_profile:data.settings.purity_profile,recovery_only:true}]);
  expect(result.info).toMatchObject({format:'purity-local-wallet-recovered-info-v1',wallet_id:data.record.id,metadata_authenticated:true,source_file_revalidated:false,sdk_state_revalidated:false,installation_verified:false,records_validated:false,recovery_only:true,source_latestness_verified:false,funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false,metadata:data.metadata});
 }finally{await context.close();}
});

test('readonly recovered view rejects changed missing or added owned records and a changed root, retaining all data',async({page,browser})=>{
 test.setTimeout(180000);const data=await recoveredWalletSource(page),context=await browser.newContext();try{
  const p=await context.newPage();await loadRecoveredWalletFixture(p,data);const result=await p.evaluate(async()=>{
   const t=recoveredFixture,h=await t.m.BrowserLocalWallet.openRecovered(t.data.record.id,t.data.settings,t.unlock(),t.w),deny=async f=>{try{await f();return false;}catch{return true;}},unknown=t.data.rows.find(r=>r.key.startsWith('future-record/')),extra='future/'+t.data.record.id+'/added';
   try{await t.write(t.sessions,'sessions',unknown.key,{...unknown.value,status:'changed'});const changed=await deny(()=>h.getPublic());await t.write(t.sessions,'sessions',unknown.key,unknown.value);await t.write(t.sessions,'sessions',unknown.key,null,'delete');const missing=await deny(()=>h.listSessions());await t.write(t.sessions,'sessions',unknown.key,unknown.value);await t.write(t.sessions,'sessions',extra,{future:true});const added=await deny(()=>h.getRecoveryInfo());await t.write(t.sessions,'sessions',extra,null,'delete');await t.write(t.vaults,'vaults',t.data.record.id,{...t.data.record,iv:'00'.repeat(12)});const root=await deny(()=>h.exportEncrypted());return {changed,missing,added,root};}finally{h.close();t.close();}
  });expect(result).toEqual({changed:true,missing:true,added:true,root:true});
 }finally{await context.close();}
});

test('readonly recovered opener captures key verifier and settings, rejects wrong keys and close during an awaited read',async({page,browser})=>{
 test.setTimeout(180000);const data=await recoveredWalletSource(page),context=await browser.newContext();try{
  const p=await context.newPage();await loadRecoveredWalletFixture(p,data);const result=await p.evaluate(async()=>{
   const t=recoveredFixture,deny=async f=>{try{await f();return false;}catch{return true;}},wrong=await deny(()=>t.m.BrowserLocalWallet.openRecovered(t.data.record.id,t.data.settings,new Uint8Array(32).fill(70),t.w)),key=t.unlock(),settings=structuredClone(t.data.settings),verifier={...t.w},pending=t.m.BrowserLocalWallet.openRecovered(t.data.record.id,settings,key,verifier);key.fill(0);settings.bitcoin_profile='ff'.repeat(32);verifier.derive_browser_wallet_public=()=>{throw Error('replaced verifier');};const h=await pending;
   let release,entered;const inside=new Promise(r=>entered=r),barrier=new Promise(r=>release=r),digest=crypto.subtle.digest.bind(crypto.subtle);crypto.subtle.digest=async function(...args){entered();await barrier;return digest(...args);};let closed;try{const reading=h.getRecoveryInfo();await inside;h.close();release();closed=await deny(()=>reading);}finally{crypto.subtle.digest=digest;h.close();t.close();}return {wrong,closed};
  });expect(result).toEqual({wrong:true,closed:true});
 }finally{await context.close();}
});

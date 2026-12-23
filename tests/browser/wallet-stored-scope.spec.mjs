import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';

async function setup(page){
 await loadTradingPage(page);
 await page.evaluate(async()=>{
  const {assertStoredScope}=await import('/dist/wallet-stored-scope.js');
  const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('stored-scope-test',1);q.onupgradeneeded=()=>q.result.createObjectStore('rows');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
  window.scopeTest={db,assertStoredScope,include:key=>key.startsWith('selected/'),write:entries=>new Promise((resolve,reject)=>{const tx=db.transaction('rows','readwrite'),store=tx.objectStore('rows');store.clear();for(const [key,value] of entries)store.put(value,key);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);}),denied:async fn=>{try{await fn();return false;}catch{return true;}}};
 });
}

test('source checks bound key enumeration callbacks while checking every selected value in one readonly snapshot',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const t=scopeTest,entries=Array.from({length:128},(_,i)=>['unrelated/'+i,{value:i}]).concat([['selected/a',{ciphertext:'a'}],['selected/b',{ciphertext:'b'}]]);await t.write(entries);
  const originals={keys:IDBObjectStore.prototype.getAllKeys,cursor:IDBObjectStore.prototype.openKeyCursor,get:IDBObjectStore.prototype.get,all:IDBObjectStore.prototype.getAll},counts={enumeration:0,values:0,modes:[]};
  for(const [name,original] of [['getAllKeys',originals.keys],['openKeyCursor',originals.cursor],['get',originals.get],['getAll',originals.all]])IDBObjectStore.prototype[name]=function(...args){if(this.transaction.db===t.db)counts.modes.push(this.transaction.mode);const q=original.apply(this,args);if(this.transaction.db===t.db)q.addEventListener('success',()=>{counts[name==='get'||name==='getAll'?'values':'enumeration']++;});return q;};
  try{await t.assertStoredScope(t.db,'rows',t.include,new Map(entries.filter(([key])=>t.include(key))),()=>{});return {...counts,readonly:counts.modes.every(mode=>mode==='readonly')};}
  finally{IDBObjectStore.prototype.getAllKeys=originals.keys;IDBObjectStore.prototype.openKeyCursor=originals.cursor;IDBObjectStore.prototype.get=originals.get;IDBObjectStore.prototype.getAll=originals.all;}
 });expect(result.enumeration).toBe(1);expect(result.values).toBe(1);expect(result.readonly).toBe(true);
});

test('source checks retain missing extra changed and malformed key rejection',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const t=scopeTest,expected=new Map([['selected/a',{value:1}]]),results=[];
  for(const rows of [[],[['selected/a',{value:1}],['selected/b',{}]],[['selected/a',{value:2}]],[['selected/a',{value:1}],[1,{}]],[['selected/a',{value:1}],[[1,2],{}]]]){await t.write(rows);results.push(await t.denied(()=>t.assertStoredScope(t.db,'rows',t.include,expected,()=>{})));}
  await t.write([['selected/a',{value:1}],['unrelated/a',{value:2}]]);await t.assertStoredScope(t.db,'rows',t.include,expected,()=>{});return results;
 });expect(result).toEqual(Array(5).fill(true));
});

test('source checks preserve the global row limit including unrelated rows',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const t=scopeTest,{WORKSPACE_MAX_ROWS:limit}=await import('/dist/wallet-recovery-workspace.js'),rows=Array.from({length:limit},(_,i)=>['unrelated/'+i,null]);await t.write(rows);await t.assertStoredScope(t.db,'rows',t.include,new Map(),()=>{});
  await new Promise((resolve,reject)=>{const tx=t.db.transaction('rows','readwrite');tx.objectStore('rows').put(null,'unrelated/overflow');tx.oncomplete=resolve;tx.onabort=reject;});return t.denied(()=>t.assertStoredScope(t.db,'rows',t.include,new Map(),()=>{}));
 });expect(result).toBe(true);
});

test('source checks propagate cancellation at enumeration value and completion boundaries',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const t=scopeTest,expected=new Map([['selected/a',{value:1}]]);await t.write([...expected]);const rejected=[];
  for(const boundary of ['initial','enumeration','value','complete']){let stage='initial';const get=IDBObjectStore.prototype.get,all=IDBObjectStore.prototype.getAll,transaction=IDBDatabase.prototype.transaction;
   for(const [name,original] of [['get',get],['getAll',all]])IDBObjectStore.prototype[name]=function(...args){const q=original.apply(this,args);if(this.transaction.db===t.db)q.addEventListener('success',()=>{stage='value';});return q;};
   IDBDatabase.prototype.transaction=function(...args){const tx=transaction.apply(this,args);if(this===t.db){tx.addEventListener('complete',()=>{stage='complete';});}return tx;};
   try{let calls=0;rejected.push(await t.denied(()=>t.assertStoredScope(t.db,'rows',t.include,expected,()=>{if(++calls===2)stage='enumeration';if(stage===boundary)throw Error('cancelled source check');})));}
   finally{IDBObjectStore.prototype.get=get;IDBObjectStore.prototype.getAll=all;IDBDatabase.prototype.transaction=transaction;}
  }return rejected;
 });expect(result).toEqual(Array(4).fill(true));
});

test('each source check reads fresh storage and captures its expected key map before awaiting',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const t=scopeTest,expected=new Map([['selected/a',{value:1}]]);await t.write([...expected]);const first=t.assertStoredScope(t.db,'rows',t.include,expected,()=>{});expected.clear();await first;
  await t.write([['selected/a',{value:2}]]);const changed=await t.denied(()=>t.assertStoredScope(t.db,'rows',t.include,new Map([['selected/a',{value:1}]]),()=>{}));await t.assertStoredScope(t.db,'rows',t.include,new Map([['selected/a',{value:2}]]),()=>{});return changed;
 });expect(result).toBe(true);
});

test('a concurrent writer waits for the readonly source snapshot and the following check sees its change',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const t=scopeTest,expected=new Map([['selected/a',{value:1}]]);await t.write([...expected]);let update;
  await t.assertStoredScope(t.db,'rows',key=>{if(!update)update=new Promise((resolve,reject)=>{const tx=t.db.transaction('rows','readwrite');tx.objectStore('rows').put({value:2},'selected/a');tx.oncomplete=resolve;tx.onabort=reject;});return t.include(key);},expected,()=>{});
  await update;return t.denied(()=>t.assertStoredScope(t.db,'rows',t.include,expected,()=>{}));
 });expect(result).toBe(true);
});

test('source checks batch adjacent selected values without fetching unrelated payloads or changing key order',async({page})=>{
 await setup(page);const result=await page.evaluate(async()=>{
  const t=scopeTest,keys=['','\u0000','a','a\u0000','a/b','\uffff'],selected=new Set(['','a','a\u0000','\uffff']),entries=keys.map(key=>[key,{key,selected:selected.has(key)}]),expected=new Map(entries.filter(([key])=>selected.has(key)));await t.write(entries);
  const get=IDBObjectStore.prototype.get,all=IDBObjectStore.prototype.getAll,observed=[];let callbacks=0;
  for(const [name,original] of [['get',get],['getAll',all]])IDBObjectStore.prototype[name]=function(...args){const q=original.apply(this,args);if(this.transaction.db===t.db)q.addEventListener('success',()=>{callbacks++;observed.push(...(name==='getAll'?q.result:[q.result]));});return q;};
  try{await t.assertStoredScope(t.db,'rows',key=>selected.has(key),expected,()=>{});return {callbacks,keys:observed.map(row=>row.key),selectedOnly:observed.every(row=>row.selected)};}
  finally{IDBObjectStore.prototype.get=get;IDBObjectStore.prototype.getAll=all;}
 });expect(result.callbacks).toBe(3);expect(result.keys).toEqual(['','a','a\u0000','\uffff']);expect(result.selectedOnly).toBe(true);
});

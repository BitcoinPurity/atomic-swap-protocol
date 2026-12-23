import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {canonicalJson} from '../../web/dist/canonical.js';

const source=readFileSync('tests/browser/wallet-recovery-workspace.spec.mjs','utf8'),start=source.indexOf('read=async(db,store)=>'),end=source.indexOf(',before=',start);
assert(start>=0&&end>start);
const read=new Function('t','return ('+source.slice(start+'read='.length,end)+')')({canonicalJson});
function fixture(rows){
 let outcome={status:'pending'};const callbackErrors=[],tx={error:null,objectStore(name){assert.equal(name,'archives');return {getAll:()=>({result:structuredClone(rows)})};}},db={transaction(name){assert.equal(name,'archives');return tx;}};
 void read(db,'archives').then(value=>{outcome={status:'fulfilled',value};},error=>{outcome={status:'rejected',error};});
 return {tx,callbackErrors,outcome:()=>outcome,async fire(name){try{tx[name]?.();}catch(error){callbackErrors.push(error);}await nextTurn();}};
}
async function snapshot(rows){const f=fixture(rows);await f.fire('oncomplete');assert.equal(f.outcome().status,'fulfilled');assert.deepEqual(f.callbackErrors,[]);return f.outcome().value;}
const packed=bytes=>({format:'purity-local-wallet-recovery-quarantine-packed-v1',id:'11'.repeat(32),archive:{prefix:'public synthetic prefix',ciphertext:bytes,suffix:'public synthetic suffix'}});

test('original workspace store snapshot waits for transaction completion and preserves JSON records',async()=>{
 const rows=[{format:'opaque-pending',value:[null,true,3,'text']},{format:'opaque-future',nested:{x:'01'}}],f=fixture(rows);await nextTurn();assert.equal(f.outcome().status,'pending');await f.fire('oncomplete');assert.equal(f.outcome().status,'fulfilled');assert.deepEqual(f.callbackErrors,[]);assert.equal(f.outcome().value,await snapshot(structuredClone(rows)));
});
test('original workspace store snapshot detects added removed and changed JSON rows',async()=>{
 const rows=[{key:'a',value:{pending:true}},{key:'b',value:'ciphertext'}],before=await snapshot(rows);for(const after of [rows.slice(1),[...rows,{key:'c',value:null}],[rows[0],{...rows[1],value:'changed'}]])assert.notEqual(await snapshot(after),before);
});
test('original workspace store snapshot completes for a packed ciphertext root without changing it',async()=>{
 const rows=[packed(new Uint8Array([1,2,3,4])),{format:'opaque-pending',ciphertext:'aa'}],original=structuredClone(rows);assert.equal(await snapshot(rows),await snapshot(structuredClone(rows)));assert.deepEqual(rows,original);
});
test('workspace store snapshot retains complete typed bytes including view bounds and backing bytes',async()=>{
 const storage=new Uint8Array([10,20,30,40,50,60]),view=storage.subarray(1,5),before=await snapshot([packed(view)]);
 for(const index of [0,1,4,5]){const changed=storage.slice();changed[index]^=1;assert.notEqual(await snapshot([packed(changed.subarray(1,5))]),before);}
 assert.notEqual(await snapshot([packed(view.slice())]),before);assert.equal(await snapshot([packed(structuredClone(view))]),before);
});
test('workspace store snapshot distinguishes typed bytes from JSON arrays and numeric objects',async()=>{
 const bytes=new Uint8Array([1,2,3]),before=await snapshot([packed(bytes)]);for(const value of [[1,2,3],{'0':1,'1':2,'2':3},['Uint8Array',0,3,[1,2,3]]])assert.notEqual(await snapshot([packed(value)]),before);
});
test('workspace store snapshot rejects transaction abort and error with the original error',async()=>{
 for(const event of ['onabort','onerror']){const f=fixture([]),error=Error('controlled store transaction failure');f.tx.error=error;await f.fire(event);assert.equal(f.outcome().status,'rejected');assert.equal(f.outcome().error,error);assert.deepEqual(f.callbackErrors,[]);}
});
test('workspace store snapshot rejects unsupported serialization without leaving an unhandled callback',async()=>{
 const f=fixture([new Date(0)]);await f.fire('oncomplete');assert.equal(f.outcome().status,'rejected');assert(f.outcome().error instanceof Error);assert.deepEqual(f.callbackErrors,[]);
});

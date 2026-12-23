import {WORKSPACE_MAX_ROWS} from './wallet-recovery-workspace.js';
const plain=(v:object)=>[Object.prototype,null].includes(Object.getPrototypeOf(v)),bad=()=>Error('Restore source records changed.');
export function sameStoredJson(a:unknown,b:unknown,depth=0):boolean{
 if(depth>64||typeof a!==typeof b)return false;
 if(a===null||b===null)return a===b;
 if(typeof a==='string')return a===b&&!/[\uD800-\uDFFF]/u.test(a);
 if(typeof a==='boolean')return a===b;
 if(typeof a==='number')return Number.isFinite(a)&&a===b;
 if(typeof a!=='object'||typeof b!=='object'||!a||!b||Object.getOwnPropertySymbols(a).length||Object.getOwnPropertySymbols(b).length)return false;
 if(Array.isArray(a)||Array.isArray(b)){if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length||Object.keys(a).length!==a.length||Object.keys(b).length!==b.length)return false;return Array.from(a,(v,i)=>sameStoredJson(v,b[i],depth+1)).every(Boolean);}
 if(!plain(a)||!plain(b))return false;const keys=Object.keys(a).sort(),other=Object.keys(b).sort();return keys.length===other.length&&keys.every((k,i)=>k===other[i]&&sameStoredJson((a as Record<string,unknown>)[k],(b as Record<string,unknown>)[k],depth+1));
}
export async function assertStoredScope(db:IDBDatabase,store:string,include:(key:string)=>boolean,expected:ReadonlyMap<string,unknown>,check:()=>void,normalize:(key:string,value:unknown)=>unknown=(_key,value)=>value):Promise<void>{
 const rows=new Map(expected);check();await new Promise<void>((resolve,reject)=>{const tx=db.transaction(store,'readonly'),values=tx.objectStore(store),q=values.getAllKeys(undefined,WORKSPACE_MAX_ROWS+1);let found=0;
 q.onsuccess=()=>{try{
  check();const keys=q.result;if(keys.length>WORKSPACE_MAX_ROWS)throw bad();let selected:string[]=[];
  for(let index=0;index<=keys.length;index++){
   check();const key=keys[index];if(index<keys.length&&typeof key!=='string')throw bad();
   if(typeof key==='string'&&include(key)){if(!rows.has(key))throw bad();selected.push(key);found++;}
   else if(selected.length){
    const run=selected,expectedValues=run.map(key=>rows.get(key));selected=[];
    const read=values.getAll(IDBKeyRange.bound(run[0],run[run.length-1]),run.length);
    read.onsuccess=()=>{try{check();const actual=read.result;if(actual.length!==run.length)throw bad();for(let i=0;i<actual.length;i++){check();if(!sameStoredJson(normalize(run[i],actual[i]),expectedValues[i]))throw bad();}}catch{tx.abort();}};
   }
  }
 }catch{tx.abort();}};
 tx.oncomplete=()=>{try{check();if(found!==rows.size)throw bad();resolve();}catch(error){reject(error);}};tx.onabort=tx.onerror=()=>reject(bad());});check();
}

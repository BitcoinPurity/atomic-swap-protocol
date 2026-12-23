import {test,expect} from '@playwright/test';
import {installSignetFundingUI} from '../helpers/signet-funding-ui.mjs';
test.setTimeout(180000);

test('a Signet journal past its portable limit warns early, keeps protective writes and refuses only new obligations and export',async({page})=>{
 await installSignetFundingUI(page,{side:'SELL',initiator:'maker',party:'maker',ready:false});
 const r=await page.evaluate(async()=>{const h=window.fundingHarness,wallet=h.wallet,id=wallet.id;
  const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
  const fill=(from,to)=>new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'}),s=tx.objectStore('funding');
   for(let n=from;n<to;n++)s.add(true,'input/'+id+'/'+n.toString(16).padStart(64,'0'));tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
  try{
   const empty=await wallet.getRecoveryCapacity();
   await fill(1,3200);const near=await wallet.getRecoveryCapacity();
   await fill(3200,4200);const over=await wallet.getRecoveryCapacity();
   const exported=await wallet.exportRecoveryBackup(new Uint8Array(32).fill(52)).then(()=>null,e=>String(e));
   const ready=await wallet.stageSwapReady(h.trade,h.readers,'300').then(()=>null,e=>String(e));
   const observed=await wallet.observeSwapWatch(h.trade,h.readers).then(v=>JSON.stringify(v).includes('capacity')?'capacity fault':'observed',e=>String(e));
   const abort=await wallet.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true).then(v=>v.message_type,e=>String(e));
   return {empty,near,over,exported,observed,abort,ready,flags:Object.isFrozen(over)};
  }finally{db.close();}
 });
 expect(r.empty.warning).toBe(false);expect(r.empty.exportable).toBe(true);
 expect(r.near.warning).toBe(true);expect(r.near.exportable).toBe(true);
 expect(r.over).toMatchObject({max_rows:4096,max_bytes:32*1024*1024,warning:true,exportable:false});
 expect(r.over.rows).toBeGreaterThan(4096);expect(r.flags).toBe(true);
 expect(r.exported).toMatch(/portable backup limit/);
 expect(r.observed).toBe('observed');expect(r.abort).toBe('ABORT');
 expect(r.ready).toMatch(/portable recovery limit/);
});

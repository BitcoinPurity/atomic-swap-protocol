export const BROWSER_JOURNAL_DB='purity-swap-browser-v1';
export const BROWSER_ORDER_JOURNAL_DB=BROWSER_JOURNAL_DB;
export const BROWSER_ORDER_JOURNAL_STORE='journals';
export const browserOrderStorageKey=(id:string)=>`order:${id}`;
export async function openBrowserJournalDatabase():Promise<IDBDatabase>{
 return new Promise((resolve,reject)=>{
  let blocked=false;const r=indexedDB.open(BROWSER_JOURNAL_DB,1);
  r.onupgradeneeded=()=>r.result.createObjectStore('journals');
  r.onsuccess=()=>{if(blocked)r.result.close();else resolve(r.result);};
  r.onerror=()=>reject(Error('browser journal storage unavailable'));
  r.onblocked=()=>{blocked=true;reject(Error('browser journal storage blocked'));};
 });
}

import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {config,hash} from '../helpers/browser-chain.mjs';
import {scanFixture} from '../helpers/outpoint-scan.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const script='0014'+'11'.repeat(20),raw='0200000001'+'22'.repeat(32)+'0000000000fdffffff01e80300000000000016'+script+'00000000',txid=hash(raw);
for(const changed of [false,true])test(`Chrome recovery observes complete confirmed script and pool under one stable scope (${changed?'change rejected':'accepted'})`,async({page})=>{
 const f=scanFixture(4);
 const indexed=f.indexedEnvelope({op:'electrum_outpoint',txid:f.request.txid,vout:'0',script_pubkey:script,expected_tip_hash:f.hashes[4]}).result;
 const branch={profile:f.profile,headers:f.proof.headers,transactions:[[],[null,f.transaction],[],[null,indexed.spender.tx_hex]]};
 let poolReads=0;
 await page.exposeFunction('readRecoveryIndex',q=>{
  const response=recoveryIndex(wasm,branch,f.now,[{txid,wtxid:txid,tx_hex:raw}],q);
  if(response===undefined)throw Error('unexpected recovery query');
  if(q.op==='electrum_script_mempool'&&++poolReads===2&&changed)response.result.transactions=[];
  return response;
 });
 await page.goto('/');const r=await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');
  const ops=[];
  const fetcher=async(_u,o)=>{const q=JSON.parse(o.body);ops.push(q.op);return Response.json(await window.readRecoveryIndex(q));};
  const b=new BrowserChainBackend(d.config,w,fetcher,()=>d.now),s=await b.getVerifiedSnapshot();
  try{const v=await b.getRecoveryScriptObservation(s,d.script,'1');return {accepted:true,confirmed:v.confirmed.matches,matches:v.mempool_matches,frozen:Object.isFrozen(v.confirmed.matches[0])&&Object.isFrozen(v.mempool.transactions[0]),active:v.recovery_reactivated,ops};}
  catch{return {accepted:false,ops};}
 },{config:config(),now:f.now,script});
 expect(r.accepted).toBe(!changed);expect(r.ops.filter(x=>x==='electrum_script_mempool')).toHaveLength(2);expect(r.ops.every(x=>['tip','electrum_positions','electrum_script_history','electrum_script_mempool'].includes(x))).toBe(true);
 if(!changed){expect(r.confirmed.find(m=>m.txid===f.request.txid).spend.txid).toBe(f.spend_txid);expect(r.matches).toEqual([{txid,wtxid:txid,vout:'0',amount_sat:'1000',script_pubkey:script}]);expect(r.frozen).toBe(true);expect(r.active).toBe(false);}
});

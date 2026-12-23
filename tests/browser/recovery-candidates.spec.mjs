import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {config,hash} from '../helpers/browser-chain.mjs';
import {scanFixture} from '../helpers/outpoint-scan.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const script='0014'+'11'.repeat(20),raw='0200000001'+'22'.repeat(32)+'0000000000fdffffff01e80300000000000016'+script+'00000000',txid=hash(raw);
for(const changed of [false,true])test(`Chrome recovery candidate exact byte reconciliation (${changed?'pool change rejected':'confirmed and pool observed'})`,async({page})=>{
 const f=scanFixture();
 const branch={profile:f.profile,headers:f.proof.headers,transactions:[[],[null,f.transaction]]};
 let poolReads=0;
 await page.exposeFunction('readRecoveryIndex',q=>{
  const response=recoveryIndex(wasm,branch,f.now,[{txid,wtxid:txid,tx_hex:raw}],q);
  if(response===undefined)throw Error('unexpected recovery query');
  if(q.op==='electrum_script_mempool'&&++poolReads===2&&changed)response.result.transactions=[];
  return response;
 });
 const candidates=[{action_id:'funding:'+hash(f.transaction),kind:'BROADCAST_FUNDING',txid:hash(f.transaction),raw_hex:f.transaction},{action_id:'refund:'+txid,kind:'BROADCAST_REFUND',txid,raw_hex:raw}];
 await page.goto('/');const r=await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');
  const calls=[];
  const fetcher=async(_u,o)=>{const q=JSON.parse(o.body);calls.push(q);return Response.json(await window.readRecoveryIndex(q));};
  const b=new BrowserChainBackend(d.config,w,fetcher,()=>d.now),s=await b.getVerifiedSnapshot();
  try{const v=await b.getRecoveryCandidateObservation(s,d.script,'1',d.candidates);return {accepted:true,states:v.candidate_scan.candidates.map(c=>c.status.state),frozen:Object.isFrozen(v.candidate_scan.candidates[0].status),active:v.recovery_reactivated,calls};}
  catch{return {accepted:false,calls};}
 },{config:config(),now:f.now,script,candidates});
 expect(r.accepted).toBe(!changed);expect(r.calls.filter(q=>q.op==='electrum_script_transaction')).toHaveLength(2);expect(r.calls.filter(q=>q.op==='electrum_script_mempool')).toHaveLength(2);expect(r.calls.every(q=>['tip','electrum_positions','electrum_script_history','electrum_script_mempool','electrum_script_transaction'].includes(q.op))).toBe(true);expect(r.calls.every(q=>!Object.hasOwn(q,'raw')&&!Object.hasOwn(q,'raw_hex')&&!Object.hasOwn(q,'candidates'))).toBe(true);
 if(!changed){expect(r.states).toEqual(['confirmed','local_mempool_hint']);expect(r.frozen).toBe(true);expect(r.active).toBe(false);}
});

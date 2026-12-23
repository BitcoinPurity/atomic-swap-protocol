import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {checkpointHeaderWindow,indexedSignetEvidenceFixture} from '../helpers/signet-evidence-fixture.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
const load=name=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+name+'.json',import.meta.url)));
const activation=load('signet-activation-coinbases'),successors=load('signet-header-successors'),checkpoint=load('signet-header-checkpoint');
const rows=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,[activation[chain],...successors[chain].successors].map(({header_hex,coinbase_hex,merkle_branch})=>({header_hex,coinbase_hex,merkle_branch}))]));
const sameScript='00146f53c77e05e66869f55a5cac70dcb01d52af0bb8';
const sameBlock=['bitcoin','purity'].map(chain=>indexedSignetEvidenceFixture(chain,327022,sameScript));
const mtp=String(checkpoint.recent_header_hex.map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b)[5]);

test('public Signet confirmed-spend Native evidence verifies real same-block witnesses on both branches without granting settlement',async({page})=>{
 await loadTradingPage(page);const result=await page.evaluate(async({fixtures,mtp,sameScript,checkpointHeaderWindow})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const results=[];
  for(const {headers,index} of fixtures){
   const path=w.BrowserSignetHeaderPath.from_electrum_window(index.chain,'327022',[...checkpointHeaderWindow,headers].slice(-12).join(''));
   const scan=path.start_script_scan(sameScript,'327022','7200','1792404000');let proof;
   try{
    scan.load_electrum_history(JSON.stringify(index.transactions.map(row=>({...row,height:String(row.height)}))));
    const match=JSON.parse(scan.finish('1792404000')).matches.find(x=>x.spend&&x.spend.height===x.creation_height);
    if(!match)throw Error('real same-block fixture missing');
    const raw=index.transactions.find(row=>row.txid===match.spend.txid).tx_hex;
    proof=scan.confirmed_spend(match.txid,match.vout,match.wtxid,raw,'1792404000');
   }
   finally{scan.free();path.free();}
   try{const summary=JSON.parse(proof.finish('1792404000'));if(summary.parent_mtp!==mtp)throw Error('wrong historical parent MTP');const fake=Object.assign(new w.BrowserSignetConfirmedSpend(),summary);const forged=(()=>{try{fake.finish('1792404000');return true;}catch{return false;}})();results.push({summary,forged});}finally{proof.free();}
   try{proof.finish('1792404000');throw Error('freed proof accepted');}catch(e){if(String(e).includes('freed proof accepted'))throw e;}
  }
  return results;
 },{fixtures:sameBlock.map(({headers,index})=>({headers,index})),mtp,sameScript,checkpointHeaderWindow});
 for(const [i,{summary:s,forged}]of result.entries()){expect(s.chain).toBe(['bitcoin','purity'][i]);expect(s.network).toBe('signet');expect(s.amount_sat).toBe('21716004');expect(s.creation_height).toBe('327022');expect(s.spend_height).toBe('327022');expect(s.spend_confirmations).toBe('1');expect(s.funding_confirmations).toBe('1');expect(s.spend_semantics).toBe('unchecked');expect(forged).toBe(false);for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(s[k]).toBe(false);expect(JSON.stringify(s)).not.toContain('raw_hex');}
});

test('static Signet reader borrows real cross-block proof and frees it on return cancellation and a changed tip',async({page})=>{
 const script='0014c84acadd8fd3ff61729e832e30e8515589a05eec';
 const {index}=indexedSignetEvidenceFixture('purity',327023,script);
 await loadTradingPage(page);const result=await page.evaluate(async({rows,index,script,checkpointHeaderWindow})=>{
  const [{BrowserSignetReader:R},w]=await Promise.all([import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js')]);await w.default();const output=[];
  for(const mode of ['success','abort','stale']){let stale=false,retained,enter;const entered=new Promise(r=>{enter=r;}),stop=new AbortController(),queries=[];
   const fetcher=async(url,init)=>{
    const q=JSON.parse(init.body);queries.push(q);
    if(url==='/electrum/signet/history'){
     if(q.height!==index.height||q.scripthash!==index.scripthash)throw Error('inexact Electrum history request');
     return Response.json(index);
    }
    const tip_height=stale?327022:index.tip_height,tip_hash=stale?index.activation_block_hash:index.tip_hash;
    const frame={chain:'purity',activation_block_hash:index.activation_block_hash,tip_height,tip_hash};
    if(url==='/electrum/signet/window')return Response.json({...frame,headers_hex:[...checkpointHeaderWindow,...rows.purity.slice(0,tip_height-327021).map(row=>row.header_hex)].slice(-12).join('')});
    if(url==='/electrum/signet/headers'&&q.tip_only===true)return Response.json({...frame,headers_start:null,headers_hex:null});
    throw Error('unexpected indexed history query');
   };
   const reader=new R({chain:'purity',electrum:true,max_tip_age_seconds:'7200',timeout_ms:10000},w,fetcher,()=> '1792404000');
   try{const snap=await reader.getVerifiedSnapshot();const pending=reader.withConfirmedSpend(snap,script,'327022',{txid:'1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5',vout:'15',wtxid:'4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8'},(proof,summary)=>{retained=proof;enter();if(!Object.isFrozen(summary)||summary.spend_semantics!=='unchecked')throw Error('untrusted summary');if(mode==='abort')return new Promise(()=>{});if(mode==='stale')stale=true;return summary;},stop.signal);if(mode==='abort'){await entered;stop.abort();}const summary=await pending.then(v=>v,e=>{if(mode==='success')throw e;return null;});let freed=false;try{retained.finish('1792404000');}catch{freed=true;}if(JSON.stringify(queries).includes('0014c84acadd')||JSON.stringify(queries).includes('1861607d'))throw Error('private selectors leaked');output.push({mode,freed,amount:summary?.amount_sat??null,semantics:summary?.spend_semantics??null,permission:summary?.inventory_release_authorized??false});}
   finally{reader.close();}
  }return output;
 },{rows,index,script,checkpointHeaderWindow});
 expect(result).toEqual([{mode:'success',freed:true,amount:'100006052',semantics:'unchecked',permission:false},{mode:'abort',freed:true,amount:null,semantics:null,permission:false},{mode:'stale',freed:true,amount:null,semantics:null,permission:false}]);
});

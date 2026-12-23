import {test,expect} from '@playwright/test';
import {checkpointHeaderWindow,indexedSignetEvidenceFixture} from '../helpers/signet-evidence-fixture.mjs';
import {createRequire} from 'node:module';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetContractFixture} from '../helpers/signet-contract-fixture.mjs';
const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixtures=['BUY','SELL'].flatMap(side=>[false,true].map(reverse=>signetContractFixture(native,side,reverse)));
const now='1792404000';
test('Signet contract Native binding validates signed historical sources for both generic roles and funding assets',async({page})=>{
 await loadTradingPage(page);const rows=await page.evaluate(async fixtures=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const rows=[];
  for(const f of fixtures)for(const leg of ['first','second'])for(const type of ['notice','frozen']){
   const b=f.bindings[leg],actor=type==='notice'?f.context.take.author_pubkey:b.actor;
   const raw=w.verify_signet_contract_binding(b.chain,JSON.stringify(f.context),actor,JSON.stringify(b[type]),'1792404000');
   const later=w.verify_signet_contract_binding(b.chain,JSON.stringify(f.context),actor,JSON.stringify(b[type]),'1792504000');
   if(raw!==later)throw Error('historical binding was renewed');
   const summary=JSON.parse(raw);
   if(summary.script_pubkey!==b.script||summary.outpoint_txid!==b.signed.txid||summary.leg!==leg||summary.binding_type!==type||summary.funding_wtxid!==(type==='frozen'?b.signed.wtxid:null))throw Error('binding identity mismatch');
   if(raw.includes(b.signed.signed_tx_hex)||Object.hasOwn(summary,'secret_hex'))throw Error('private material returned');
   rows.push(summary);
  }
  return rows;
 },fixtures);
 expect(rows).toHaveLength(16);expect(new Set(rows.map(r=>r.chain))).toEqual(new Set(['bitcoin','purity']));
 for(const r of rows){expect(r.format).toBe('purity-signet-contract-binding-v1');expect(r.ownership_verified).toBe(false);for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(r[k]).toBe(false);}
});

test('Signet confirmed inclusion cannot become an HTLC settlement through unrelated signed bindings or copied JSON',async({page})=>{
 const script='0014c84acadd8fd3ff61729e832e30e8515589a05eec';
 const {index,headers}=indexedSignetEvidenceFixture('purity',327023,script);
 const window=[...checkpointHeaderWindow,...headers.match(/.{160}/g)].slice(-12).join('');
 await loadTradingPage(page);const result=await page.evaluate(async({f,index,window,script,now})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const path=w.BrowserSignetHeaderPath.from_electrum_window('purity','327023',window);const scan=path.start_script_scan(script,'327022','7200',now);let proof;
  try{scan.load_electrum_history(JSON.stringify(index.transactions.map(row=>({...row,height:String(row.height)}))));const match=JSON.parse(scan.finish(now)).matches.find(m=>m.vout==='15'&&m.txid==='1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5'),spend=match.spend;
   proof=scan.confirmed_spend(match.txid,match.vout,match.wtxid,index.transactions.find(row=>row.txid===spend.txid).tx_hex,now);
   const b=f.bindings.first;let rejected=0;for(const type of ['notice','frozen']){try{proof.review_contract(JSON.stringify(f.context),b.actor,JSON.stringify(b[type]),now);}catch{rejected++;}}
   const summary=JSON.parse(proof.finish(now));let copied=false;try{Object.assign(new w.BrowserSignetConfirmedSpend(),summary).review_contract(JSON.stringify(f.context),b.actor,JSON.stringify(b.notice),now);}catch{copied=true;}
   return {rejected,copied,semantics:summary.spend_semantics,release:summary.inventory_release_authorized,receipt:summary.receipt_authorized};
  }finally{proof?.free();scan.free();path.free();}
 },{f:fixtures.find(f=>f.context.order.payload.side==='SELL'&&f.bindings.first.chain==='purity'),index,window,script,now});
 expect(result).toEqual({rejected:2,copied:true,semantics:'unchecked',release:false,receipt:false});
});

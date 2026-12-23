import {test,expect} from '@playwright/test';
import {fixture,config,indexedEnvelope} from '../helpers/browser-chain.mjs';

test('Chrome does not ask Electrum for a node-wide pool observation',async({page})=>{
  await page.goto('/');
  await page.exposeFunction('indexedEvidence', indexedEnvelope);
  const result=await page.evaluate(async options=>{
    const wasm=await import('/wasm/purity_wasm.js');
    await wasm.default();
    const {BrowserChainBackend}=await import('/dist/chain-backend.js');
    const requests=[];
    const reader=new BrowserChainBackend(options.config,wasm,async(_url,request)=>{
      const query=JSON.parse(request.body);
      requests.push(query.op);
      return Response.json(await window.indexedEvidence(query));
    },()=>options.now);
    const snapshot=await reader.getVerifiedSnapshot();
    const reason=await reader.getMempoolSnapshotHint(snapshot).then(()=>null,error=>error.message);
    return {source:snapshot.tip.source,reason,requests};
  },{config:config(),now:fixture.now});
  expect(result.source).toBe('electrum');
  expect(result.reason).toMatch(/unavailable through Electrum/);
  expect(result.requests).toEqual(['tip','electrum_positions']);
});
test('Chrome raw pool parser rejects ambiguity, permission escalation and unbounded lists',async({page})=>{
 await page.goto('/');const r=await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const hint={source:'core_mempool_snapshot_hint',tip_hash:'aa'.repeat(32),tip_height:'4',tip_mtp:'1800000000',tip_chainwork:'00'.repeat(31)+'0a',node_version:'290400',mempool_sequence:'1',rbf:'unknown',txids:[],funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false},e={version:'experimental-1',network:'regtest',profile:d,result:hint};
  const good=JSON.parse(w.validate_browser_mempool_snapshot_response(JSON.stringify(e)));const bodies=[JSON.stringify(e).replace('"mempool_sequence":"1"','"mempool_sequence":"1","mempool_sequence":"2"'),JSON.stringify({...e,result:{...hint,broadcast_authorized:true}}),JSON.stringify({...e,result:{...hint,txids:Array.from({length:10001},(_,i)=>i.toString(16).padStart(64,'0'))}})];
  return {good,denied:bodies.map(raw=>{try{w.validate_browser_mempool_snapshot_response(raw);return false;}catch{return true;}})};
 },config().expected_profile_id);
 expect(r.denied).toEqual([true,true,true]);expect(r.good.result.txids).toEqual([]);expect(r.good.result.funds_authorized).toBe(false);expect(r.good.result.secret_exposure_authorized).toBe(false);
});

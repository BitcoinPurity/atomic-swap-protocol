import {test,expect} from '@playwright/test';
import {fixture,config,hash,indexedEnvelope} from '../helpers/browser-chain.mjs';
const raw='0200000001'+'11'.repeat(32)+'0000000000fdffffff02e8030000000000000151d007000000000000015200000000',txid=hash(raw);
test('Electrum disables full-pool requests and decodes an indexed transaction locally',async({page})=>{
 const operations=[];
 await page.route(config().endpoint,async route=>{
  const request=route.request().postDataJSON();
  operations.push(request.op);
  await route.fulfill({json:indexedEnvelope(request)});
 });
 await page.goto('/');
 const result=await page.evaluate(async ({config,now,raw,txid})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserChainBackend}=await import('/dist/chain-backend.js');
  const backend=new BrowserChainBackend(config,w,undefined,()=>now);
  const snapshot=await backend.getVerifiedSnapshot();
  const refusal=await backend.getMempoolSnapshotHint(snapshot).then(()=>null,error=>error.message);
  return {refusal,decoded:JSON.parse(w.decode_electrum_mempool_transaction(raw,txid,txid))};
 },{config:config(),now:fixture.now,raw,txid});
 expect(result.refusal).toContain('unavailable through Electrum');
 expect(result.decoded).toMatchObject({txid,source:'decoded_electrum_mempool_transaction',
  outputs:[{vout:'0',amount_sat:'1000',script_pubkey:'51'},{vout:'1',amount_sat:'2000',script_pubkey:'52'}],
  funds_authorized:false,broadcast_authorized:false});
 expect(operations).toContain('electrum_positions');
 expect(operations.every(op=>['tip','electrum_positions'].includes(op))).toBe(true);
});
test('Chrome rejects raw pool transaction ambiguity and wrong witness identity',async({page})=>{
 await page.goto('/');const denied=await page.evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const e={version:'experimental-1',network:'regtest',profile:d.config.expected_profile_id,result:{txid:d.txid,hash:d.txid,hex:d.raw}};
  const bodies=[JSON.stringify(e).replace('"hex":','"txid":"'+d.txid+'","hex":'),JSON.stringify({...e,result:{...e.result,hash:'22'.repeat(32)}}),JSON.stringify({...e,result:{...e.result,confirmations:'1'}})];
  return bodies.map(raw=>{try{w.validate_browser_mempool_transaction_response(d.config.profile_json,raw,d.txid);return false;}catch{return true;}});
 },{config:config(),raw,txid});expect(denied).toEqual([true,true,true]);
});

import {checkpointHeaderWindow} from '../helpers/signet-evidence-fixture.mjs';
import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetCancelTransportFixture} from '../helpers/signet-cancel-transport.mjs';
const load=n=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+n+'.json',import.meta.url),'utf8')),a=load('signet-activation-coinbases'),s=load('signet-header-successors');
for(const chain of ['bitcoin','purity'])test('Signet '+chain+' cancellation client preserves disclosure and unknown boundaries',async({page})=>{
 const blocks=[a[chain],...s[chain].successors],candidate=signetCancelTransportFixture(chain);
 await page.route('**/tests/helpers/signet-cancel-client.mjs',route=>route.fulfill({contentType:'text/javascript',body:readFileSync(new URL('../helpers/signet-cancel-client.mjs',import.meta.url),'utf8')}));await loadTradingPage(page);
 const result=await page.evaluate(async({chain,window,hashes,candidate})=>{const [{BrowserSignetReader},w,{exerciseSignetCancelClient}]=await Promise.all([import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js'),import('/tests/helpers/signet-cancel-client.mjs')]);await w.default();return exerciseSignetCancelClient(BrowserSignetReader,w,chain,window,hashes,candidate);},{chain,window:[...checkpointHeaderWindow,...blocks.map(row=>row.header_hex)].slice(-12).join(''),hashes:blocks.map(v=>v.block_hash),candidate});
 expect(result.chain).toBe(chain);expect(result.above_htlc_limit).toBe(true);expect(result.no_raw_in_hints).toBe(true);expect(result.no_automatic_retry).toBe(true);
});

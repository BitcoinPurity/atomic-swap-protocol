import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
const vectors=JSON.parse(readFileSync('test-vectors/wallet-public-derivation.json'));
test('native public derivation preserves baseline bytes and reports actual engine timing',async({page,browser,browserName},info)=>{
 await loadTradingPage(page);const values=await page.evaluate(async cases=>{const w=await import('/wasm/purity_wasm.js');await w.default();return cases.map(c=>{const seed=c.seed_byte.toString(16).padStart(2,'0').repeat(32),material={format:'purity-wallet-signer-material-v1',identity_key_hex:'00'.repeat(31)+c.identity_scalar.toString(16).padStart(2,'0'),role:c.role,secret_hash:c.role==='Initiator'?'11'.repeat(32):null},start=performance.now(),wallet=w.derive_browser_wallet_public(seed),middle=performance.now(),signer=w.derive_wallet_signer_public(seed,c.nonce_hex,JSON.stringify(material));return {wallet,signer,wallet_ms:middle-start,signer_ms:performance.now()-middle};});},vectors.cases);
 for(const [i,v] of values.entries()){expect(v.wallet).toBe(vectors.cases[i].wallet_json);expect(v.signer).toBe(vectors.cases[i].signer_json);}await info.attach('derivation-timing',{body:JSON.stringify({engine:browserName,version:browser.version(),timings:values.map(({wallet_ms,signer_ms})=>({wallet_ms,signer_ms}))}),contentType:'application/json'});
});

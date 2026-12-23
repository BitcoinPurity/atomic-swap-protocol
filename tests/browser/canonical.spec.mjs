import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import canonicalize from 'canonicalize';
test('Chrome canonical JSON agrees with RFC vectors and nested numeric/Unicode keys',async({page})=>{
 const vectors=JSON.parse(await readFile(new URL('../../test-vectors/jcs.json',import.meta.url),'utf8'));
 const value=[{'2':'two','10':'ten'},{'\n':'lf','"':'quote','💧':'pair','\uE000':'bmp'}];
 await page.goto('/');const actual=await page.evaluate(async ({vectors,value})=>{const {canonicalJson}=await import('/dist/canonical.js');return {rfc:vectors.map(v=>canonicalJson(JSON.parse(v.input))),nested:canonicalJson(value)};},{vectors,value});
 expect(actual.rfc).toEqual(vectors.map(v=>v.canonical));expect(actual.nested).toBe(canonicalize(value));
});
test('Chrome canonical JSON rejects malformed values without normalizing Unicode',async({page})=>{
 await page.goto('/');const result=await page.evaluate(async()=>{const {canonicalJson}=await import('/dist/canonical.js');return {rejected:[undefined,NaN,Infinity,1n,[undefined],Array(1),'\ud800','\udc00',{'\ud800':'key'}].every(v=>{try{canonicalJson(v);return false;}catch{return true;}}),composed:canonicalJson('é'),decomposed:canonicalJson('e\u0301')};});
 expect(result.rejected).toBe(true);expect(result.composed).not.toBe(result.decomposed);
});
test('Chrome WASM signs the independent Unicode order without changing signing domain',async({page})=>{
 const {jcsOrder}=await import('../helpers/jcs-order.mjs'),{body,event}=jcsOrder();await page.goto('/');
 const actual=await page.evaluate(async ({body,event})=>{const wasm=await import('/wasm/purity_wasm.js');await wasm.default();return {verified:JSON.parse(wasm.validate_event(JSON.stringify(event),'1800000001')),signed:JSON.parse(wasm.sign_event(JSON.stringify(body),'00'.repeat(31)+'01','00'.repeat(32),'1800000001'))};},{body,event});
 expect(actual.verified).toEqual(event);expect(actual.signed).toEqual(event);
});

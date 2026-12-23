import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import canonicalize from 'canonicalize';
const module=await import('../../web/dist/canonical.js').catch(()=>({}));
test('browser canonical JSON matches RFC examples and independent JCS ordering',async()=>{
 assert.equal(typeof module.canonicalJson,'function');
 const vectors=JSON.parse(await readFile(new URL('../../test-vectors/jcs.json',import.meta.url),'utf8'));
 for(const vector of vectors)assert.equal(module.canonicalJson(JSON.parse(vector.input)),vector.canonical,vector.name);
 const nested=[{'2':'two','10':'ten'},{'\uE000':'bmp','💧':'pair','\n':'lf','"':'quote','__proto__':'literal'}];
 assert.equal(module.canonicalJson(nested),canonicalize(nested));
 assert.equal(module.canonicalJson(JSON.parse('{"__proto__":"literal"}')),'{"__proto__":"literal"}');
 assert.equal(module.canonicalJson([-0,1e-27,1e30]),'[0,1e-27,1e+30]');
});
test('browser canonical JSON rejects non-JSON and malformed Unicode values',()=>{
 assert.equal(typeof module.canonicalJson,'function');
 for(const value of [undefined,NaN,Infinity,1n,()=>{},new Date(),[undefined],Array(1),{x:undefined},'\ud800','\udc00',{'\ud800':'key'}])assert.throws(()=>module.canonicalJson(value));
 const deep=Array.from({length:66}).reduce(v=>[v],null);assert.throws(()=>module.canonicalJson(deep));
});
test('WASM signing and verification interoperate with independent JCS/BIP340 on Unicode extensions',async()=>{
 const {jcsOrder}=await import('../helpers/jcs-order.mjs'),{createRequire}=await import('node:module'),wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),{body,event}=jcsOrder();
 assert.deepEqual(JSON.parse(wasm.validate_event(JSON.stringify(event),'1800000001')),event);
 assert.deepEqual(JSON.parse(wasm.sign_event(JSON.stringify(body),'00'.repeat(31)+'01','00'.repeat(32),'1800000001')),event);
 const changed=structuredClone(event);changed.extensions[0].data['10']='changed';assert.throws(()=>wasm.validate_event(JSON.stringify(changed),'1800000001'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {BrowserWalletRecoveryArchive as Recovery} from '../../web/dist/local-wallet.js';
import {canonicalJson} from '../../web/dist/canonical.js';

const settings={version:'1',network:'regtest',relays:['wss://relay-a.example/ws','wss://relay-b.example/ws'],bitcoin_chain:'https://chain-a.example/api',purity_chain:'https://chain-b.example/api',bitcoin_profile:'11'.repeat(32),purity_profile:'22'.repeat(32)},key=new Uint8Array(32).fill(71),verifier={derive_browser_wallet_public(){throw Error('unexpected key derivation');}},decryptError=Error('controlled authenticated decryption boundary');
const descriptors=Object.fromEntries(['isSecureContext','navigator','indexedDB','crypto'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));let decrypts=0;
test.before(()=>{for(const [name,value]of Object.entries({isSecureContext:true,navigator:{locks:{}},indexedDB:{open(){throw Error('unexpected quarantine access');}},crypto:{subtle:{importKey:webcrypto.subtle.importKey.bind(webcrypto.subtle),decrypt(){decrypts++;throw decryptError;}}}}))Object.defineProperty(globalThis,name,{configurable:true,value});});
test.after(()=>{for(const [name,descriptor]of Object.entries(descriptors)){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];}});
const envelope=ciphertext=>({format:'purity-local-wallet-recovery-archive-v1',wallet_id:'33'.repeat(32),bitcoin_profile:settings.bitcoin_profile,purity_profile:settings.purity_profile,iv:'44'.repeat(12),ciphertext});

test('actual archive import keeps even lowercase hex limits through the maximum envelope size',async()=>{
 for(const length of [32,34,2097152,4149210,67108896]){const before=decrypts;await assert.rejects(Recovery.import(settings,key,key,canonicalJson(envelope('0'.repeat(length))),verifier),error=>error===decryptError);assert.equal(decrypts,before+1);}
});

test('actual archive import rejects malformed and oversized ciphertext before decryption',async()=>{
 for(const ciphertext of ['', '0'.repeat(30),'0'.repeat(33),'A'+'0'.repeat(31),'g'+'0'.repeat(31),'0'.repeat(32)+'\n','0'.repeat(32)+'\r\n','0'.repeat(67108898)]){const before=decrypts;await assert.rejects(Recovery.import(settings,key,key,canonicalJson(envelope(ciphertext)),verifier),error=>error!==decryptError);assert.equal(decrypts,before);}
});

test('archive format and profile commitments remain checked before authenticated decryption',async()=>{
 for(const modify of [e=>({...e,iv:'0'.repeat(23)}),e=>({...e,bitcoin_profile:settings.purity_profile}),e=>({...e,extra:true}),e=>({...e,format:'future'})]){const before=decrypts;await assert.rejects(Recovery.import(settings,key,key,canonicalJson(modify(envelope('0'.repeat(32)))),verifier),error=>error!==decryptError);assert.equal(decrypts,before);}
 const before=decrypts;await assert.rejects(Recovery.import(settings,key,key,JSON.stringify(envelope('0'.repeat(32))),verifier),error=>error!==decryptError);assert.equal(decrypts,before);
});

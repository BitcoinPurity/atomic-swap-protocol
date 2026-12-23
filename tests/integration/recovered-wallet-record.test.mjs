import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {BrowserLocalWallet as W} from '../../web/dist/local-wallet.js';

const id='11'.repeat(32),pins={bitcoin_profile:'22'.repeat(32),purity_profile:'33'.repeat(32)};
const root={format:'purity-local-wallet-v1',id,...pins,iv:'44'.repeat(12),ciphertext:'55'.repeat(32)};
const encoder=new TextEncoder(),unhex=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
const fixture=async()=>{const m=await import('../../web/dist/recovered-wallet-record.js'),key=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(9),'AES-GCM',false,['encrypt','decrypt']),rows=[{key:id+'/'+'66'.repeat(32),value:{format:'opaque-owned-test',ciphertext:'77'.repeat(32)}}],session=await m.recoveredWalletRowsManifest(rows,id),empty={count:'0',digest:createHash('sha256').update('[]').digest('hex')},metadata={source_kind:'lineage',source_id:'88'.repeat(32),archive_id:'99'.repeat(32),installation_id:'aa'.repeat(32),session_manifest:session,recovery_manifest:empty,sdk_manifest:empty};return {m,key,rows,metadata};};

test('recovered root codec uses exact original root and an independently verifiable AEAD domain',async()=>{
 const f=await fixture(),r=await f.m.sealRecoveredWalletRecord(root,f.metadata,f.key),body=await f.m.openRecoveredWalletRecord(r,f.key,pins);
 const decoded=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(r.iv),additionalData:encoder.encode(JSON.stringify(['Purity/RecoveredWallet/v1',id,pins.bitcoin_profile,pins.purity_profile]))},f.key,unhex(r.ciphertext))));
 assert.deepEqual(decoded,body);assert.deepEqual(body.root,root);assert.deepEqual(body.metadata,f.metadata);assert.equal(r.format,'purity-local-wallet-recovered-v1');
 assert.equal(body.format,'purity-local-wallet-recovered-body-v1');assert.ok(!JSON.stringify(r).includes('opaque-owned-test'));assert.equal(f.m.validateRecoveredWalletRecord(r,id,pins).id,id);
 await assert.rejects(crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(r.iv),additionalData:encoder.encode(JSON.stringify(['Purity/LocalWallet/v1',id,pins.bitcoin_profile,pins.purity_profile]))},f.key,unhex(r.ciphertext)));
});
test('complete owned row manifest captures exact unknown records without dropping or accepting foreign and duplicate routes',async()=>{
 const f=await fixture(),r=await f.m.recoveredWalletRowsManifest(f.rows,id);assert.equal(r.count,'1');assert.equal(r.digest,createHash('sha256').update(canonicalize(f.rows)).digest('hex'));
 for(const rows of [[...f.rows,...f.rows],[{key:'future/'+'ab'.repeat(32)+'/x',value:{}}],[{key:id+'/z',value:{}},{key:id+'/a',value:{}}]])await assert.rejects(f.m.recoveredWalletRowsManifest(rows,id));
 const extra=[{key:'future/'+id+'/x',value:{future:true}},...f.rows].sort((a,b)=>a.key<b.key?-1:1);assert.equal((await f.m.recoveredWalletRowsManifest(extra,id)).count,'2');
});
test('root codec refuses wrong pins keys routes authority-like extra fields and metadata counts',async()=>{
 const f=await fixture(),r=await f.m.sealRecoveredWalletRecord(root,f.metadata,f.key),wrong=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(8),'AES-GCM',false,['encrypt','decrypt']);
 await assert.rejects(f.m.openRecoveredWalletRecord(r,wrong,pins));await assert.rejects(f.m.openRecoveredWalletRecord(r,f.key,{...pins,purity_profile:'ab'.repeat(32)}));
 for(const m of [{...f.metadata,funds_authorized:true},{...f.metadata,source_kind:'remote'},{...f.metadata,session_manifest:{...f.metadata.session_manifest,count:'01'}},{...f.metadata,session_manifest:{...f.metadata.session_manifest,count:'65537'}}])await assert.rejects(f.m.sealRecoveredWalletRecord(root,m,f.key));
 await assert.rejects(f.m.sealRecoveredWalletRecord({...root,id:'ac'.repeat(32),bitcoin_profile:pins.purity_profile},f.metadata,f.key));
});
test('codec captures root metadata and check callback before await and rejects close or cancellation',async()=>{
 const f=await fixture(),copy=structuredClone(root),metadata=structuredClone(f.metadata),options={check:()=>{}},pending=f.m.sealRecoveredWalletRecord(copy,metadata,f.key,options);
 copy.ciphertext='00'.repeat(32);metadata.source_id='ab'.repeat(32);options.check=()=>{throw Error('replaced');};const r=await pending,opened=await f.m.openRecoveredWalletRecord(r,f.key,pins);assert.deepEqual(opened.root,root);assert.equal(opened.metadata.source_id,f.metadata.source_id);
 let checks=0;await assert.rejects(f.m.sealRecoveredWalletRecord(root,f.metadata,f.key,{check:()=>{if(++checks===2)throw Error('cancelled');}}));
});
test('all envelope/body fields and canonical body bytes remain strict under valid owner encryption',async()=>{
 const f=await fixture(),r=await f.m.sealRecoveredWalletRecord(root,f.metadata,f.key),body=await f.m.openRecoveredWalletRecord(r,f.key,pins);
 for(const changed of [{...r,extra:true},{...r,id:'ab'.repeat(32)},{...r,ciphertext:'00'.repeat(16)}])await assert.rejects(f.m.openRecoveredWalletRecord(changed,f.key,pins));
 const raw=JSON.stringify({...body,extra:true}),encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv:unhex(r.iv),additionalData:encoder.encode(JSON.stringify(['Purity/RecoveredWallet/v1',id,pins.bitcoin_profile,pins.purity_profile]))},f.key,encoder.encode(raw));
 await assert.rejects(f.m.openRecoveredWalletRecord({...r,ciphertext:Buffer.from(encrypted).toString('hex')},f.key,pins));
});
test('recovered wallet has a separate readonly opener instead of returning an ordinary wallet',()=>{assert.equal(typeof W.openRecovered,'function');});

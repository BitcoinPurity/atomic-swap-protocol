import test from 'node:test';import assert from 'node:assert/strict';import {createHash,hkdfSync,createDecipheriv,createCipheriv} from 'node:crypto';
import {RecoveryBundle} from '../../web/dist/wallet-recovery-bundle.js';import {canonicalJson} from '../../web/dist/canonical.js';
const id=n=>n.toString(16).padStart(2,'0').repeat(32),pins={bitcoin_profile:id(1),purity_profile:id(2)},meta={source_workspace_id:id(3),archive_id:id(4),wallet_id:id(5),...pins},key=new Uint8Array(32).fill(41),snapshot=()=>({...meta,source_workspaces:[],legacy_backups:[],migration_rows:[],recovery_rows:[],sdk_rows:[{key:id(6),value:{epoch:'1',opaque:'SDK sealed bytes'}}]});
async function workspace(){const {workspaceAad}=await import('../../web/dist/wallet-recovery-workspace.js'),e={format:'purity-wallet-recovery-workspace-v1',archive_id:meta.archive_id,wallet_id:meta.wallet_id,...pins,iv:'11'.repeat(12),ciphertext:''},aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']),b={format:'purity-wallet-recovery-workspace-body-v1',base_archive:'opaque archive for pure codec only',recovery_rows:[],sdk_rows:[{key:id(6),value:{opaque:true}}]};e.ciphertext=Buffer.from(await crypto.subtle.encrypt({name:'AES-GCM',iv:Buffer.from(e.iv,'hex'),additionalData:workspaceAad(e),tagLength:128},aes,Buffer.from(canonicalJson(b)))).toString('hex');const packet=canonicalJson(e),hash=createHash('sha256').update(packet).digest('hex');return {packet,row:{key:hash,value:{format:'purity-wallet-recovery-workspace-quarantine-v1',id:hash,workspace:packet}}};}
async function source(){const w=await workspace(),s=snapshot();s.source_workspace_id=w.row.key;s.source_workspaces=[w.row];return s;}
test('flat bundle encrypts local rows and preserves exact legacy workspace bytes without any authority',async()=>{const s=await source(),h=await RecoveryBundle.create(s,key);try{const packet=h.exportEncrypted(),opened=await RecoveryBundle.open(packet,key,pins);try{assert.equal(h.id,createHash('sha256').update(packet).digest('hex'));assert.deepEqual(opened.readSnapshot(),{...s,prior_bundles:[]});const summary=opened.getSummary();assert.equal(summary.container_authenticated,true);assert.equal(summary.native_history_validated,false);for(const k of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])assert.equal(summary[k],false);assert.equal(opened.readLegacyFile(s.source_workspace_id),s.source_workspaces[0].value.workspace);assert.ok(!packet.includes('SDK sealed bytes'));}finally{opened.close();}}finally{h.close();}});
test('unchanged records reuse frames and every prior package reconstructs byte for byte across eight generations',async()=>{const s=await source(),handles=[],packets=[];try{for(let n=0;n<8;n++){const h=await RecoveryBundle.create({...s,sdk_rows:[{key:id(6),value:{epoch:String(n+1),opaque:'x'.repeat(65536)}}]},key,{priors:handles.length?[handles.at(-1)]:[]});handles.push(h);packets.push(h.exportEncrypted());for(let i=0;i<n;i++)assert.equal(await h.reconstructPrior(handles[i].id),packets[i]);}assert.ok(packets.at(-1).length<packets[0].length*12);assert.equal(handles.at(-1).getSummary().prior_bundles,7);}finally{for(const h of handles)h.close();}});
test('records removed from the current SDK view remain explicit null while historical ciphertext stays reconstructable',async()=>{const s=await source(),first=await RecoveryBundle.create(s,key),next=await RecoveryBundle.create({...s,sdk_rows:[]},key,{priors:[first]});try{assert.deepEqual(next.readSnapshot().sdk_rows,[{key:id(6),value:null}]);assert.equal(await next.reconstructPrior(first.id),first.exportEncrypted());}finally{next.close();first.close();}});
test('manifest crypto independently matches Node HKDF and AES-GCM and binds exact purpose/AAD',async()=>{const h=await RecoveryBundle.create(await source(),key);try{const p=JSON.parse(h.exportEncrypted()),root=p.frames.find(f=>f.id===p.root_frame_id).value,k=hkdfSync('sha256',key,new Uint8Array(32),Buffer.from('Purity/WalletRecoveryBundle/v3/manifest'),32),raw=Buffer.from(root.ciphertext,'hex'),dec=createDecipheriv('aes-256-gcm',k,Buffer.from(root.iv,'hex'));dec.setAAD(Buffer.from(canonicalJson(['Purity/WalletRecoveryBundleFrame/v3','manifest'])));dec.setAuthTag(raw.subarray(-16));const plain=Buffer.concat([dec.update(raw.subarray(0,-16)),dec.final()]);assert.equal(JSON.parse(plain).format,'purity-wallet-recovery-bundle-manifest-v3');}finally{h.close();}});
for(const mode of ['wrong-key','wrong-pins','extra','missing','duplicate','bad-hash','noncanonical','unknown'])test(`flat reader rejects ${mode} without returning a partial view`,async()=>{const h=await RecoveryBundle.create(await source(),key);try{const raw=h.exportEncrypted(),p=JSON.parse(raw);let bytes=key,expected=pins;if(mode==='wrong-key')bytes=new Uint8Array(32).fill(42);if(mode==='wrong-pins')expected={...pins,purity_profile:id(99)};if(mode==='extra')p.frames.push({id:id(90),value:{opaque:true}});if(mode==='missing')p.frames=p.frames.filter(f=>f.id!==p.root_frame_id);if(mode==='duplicate')p.frames.push(p.frames[0]);if(mode==='bad-hash')p.frames[0].id=id(91);if(mode==='unknown')p.format='unknown';await assert.rejects(RecoveryBundle.open(mode==='noncanonical'?' '+raw:canonicalJson(p),bytes,expected));}finally{h.close();}});
test('wrong-key priors, changed ownership, malformed legacy bytes, cancellation and closed handles fail locally',async()=>{const s=await source(),h=await RecoveryBundle.create(s,key);try{await assert.rejects(RecoveryBundle.create(s,new Uint8Array(32).fill(42),{priors:[h]}));await assert.rejects(RecoveryBundle.create({...s,wallet_id:id(88)},key,{priors:[h]}));const bad=structuredClone(s);bad.source_workspaces[0].value.workspace+=' ';await assert.rejects(RecoveryBundle.create(bad,key));await assert.rejects(RecoveryBundle.open(h.exportEncrypted(),key,pins,{check:()=>{throw Error('cancelled');}}));h.close();assert.throws(()=>h.readSnapshot());await assert.rejects(RecoveryBundle.create(s,key,{priors:[h]}));}finally{h.close();}});
test('reader honors cancellation during the final file digest before exposing an authenticated handle',async()=>{const h=await RecoveryBundle.create(await source(),key),packet=h.exportEncrypted(),original=crypto.subtle.digest;let cancelled=false;crypto.subtle.digest=async function(algorithm,data){const result=await original.call(this,algorithm,data);if(new TextDecoder().decode(data)===packet)cancelled=true;return result;};try{await assert.rejects(RecoveryBundle.open(packet,key,pins,{check:()=>{if(cancelled)throw Error('cancelled at digest');}}));}finally{crypto.subtle.digest=original;h.close();}});

const vector=JSON.parse(await(await import('node:fs/promises')).readFile(new URL('../../test-vectors/local-wallet/recovery-flat-bundle-v3.json',import.meta.url),'utf8'));
test('fixed independent vector opens with exact record, legacy bytes, frame digests and file ID',async()=>{const h=await RecoveryBundle.open(vector.packet,Buffer.from(vector.backup_key_hex,'hex'),vector.pins);try{assert.equal(h.id,vector.file_id);assert.equal(h.exportEncrypted(),vector.packet);assert.deepEqual(h.readSnapshot().sdk_rows,[{key:vector.record.key,value:vector.record.value}]);for(const purpose of ['manifest','record'])assert.equal(Buffer.from(hkdfSync('sha256',Buffer.from(vector.backup_key_hex,'hex'),Buffer.alloc(32),Buffer.from('Purity/WalletRecoveryBundle/v3/'+purpose),32)).toString('hex'),vector.derived_key_hex[purpose]);}finally{h.close();}});
function alteredManifest(change){const p=JSON.parse(vector.packet),root=p.frames.find(f=>f.id===p.root_frame_id),m=structuredClone(vector.manifest);change(m);const cipher=createCipheriv('aes-256-gcm',Buffer.from(vector.derived_key_hex.manifest,'hex'),Buffer.from('44'.repeat(12),'hex'));cipher.setAAD(Buffer.from(canonicalJson(['Purity/WalletRecoveryBundleFrame/v3','manifest'])));root.value.iv='44'.repeat(12);root.value.ciphertext=Buffer.concat([cipher.update(canonicalJson(m)),cipher.final(),cipher.getAuthTag()]).toString('hex');root.id=createHash('sha256').update(canonicalJson(root.value)).digest('hex');p.root_frame_id=root.id;p.frames.sort((a,b)=>a.id<b.id?-1:1);return canonicalJson(p);}
for(const mode of ['missing-ref','wrong-row-key','wrong-owner','orphan','unknown-field','duplicate-inventory','cycle'])test(`authenticated manifest rejects ${mode} with no partial view`,async()=>{const packet=alteredManifest(m=>{if(mode==='missing-ref')m.sdk_rows[0].ref=id(80);if(mode==='wrong-row-key')m.sdk_rows[0].key=id(81);if(mode==='wrong-owner')m.wallet_id=id(82);if(mode==='orphan')m.sdk_rows=[];if(mode==='unknown-field')m.extra=true;if(mode==='duplicate-inventory')m.frame_ids.push(m.frame_ids[0]);if(mode==='cycle')m.prior_bundles=[{file_id:vector.file_id,root_frame_id:JSON.parse(vector.packet).root_frame_id}];});await assert.rejects(RecoveryBundle.open(packet,key,pins));});
test('matching content hash never replaces an invalid AEAD authentication tag',async()=>{const p=JSON.parse(vector.packet),r=p.frames.find(f=>f.id===p.root_frame_id);r.value.ciphertext='00'+r.value.ciphertext.slice(2);r.id=createHash('sha256').update(canonicalJson(r.value)).digest('hex');p.root_frame_id=r.id;p.frames.sort((a,b)=>a.id<b.id?-1:1);await assert.rejects(RecoveryBundle.open(canonicalJson(p),key,pins));});
test('byte-identical current records reuse their original frame without a new encryption',async()=>{const s=await source(),a=await RecoveryBundle.create(s,key),b=await RecoveryBundle.create(s,key,{priors:[a]});try{const get=h=>JSON.parse(h.exportEncrypted()).frames.filter(f=>f.value.purpose==='record');assert.deepEqual(get(b),get(a));assert.equal(await b.reconstructPrior(a.id),a.exportEncrypted());}finally{a.close();b.close();}});
test('legacy lineage v1 and v2 carriers authenticate with their original domain and exact bytes',async()=>{const {lineageAad}=await import('../../web/dist/wallet-recovery-lineage.js'),s=await source(),aes=await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt']);for(const version of [1,2]){const e={format:'purity-wallet-recovery-lineage-v'+version,...meta,source_workspace_id:s.source_workspace_id,iv:(version===1?'55':'66').repeat(12),ciphertext:''},b={format:'purity-wallet-recovery-lineage-body-v'+version,source_workspaces:s.source_workspaces,prior_backups:[],migration_rows:[],recovery_rows:[],sdk_rows:s.sdk_rows};e.ciphertext=Buffer.from(await crypto.subtle.encrypt({name:'AES-GCM',iv:Buffer.from(e.iv,'hex'),additionalData:lineageAad(e),tagLength:128},aes,Buffer.from(canonicalJson(b)))).toString('hex');const packet=canonicalJson(e),file=createHash('sha256').update(packet).digest('hex'),h=await RecoveryBundle.create({...s,legacy_backups:[{key:'lineage/'+file,value:{format:'purity-wallet-recovery-lineage-quarantine-v1',id:file,backup:packet}}]},key);try{assert.equal(h.readLegacyFile(file),packet);}finally{h.close();}}});
test('input and pin mutations after the first await cannot change the captured snapshot',async()=>{const s=await source(),before=structuredClone(s),copy=new Uint8Array(key),pending=RecoveryBundle.create(s,copy);s.wallet_id=id(98);s.sdk_rows=[];copy.fill(0);const h=await pending;try{assert.deepEqual(h.readSnapshot(),{...before,prior_bundles:[]});const p={...pins},raw=new Uint8Array(key),opening=RecoveryBundle.open(h.exportEncrypted(),raw,p);p.purity_profile=id(98);raw.fill(0);const second=await opening;second.close();}finally{h.close();}});
for(const entry of ['open','create'])test(`${entry} rejects a number array instead of silently coercing it into key bytes`,async()=>{const s=await source(),h=await RecoveryBundle.create(s,key);try{await assert.rejects((entry==='open'?RecoveryBundle.open(h.exportEncrypted(),Array.from(key),pins):RecoveryBundle.create(s,Array.from(key))).then(h=>{h.close();return h;}));}finally{h.close();}});
for(const entry of ['create','open'])test(`${entry} clears its private key copy when initial input validation fails`,async()=>{const s=await source();s.sdk_rows[0].value=()=>{};const Original=Uint8Array,copies=[];globalThis.Uint8Array=new Proxy(Original,{construct(target,args,newTarget){const out=Reflect.construct(target,args,newTarget);if(args[0]===key)copies.push(out);return out;}});try{await assert.rejects(entry==='create'?RecoveryBundle.create(s,key):RecoveryBundle.open('not JSON',key,pins));assert.equal(copies.length,1);assert.equal(copies.every(copy=>copy.every(n=>n===0)),true);}finally{globalThis.Uint8Array=Original;for(const copy of copies)copy.fill(0);}});

test('local flat bundle rereads verify the complete canonical packet with one UTF-8 encoding',async()=>{
 const {assertStoredBundleFrames,bundleStorageRows,readBundlePacket}=await import('../../web/dist/wallet-recovery-bundle-store.js');
 const s=await source();
 s.sdk_rows[0].value.opaque='\u5386\u53f2é🙂'.repeat(1024);
 const handle=await RecoveryBundle.create(s,key);
 const originalEncode=TextEncoder.prototype.encode,encodedLengths=[];
 try{
  const expected=handle.exportEncrypted(),{record,rows}=bundleStorageRows(handle);
  const items=new Map(rows.map(row=>[row.key,row.value]));
  items.set('lineage/'+record.id,record);
  const db={transaction(storeName,mode){
   assert.equal(storeName,'workspaces');assert.equal(mode,'readonly');
   let aborted=false;const requests=[],tx={objectStore(name){assert.equal(name,storeName);return {get(key){
    const request={result:structuredClone(items.get(key))};requests.push(request);return request;
   }};},abort(){aborted=true;queueMicrotask(()=>tx.onabort());}};
   queueMicrotask(()=>{for(const request of requests){if(aborted)break;request.onsuccess?.();}if(!aborted)tx.oncomplete();});
   return tx;
  }};
  TextEncoder.prototype.encode=function(value){
   const bytes=originalEncode.call(this,value);encodedLengths.push(bytes.length);return bytes;
  };
  assert.equal(await readBundlePacket(db,record,()=>{}),expected);
  assert.deepEqual(encodedLengths,[Buffer.byteLength(expected)]);
  const frames=new Map(rows.filter(row=>row.key.startsWith('bundle-frame/')).map(row=>[row.key,structuredClone(row.value)]));
  const frameKey=frames.keys().next().value;
  const frame=items.get(frameKey),original=frame.value;
  encodedLengths.length=0;
  await assertStoredBundleFrames(db,record,frames,()=>{});
  assert.deepEqual(encodedLengths,[]);
  items.delete(frameKey);
  await assert.rejects(assertStoredBundleFrames(db,record,frames,()=>{}));
  items.set(frameKey,frame);
  frame.value={...original,format:'different'};
  await assert.rejects(assertStoredBundleFrames(db,record,frames,()=>{}));
  frame.value=original;
  items.set('lineage/'+record.id,{...record,wallet_id:id(99)});
  await assert.rejects(assertStoredBundleFrames(db,record,frames,()=>{}));
  items.set('lineage/'+record.id,record);
  let checks=0;
  await assert.rejects(assertStoredBundleFrames(db,record,frames,()=>{if(++checks===2)throw Error('cancelled');}));
  assert.equal(checks,2);
  frame.value=Array.from({length:62}).reduce(value=>[value],null);
  await assert.rejects(readBundlePacket(db,record,()=>{}),/canonical JSON depth exceeded/);
  frame.value={...original,format:'different'};
  await assert.rejects(readBundlePacket(db,record,()=>{}),/The local source for the flat recovery backup has changed/);
 }finally{TextEncoder.prototype.encode=originalEncode;handle.close();}
});

test('lineage export returns the packet from the final authenticated read without reading it a third time',async()=>{
 const [{readFileSync},{default:ts}]=await Promise.all([import('node:fs'),import('typescript')]);
 const file=ts.createSourceFile('local-wallet.ts',readFileSync('web/src/local-wallet.ts','utf8'),ts.ScriptTarget.ES2022,true);
 const lineage=file.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='BrowserWalletRecoveryLineage');
 const methods=[lineage.members.some(node=>ts.isMethodDeclaration(node)&&node.name.getText(file)==='#checkedPacket')?'#checkedPacket':'#summary','getSummary','exportEncrypted'].map(name=>lineage.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(file)===name).getText(file));
 const model=`return class {id='source';#operations=new Set();#check(signal){signal?.throwIfAborted();}#read(check){check();return read();}#decode(packet,check){check();return decode(packet);}${methods.join('\n')}}`;
 const program=ts.transpileModule(model,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const mode of ['export','summary','changed','abort']){
  const calls=[],summary={container_authenticated:true},stop=new AbortController();
  const create=new Function('navigator','read','decode','invalid',program);
  const Subject=create({locks:{request:async(_key,{signal},fn)=>{signal.throwIfAborted();return fn();}}},async()=>{
   calls.push('read');
   if(calls.length===3&&mode==='changed')throw Error('changed source');
   if(calls.length===3&&mode==='abort')stop.abort();
   return {backup:'original packet'};
  },async packet=>{calls.push('decode');assert.equal(packet,'original packet');return {id:'source',summary};},()=>Error('invalid source'));
  const value=new Subject();
  if(mode==='export')assert.equal(await value.exportEncrypted({signal:stop.signal}),'original packet');
  if(mode==='summary')assert.equal(await value.getSummary({signal:stop.signal}),summary);
  if(mode==='changed')await assert.rejects(value.exportEncrypted({signal:stop.signal}),/changed source/);
  if(mode==='abort')await assert.rejects(value.exportEncrypted({signal:stop.signal}),{name:'AbortError'});
  assert.deepEqual(calls,['read','decode','read']);
 }
});

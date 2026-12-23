import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {canonicalJson} from '../../web/dist/canonical.js';
import {sameStoredJson,assertStoredScope} from '../../web/dist/wallet-stored-scope.js';

const text=readFileSync('web/src/local-wallet.ts','utf8'),file=ts.createSourceFile('local-wallet.ts',text,ts.ScriptTarget.ES2022,true),subject=file.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='BrowserWalletRecoveryArchive');
const methods=['#read','#saveRecoveryRecord','#saveArchiveRefund','#saveArchiveRedeem'].map(name=>subject.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(file)===name).getText(file)).join('\n');
const functions=['object','recoveryRecord','recoveryStoredValue','captureWorkspaceRows','walletInstallRows'].map(name=>file.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name)?.getText(file)??'').join('\n');
const importer=['import','open'].map(name=>subject.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(file)===name).getText(file)).join('\n');
const program=ts.transpileModule(functions+`\nconst Subject=class BrowserWalletRecoveryArchive{
 #db;#record;#archiveRows;#installedProtection;#unlock=storageKey;id;
 constructor(db,record){this.#db=db;this.#record=record;this.id=record.id;}
 #check(){check();}async #summary(){return this.#read();}#close(){closed();}close(){this.#close();}
 ${methods}\n${importer}
 read(){return this.#read();}
 save(kind,record,previous,pair){return kind==='recovery'?this.#saveRecoveryRecord(record,previous,check,pair):kind==='refund'?this.#saveArchiveRefund(record,previous,check):this.#saveArchiveRedeem(record,previous,check);}
 };`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+'\nreturn {Subject,decode:recoveryRecord,captureWorkspaceRows,walletInstallRows,recoveryStoredValue:typeof recoveryStoredValue===\'function\'?recoveryStoredValue:undefined};';
const storageKey=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt']);
const id='11'.repeat(32),session='22'.repeat(32),nonce='33'.repeat(32),binding='44'.repeat(32),legacy='purity-local-wallet-recovery-quarantine-v1',packed='purity-local-wallet-recovery-quarantine-packed-v1';
const envelope=body=>canonicalJson({bitcoin_profile:'55'.repeat(32),ciphertext:Buffer.from(body).toString('hex'),format:'purity-local-wallet-recovery-archive-v1',iv:'66'.repeat(12),purity_profile:'77'.repeat(32),wallet_id:'88'.repeat(32)});
const fixture=(body=new Uint8Array(64).fill(171))=>{const archive=envelope(body),marker='"ciphertext":"',start=archive.indexOf(marker)+marker.length,end=archive.indexOf('"',start);return {record:{format:legacy,id,archive},stored:{format:packed,id,archive:{prefix:archive.slice(0,start),ciphertext:body.slice(),suffix:archive.slice(end)}}};};
const range={bound:(lower,upper)=>({lower,upper})};globalThis.IDBKeyRange=range;
function database(rows=[],{durability='strict',manual=false}={}){
 const values=new Map(rows.map(([k,v])=>[k,structuredClone(v)])),transactions=[],writes=[];
 const db={transaction(store,mode='readonly',options){
  const initial=new Map([...values].map(([k,v])=>[k,structuredClone(v)])),pending=[],staged=[],tx={store,mode,options,durability,aborted:false,completed:false,abort(){if(this.aborted||this.completed)return;this.aborted=true;queueMicrotask(()=>this.onabort?.());}},select=(scope,limit)=>[...initial].filter(([k])=>scope===undefined||typeof scope==='string'?scope===undefined||k===scope:k>=scope.lower&&k<=scope.upper).sort(([a],[b])=>a<b?-1:a>b?1:0).slice(0,limit),request=(value,action)=>{const q={result:value};pending.push(()=>{if(tx.aborted)return;action?.();q.onsuccess?.();});return q;};
  tx.objectStore=name=>{assert.equal(name,store);return {
   get:key=>request(structuredClone(initial.get(key))),getKey:key=>request(initial.has(key)?key:undefined),getAllKeys:(scope,limit)=>request(select(scope,limit).map(([k])=>k)),getAll:(scope,limit)=>request(select(scope,limit).map(([,v])=>structuredClone(v))),
   add:(value,key)=>request(undefined,()=>{if(initial.has(key)||staged.some(r=>r.key===key)){tx.abort();return;}staged.push({op:'add',key,value:structuredClone(value)});}),
   put:(value,key)=>request(undefined,()=>staged.push({op:'put',key,value:structuredClone(value)})),
   openCursor(){const entries=select(undefined),q={result:null};let index=0;const next=()=>pending.push(()=>{if(tx.aborted)return;const row=entries[index++];q.result=row?{key:row[0],value:structuredClone(row[1]),continue:next}:null;q.onsuccess?.();});next();return q;}
  };};
  tx.drain=()=>{while(pending.length&&!tx.aborted)pending.shift()();};tx.finish=()=>{tx.drain();if(tx.aborted)return;tx.completed=true;for(const row of staged){values.set(row.key,row.value);writes.push(row);}tx.oncomplete?.();};transactions.push(tx);if(!manual)queueMicrotask(()=>tx.finish());return tx;
 },close(){}};
 return {db,values,transactions,writes};
}
function model(record,db,{slow=false,fromHex=true,check=()=>{}}={}){
 let closed=0,checks=0;
 class SlowBytes extends Uint8Array{static fromHex=undefined;toHex=undefined;}
 const ctor=slow?SlowBytes:fromHex?Uint8Array:new Proxy(Uint8Array,{get(target,name){return name==='fromHex'?undefined:Reflect.get(target,name);}}),hex=value=>Buffer.from(value).toString('hex'),globals={Uint8Array:ctor,ArrayBuffer,TextEncoder,TextDecoder,DOMException,crypto,storageKey,canonicalJson,sameStoredJson,hex,bytes:raw=>new ctor(Buffer.from(raw,'hex')),encoder:new TextEncoder(),invalid:()=>Error('invalid fixture source'),check(){checks++;check(checks);},closed(){closed++;},capable(){},parseTradingSettings:value=>value,key:async value=>value,authenticateRecoveryArchive:async archive=>{assert.equal(archive,record.archive);return {summary:{archive_id:record.id}};},recoveryDatabase:async()=>db,navigator:{locks:{request:async(_name,_options,fn)=>fn()}},IDBKeyRange:range,WORKSPACE_MAX_ROWS:65536,WORKSPACE_MAX_BYTES:67108864,...Object.fromEntries(['validateRecoveryCommitRecord','validateRecoverySigningRecord','validateRecoveryRetry','validateArchiveRefundSignature','validateArchiveRefundSend','validateArchiveRedeemSignature','validateArchiveRedeemSend'].map(name=>[name,()=>{}]))};
 const context=vm.compileFunction(program,Object.keys(globals))(...Object.values(globals));return {context,subject:new context.Subject(db,record),decode:context.decode,normalize:(key,value)=>context.recoveryStoredValue('archives',key,value),checks:()=>checks,closed:()=>closed,ctor};
}

test('packed recovery reads reconstruct every original byte only after transaction completion',async()=>{
 const {record,stored}=fixture(new Uint8Array(1048576).fill(171)),d=database([[id,stored]],{manual:true}),m=model(record,d.db);let resolved=false;const result=m.subject.read().then(v=>{resolved=true;return v;});d.transactions[0].drain();await Promise.resolve();assert.equal(resolved,false);d.transactions[0].finish();assert.equal((await result).archive,record.archive);assert.equal(m.checks(),2);assert.equal(d.transactions[0].mode,'readonly');
});
test('legacy recovery records remain exact strings and retain native record identity',async()=>{
 const {record}=fixture(),d=database([[id,record]]),m=model(record,d.db);assert.equal(m.decode(record,id),record);assert.equal((await m.subject.read()).archive,record.archive);assert.equal(m.decode({...record,archive:'not parsed here'},id).archive,'not parsed here');
});
test('packed recovery rejects changed ciphertext prefix suffix identity and malformed storage shapes',async()=>{
 const {record,stored}=fixture(),mutations=[undefined,null,{}, {...stored,id:session},{...stored,extra:1},{...stored,archive:{...stored.archive,extra:1}},{...stored,archive:{...stored.archive,prefix:3}},{...stored,archive:{...stored.archive,suffix:null}},{...stored,archive:{...stored.archive,prefix:'x'.repeat(513)}},{...stored,archive:{...stored.archive,ciphertext:[171]}},{...stored,archive:{...stored.archive,ciphertext:new Uint16Array(64)}},{...stored,archive:{...stored.archive,ciphertext:new Uint8Array(15)}},{...stored,archive:{...stored.archive,ciphertext:new Uint8Array(33554449)}},{...stored,archive:{...stored.archive,ciphertext:new Uint8Array(64).fill(172)}},{...stored,archive:{...stored.archive,prefix:' '+stored.archive.prefix}},{...stored,archive:{...stored.archive,suffix:stored.archive.suffix+' '}}];
 for(const raw of mutations){const d=database(raw===undefined?[]:[[id,raw]]),m=model(record,d.db);await assert.rejects(m.subject.read());assert.equal(d.writes.length,0);}
});
test('packed recovery read cancellation and transaction abort cannot return a decoded source',async()=>{
 const {record,stored}=fixture();for(const mode of ['abort','cancel']){const d=database([[id,stored]],{manual:true}),m=model(record,d.db,{check:n=>{if(mode==='cancel'&&n===2)throw Error('closed');}}),result=m.subject.read();if(mode==='abort')d.transactions[0].abort();else d.transactions[0].finish();await assert.rejects(result);}
});
test('packed recovery decode honors byte view bounds and supports a synchronous older-browser fallback',()=>{
 const {record,stored}=fixture(),body=new Uint8Array(stored.archive.ciphertext.length+2).fill(171);body[0]=0;body[body.length-1]=255;stored.archive.ciphertext=body.subarray(1,-1);const m=model(record,database().db);assert.equal(m.decode(stored,id).archive,record.archive);const slow=model(record,database().db,{slow:true});stored.archive.ciphertext=new slow.ctor(stored.archive.ciphertext);assert.equal(slow.decode(stored,id).archive,record.archive);
});
test('actual archive import writes one strict versioned packed source while retaining original archive identity',async()=>{
 const {record}=fixture(),d=database(),m=model(record,d.db),settings={bitcoin_profile:'55'.repeat(32),purity_profile:'77'.repeat(32)},handle=await m.context.Subject.import(settings,new Uint8Array(32),new Uint8Array(32),record.archive,{derive_browser_wallet_public(){}});assert.equal(handle.id,id);assert.equal(d.values.get(id).format,packed);assert(d.values.get(id).archive.ciphertext instanceof Uint8Array);assert.equal(m.decode(d.values.get(id),id).archive,record.archive);assert.equal(d.writes.length,1);assert.equal(d.transactions[0].mode,'readwrite');assert.equal(d.transactions[0].options.durability,'strict');
 await assert.rejects(m.context.Subject.import(settings,new Uint8Array(32),new Uint8Array(32),record.archive,{derive_browser_wallet_public(){}}));assert.equal(d.writes.length,1);
});
test('archive import failure of strict durability never commits a root record',async()=>{
 const {record}=fixture(),d=database([],{durability:'relaxed'}),m=model(record,d.db);await assert.rejects(m.context.Subject.import({bitcoin_profile:'55',purity_profile:'77'},new Uint8Array(32),new Uint8Array(32),record.archive,{derive_browser_wallet_public(){}}));assert.equal(d.writes.length,0);assert.equal(d.values.size,0);
});
test('actual cold open accepts old and packed roots and checks the expected archive identity',async()=>{
 const {record,stored}=fixture(),settings={bitcoin_profile:'55',purity_profile:'77'};
 for(const value of [record,stored]){const d=database([[id,value]]),m=model(record,d.db),handle=await m.context.Subject.open(id,settings,new Uint8Array(32),new Uint8Array(32),{derive_browser_wallet_public(){}},{expected_digest:id});assert.equal((await handle.read()).archive,record.archive);assert.equal(d.writes.length,0);handle.close();}
 const d=database([[id,stored]]),m=model(record,d.db);await assert.rejects(m.context.Subject.open(id,settings,new Uint8Array(32),new Uint8Array(32),{derive_browser_wallet_public(){}},{expected_digest:session}));assert.equal(d.transactions.length,0);
});
test('actual archive import preserves the synchronous fallback when native fromHex is absent',async()=>{
 const {record}=fixture(),d=database(),m=model(record,d.db,{fromHex:false}),handle=await m.context.Subject.import({bitcoin_profile:'55',purity_profile:'77'},new Uint8Array(32),new Uint8Array(32),record.archive,{derive_browser_wallet_public(){}});assert.equal(d.values.get(id).format,packed);assert.equal((await handle.read()).archive,record.archive);
});

for(const kind of ['recovery','refund','redeem']){
 const format=kind==='recovery'?'purity-local-wallet-recovery-commit-v1':kind==='refund'?'purity-wallet-archive-refund-signature-v1':'purity-wallet-archive-public-redeem-signature-v1',row={format,nonce,session_id:session,binding_id:binding,role:'Participant',status:'intent'};
 test(kind+' atomic source CAS accepts legacy and packed originals without moving writes outside the transaction',async()=>{
  for(const binary of [false,true]){const {record,stored}=fixture(),d=database([[id,binary?stored:record]]),m=model(record,d.db);await m.subject.save(kind,row);assert.equal(d.writes.length,1);const tx=d.transactions.find(tx=>tx.mode==='readwrite');assert(tx.completed);assert.equal(tx.options.durability,'strict');assert.equal(m.decode(d.values.get(id),id).archive,record.archive);}
 });
 test(kind+' atomic source CAS rejects a concurrent full-source change before any sidecar write',async()=>{
  const {record,stored}=fixture(),d=database([[id,stored]]),m=model(record,d.db),read=m.subject.read.bind(m.subject);let changed=false;m.subject.read=read;const original=d.db.transaction;d.db.transaction=(...args)=>{if(args[1]==='readwrite'&&!changed){changed=true;const value=structuredClone(stored);value.archive.ciphertext[17]^=1;d.values.set(id,value);}return original(...args);};await assert.rejects(m.subject.save(kind,row));assert(changed);assert.equal(d.writes.length,0);assert(d.transactions.some(tx=>tx.aborted));
 });
 test(kind+' atomic source CAS retains strict durability previous-row and count limits',async()=>{
  const prefix=kind==='recovery'?'commit':kind==='refund'?'refund-sign':'redeem-sign',slot=prefix+'/'+id+'/'+session+'/'+nonce;
  for(const mode of ['durability','previous','limit']){const {record,stored}=fixture(),rows=[[id,stored]];if(mode==='previous')rows.push([slot,{old:true}]);if(mode==='limit')for(let i=0;i<128;i++)rows.push([prefix+'/'+id+'/'+session+'/'+i.toString(16).padStart(64,'0'),{old:true}]);const d=database(rows,{durability:mode==='durability'?'relaxed':'strict'}),m=model(record,d.db);await assert.rejects(m.subject.save(kind,row));assert.equal(d.writes.length,0);}
 });
}

test('workspace capture normalizes only an included archive root and preserves canonical backup bytes',async()=>{
 const {record,stored}=fixture(),sidecar={format:'opaque-future-record',value:1},d=database([[id,stored],['future/'+id+'/x',sidecar],['other',new Uint8Array(4)]]),m=model(record,d.db),rows=await m.context.captureWorkspaceRows(d.db,'archives',key=>key===id||key.startsWith('future/'),()=>{});assert.equal(canonicalJson(rows),canonicalJson([{key:id,value:record},{key:'future/'+id+'/x',value:sidecar}]));assert.equal(d.values.get(id).format,packed);await assert.rejects(m.context.captureWorkspaceRows(d.db,'archives',key=>key===id,()=>{},64));
});
test('installed archive row comparison accepts an identical packed source and never rewrites it',async()=>{
 const {record,stored}=fixture(),d=database([[id,stored]]),m=model(record,d.db),sidecar='wallet-install/'+id+'/'+session;await m.context.walletInstallRows(d.db,'archives',()=>true,[{key:id,value:record},{key:sidecar,value:{sealed:true}}],()=>{});assert.equal(d.values.get(id).format,packed);assert.equal(d.writes.length,1);assert.equal(d.writes[0].key,sidecar);
});
test('installed archive row comparison detects changed bytes and aborts the entire atomic batch',async()=>{
 const {record,stored}=fixture();stored.archive.ciphertext[0]^=1;const d=database([[id,stored]]),m=model(record,d.db);await assert.rejects(m.context.walletInstallRows(d.db,'archives',()=>true,[{key:id,value:record},{key:'new',value:1}],()=>{}));assert.equal(d.writes.length,0);
});
test('protected installed scope still compares every normalized byte and requires transaction completion',async()=>{
 const {record,stored}=fixture(),d=database([[id,stored]],{manual:true}),m=model(record,d.db);let done=false;const promise=assertStoredScope(d.db,'archives',()=>true,new Map([[id,record]]),()=>{},m.normalize).then(()=>{done=true;});d.transactions[0].drain();await Promise.resolve();assert.equal(done,false);d.transactions[0].finish();await promise;assert.equal(done,true);assert.equal(d.writes.length,0);
});
test('protected scope normalization cannot authorize missing extra or changed records or alter default JSON rules',async()=>{
 const {record,stored}=fixture();
 for(const mode of ['missing','extra','changed','default']){const raw=structuredClone(stored);if(mode==='changed')raw.archive.ciphertext[0]^=1;const rows=mode==='missing'?[]:[[id,raw]];if(mode==='extra')rows.push(['unexpected',{x:1}]);const d=database(rows),m=model(record,d.db);await assert.rejects(assertStoredScope(d.db,'archives',()=>true,new Map([[id,record]]),()=>{},mode==='default'?undefined:m.normalize));assert.equal(d.writes.length,0);}
});

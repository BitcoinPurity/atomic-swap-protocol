import test from 'node:test';import assert from 'node:assert/strict';import {canonicalJson} from '../../web/dist/canonical.js';
test('stored source comparison agrees with canonical JSON without serializing large ciphertext on every check',async()=>{
 const {sameStoredJson}=await import('../../web/dist/wallet-stored-scope.js'),values=[null,true,false,0,-0,123,'text','ab'.repeat(1048576),[],[1,'2',null],{b:'2',a:{c:[1,2]}},{a:{c:[1,2]},b:'2'},{a:{c:[1,3]},b:'2'}];for(const a of values)for(const b of values)assert.equal(sameStoredJson(a,b),canonicalJson(a)===canonicalJson(b));
});
test('stored source comparison rejects missing fields malformed types sparse values symbols and cycles',async()=>{
 const {sameStoredJson,assertStoredScope}=await import('../../web/dist/wallet-stored-scope.js');assert.equal(typeof assertStoredScope,'function');for(const value of [undefined,NaN,Infinity,1n,()=>1,new Date(),new Map(),{x:undefined},[undefined],new Array(1),{[Symbol('x')]:1}])assert.equal(sameStoredJson(value,value),false);const cyclic={};cyclic.x=cyclic;assert.equal(sameStoredJson(cyclic,cyclic),false);assert.equal(sameStoredJson({x:1},{y:1}),false);assert.equal(sameStoredJson({a:1},Object.assign(Object.create(null),{a:1})),true);
});

import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {sameStoredJson} from '../../web/dist/wallet-stored-scope.js';
const sourceText=readFileSync('web/src/local-wallet.ts','utf8'),sourceFile=ts.createSourceFile('local-wallet.ts',sourceText,ts.ScriptTarget.ES2022,true);
const archiveClass=sourceFile.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='BrowserWalletRecoveryArchive');
const archiveRead=archiveClass.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(sourceFile)==='#read').getText(sourceFile);
const recordFunctions=['object','recoveryRecord'].map(name=>sourceFile.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(sourceFile)).join('\n');
const readHarness=ts.transpileModule(recordFunctions+'\nglobalThis.Subject=class{#db;#record;#archiveRows;id;constructor(db,record,rows){this.#db=db;this.#record=record;this.id=record.id;this.#archiveRows=rows;}#check(){check();}'+archiveRead+'read(){return this.#read();}}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function archiveReadModel(record,{rows,raw=record}={}){
 const transactions=[],requests=[],failure=Error('current archive rejected');let checks=0,canonicalCalls=0,failAt=0,current=raw;
 const db={transaction(...args){const tx={args,objectStore(name){assert.equal(name,'archives');return {get(key){requests.push(key);return {get result(){return current;}};}};}};transactions.push(tx);return tx;}};
 const context=vm.createContext({sameStoredJson,canonicalJson:value=>{canonicalCalls++;return canonicalJson(value);},invalid:()=>failure,check(){checks++;if(checks===failAt)throw failure;}});vm.runInContext(readHarness,context);
 return {subject:new context.Subject(db,record,rows),transactions,requests,failure,setRaw:value=>{current=value;},failOnCheck:value=>{failAt=value;},checks:()=>checks,canonicalCalls:()=>canonicalCalls,complete:()=>transactions.at(-1).oncomplete(),abort:()=>transactions.at(-1).onabort()};
}

test('archive current-source check compares complete large records without reserializing ciphertext',async()=>{
 const record={format:'purity-local-wallet-recovery-quarantine-v1',id:'11'.repeat(32),archive:'ab'.repeat(1048576)},raw={archive:record.archive,id:record.id,format:record.format},m=archiveReadModel(record,{raw});let done=false;const result=m.subject.read().then(value=>{done=true;return value;});await Promise.resolve();assert.equal(done,false);assert.deepEqual(m.requests,[record.id]);assert.deepEqual(m.transactions[0].args,['archives']);m.complete();assert.equal(await result,raw);assert.equal(m.checks(),2);assert.equal(m.canonicalCalls(),0);
});

test('archive current-source check still rejects changed malformed missing and additional fields',async()=>{
 const record={format:'purity-local-wallet-recovery-quarantine-v1',id:'11'.repeat(32),archive:'encrypted-original'};
 for(const raw of [null,[],{}, {id:record.id,format:record.format},{...record,archive:4},{...record,archive:'encrypted-changed'},{...record,id:'22'.repeat(32)},{...record,format:'other'},{...record,extra:true}]){const m=archiveReadModel(record,{raw}),result=m.subject.read();m.complete();await assert.rejects(result,error=>error===m.failure);}
 const m=archiveReadModel(record),result=m.subject.read();m.setRaw({...record,archive:'changed-before-transaction-completion'});m.complete();await assert.rejects(result,error=>error===m.failure);
});

test('archive current-source comparison preserves exact strings and invalid Unicode rejection',async()=>{
 const values=['',String.raw`{"a":1}`,String.raw`{"a": 1}`,'é','e\u0301','ab'.repeat(65536),'ab'.repeat(65535)+'ac','\ud800'];
 for(const expected of values)for(const actual of values){const record={format:'purity-local-wallet-recovery-quarantine-v1',id:'11'.repeat(32),archive:expected},raw={...record,archive:actual},m=archiveReadModel(record,{raw}),result=m.subject.read();m.complete();let equal=false;try{equal=canonicalJson(raw)===canonicalJson(record);}catch{}if(equal)assert.equal(await result,raw);else await assert.rejects(result);}
});

test('archive current-source comparison retains abort cancellation and authenticated in-memory boundaries',async()=>{
 const record={format:'purity-local-wallet-recovery-quarantine-v1',id:'11'.repeat(32),archive:'encrypted-original'},cancelled=archiveReadModel(record);cancelled.failOnCheck(2);const pending=cancelled.subject.read();cancelled.complete();await assert.rejects(pending,error=>error===cancelled.failure);assert.equal(cancelled.canonicalCalls(),0);
 const aborted=archiveReadModel(record),failed=aborted.subject.read();aborted.abort();await assert.rejects(failed,error=>error===aborted.failure);assert.equal(aborted.canonicalCalls(),0);
 const initial=archiveReadModel(record);initial.failOnCheck(1);await assert.rejects(initial.subject.read(),error=>error===initial.failure);assert.equal(initial.transactions.length,0);
 const memory=archiveReadModel(record,{rows:new Map()});assert.equal(await memory.subject.read(),record);assert.equal(memory.checks(),1);assert.equal(memory.transactions.length,0);assert.equal(memory.canonicalCalls(),0);
});

test('installed protection checks source frames and migration fences in one current workspace transaction',()=>{
 const lineage=sourceFile.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='BrowserWalletRecoveryLineage');
 const method=lineage.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(sourceFile)==='#installedProtection');
 let expression;
 function find(node){if(ts.isVariableDeclaration(node)&&node.name.getText(sourceFile)==='refresh')expression=node.initializer;else ts.forEachChild(node,find);}
 find(method);
 const refreshBody=ts.transpileModule('return ('+expression.getText(sourceFile)+');',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const sourceValues=new Map([['lineage/current',{frame:1}],['bundle-frame/a',{ciphertext:'original'}]]);
 const markerValues=new Map([['order-migration/a',{state:'completed'}]]);
 const db={},reads=[];
 const refresh=vm.compileFunction(refreshBody,['check','assertStoredScope','sourceValues','markerScope','markerValues','vaults','source','document','sessions','sessionScope','sessionValues','recovery','recoveryScope','expected','recoveryStoredValue','sdk','sdkScope','held','origin','sdkValues']).call({db},
  ()=>{},(database,store,include,values)=>reads.push({database,store,include,values}),sourceValues,key=>key.startsWith('order-migration/'),markerValues,{}, {wallet:'w'}, {root:{}},{},()=>true,new Map(),{},()=>true,new Map(),()=>{},{},()=>true,true,{info:{namespace:'own'}},new Map([['own',{sealed:true}],['peer',{sealed:true}]]));
 return refresh().then(()=>{
  const workspace=reads.filter(row=>row.database===db);
  assert.equal(workspace.length,1);
  const [row]=workspace;
  assert.deepEqual([...row.values],[...sourceValues,...markerValues]);
  for(const key of ['lineage/current','bundle-frame/a','order-migration/a','order-migration/new'])assert.equal(row.include(key),true);
  for(const key of ['lineage/other','bundle-frame/b','session-migration/unrelated'])assert.equal(row.include(key),false);
  assert.deepEqual([...reads.find(read=>read.store==='journals').values.keys()],['peer']);
 });
});

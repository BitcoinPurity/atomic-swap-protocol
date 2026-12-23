import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

async function exercise(mode,{keyboard=false,outcome='completed',stale=false,missingPrior=false,wrongSource=false}={}){
 const text=readFileSync('web/src/wallet-backup-ui.ts','utf8'),file=ts.createSourceFile('wallet-backup-ui.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);let run,handler;
 function visit(node){
  if(ts.isFunctionDeclaration(node)&&node.name?.text==='run')run=node;
  if(ts.isForOfStatement(node)&&node.expression.getText(file)==="['review','install','retry','reconcile','cold'] as const")handler=node;
  ts.forEachChild(node,visit);
 }
 visit(file);assert.ok(run&&handler);
 const javascript=ts.transpileModule(run.getText(file)+'\n'+handler.getText(file),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function('mode','options',`return (async()=>{
  const focuses=[],calls=[],outputs=new Map(),buttons=new Map();
  class HTMLElement{isConnected=true;focus(){focuses.push(this.id);document.activeElement=this;}}
  class HTMLButtonElement extends HTMLElement{disabled=false;constructor(id){super();this.id='backup-restore-'+id;}}
  const body=new HTMLElement();body.id='body';const document={activeElement:body};
  const button=name=>{if(!buttons.has(name))buttons.set(name,new HTMLButtonElement(name));return buttons.get(name);};
  const output=name=>{if(!outputs.has(name))outputs.set(name,{textContent:''});return outputs.get(name);};
  const status=output('announcement');
  const prior={source_id:'source',archive_id:'archive',wallet_id:'wallet',session_manifest:{count:'1'},recovery_manifest:{count:'2'},sdk_manifest:{count:'3'},status:'unprepared',root_published:false,session_missing:0,recovery_missing:0,sdk_missing:0};
  let source,version=0,controller,busy=false,walletReview=options.missingPrior?undefined:prior;
  const clearWallet=()=>{walletReview=undefined;},showWallet=value=>{walletReview=value;};
  const canonicalJson=JSON.stringify,approveRecoveryAction=()=>{throw Error('focus model must not grant approval');};
  class Lineage{constructor(){this.id='source';}}
  source=options.wrongSource?{}:new Lineage();
  for(const [action,name]of Object.entries({review:'reviewWalletInstallation',cold:'openWalletInstallation',install:'installWallet',retry:'retryWalletInstallation',reconcile:'reconcileWalletInstallation'}))source[name]=async opts=>{
   calls.push({action,signal:opts.signal,approve:typeof opts.approve});
   if(options.stale)version++;
   if(options.outcome==='error')throw Error('controlled install failure');
   if(options.outcome==='declined')return null;
   return {...prior,status:options.outcome,root_published:options.outcome==='completed'};
  };
  function refresh(){
   for(const name of ['wallet-review','wallet-cold','wallet-prepare','wallet-install','wallet-retry','wallet-reconcile','wallet-view'])button(name).disabled=busy;
   button('wallet-prepare').disabled=true;
   button('wallet-install').disabled=busy||walletReview?.status!=='unprepared';
   button('wallet-retry').disabled=busy||walletReview?.status!=='prepared';
   button('wallet-reconcile').disabled=busy||walletReview?.status!=='prepared';
   button('wallet-view').disabled=busy||walletReview?.root_published!==true;
  }
  refresh();if(options.keyboard)document.activeElement=button('wallet-'+mode);
  ${javascript}
  button('wallet-'+mode).onclick({currentTarget:button('wallet-'+mode)});
  for(let i=0;i<10;i++)await Promise.resolve();
  return {focuses,calls:calls.map(c=>({action:c.action,signal:c.signal instanceof AbortSignal,approve:c.approve})),status:status.textContent,busy,version,viewDisabled:button('wallet-view').disabled};
 })();`)(mode,{keyboard,outcome,stale,missingPrior,wrongSource});
}

for(const mode of ['install','retry','reconcile'])test(`backup ${mode} mouse activation focuses the installed read-only view without native button focus`,async()=>{
 const r=await exercise(mode);assert.deepEqual(r.focuses,['backup-restore-wallet-view']);assert.deepEqual(r.calls,[{action:mode,signal:true,approve:'function'}]);assert.equal(r.busy,false);assert.equal(r.viewDisabled,false);assert.match(r.status,/Wallet records installed in isolation/);
});
test('backup install keyboard activation preserves the existing read-only successor',async()=>{
 const r=await exercise('install',{keyboard:true});assert.deepEqual(r.focuses,['backup-restore-wallet-view']);assert.equal(r.calls.length,1);
});
for(const mode of ['review','cold'])test(`backup ${mode} mouse activation returns to its still-enabled trigger`,async()=>{
 const r=await exercise(mode);assert.deepEqual(r.focuses,['backup-restore-wallet-'+mode]);assert.deepEqual(r.calls,[{action:mode,signal:true,approve:'undefined'}]);
});
for(const outcome of ['prepared','declined','error'])test(`backup install ${outcome} selects the explicit review successor without repeating installation`,async()=>{
 const r=await exercise('install',{outcome});assert.deepEqual(r.focuses,['backup-restore-wallet-review']);assert.equal(r.calls.length,1);assert.equal(r.viewDisabled,true);assert.equal(r.busy,false);
 if(outcome==='declined')assert.match(r.status,/Declined/);if(outcome==='error')assert.match(r.status,/Step incomplete/);
});
test('backup changed source version suppresses late focus restoration',async()=>{
 const r=await exercise('install',{stale:true});assert.deepEqual(r.focuses,[]);assert.equal(r.calls.length,1);assert.equal(r.version,1);
});
for(const option of ['missingPrior','wrongSource'])test(`backup install ${option} does not start or focus an operation`,async()=>{
 const r=await exercise('install',{[option]:true});assert.deepEqual(r.focuses,[]);assert.deepEqual(r.calls,[]);assert.equal(r.busy,false);
});

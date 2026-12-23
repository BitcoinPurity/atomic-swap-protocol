import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const stages=['proof','review','commit','reconcile'];

async function exercise(stage,mode='declined'){
 const text=readFileSync('web/src/trading.ts','utf8'),source=ts.createSourceFile('trading.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),functions=new Map();
 const visit=node=>{if(ts.isFunctionDeclaration(node)&&['runControlRecovery','restoreApprovalFocus'].includes(node.name?.text))functions.set(node.name.text,node);ts.forEachChild(node,visit);};visit(source);assert.equal(functions.size,2);
 const compile=name=>ts.transpileModule(functions.get(name).getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function('stage','mode',`return (async()=>{
  let wallet={},walletGeneration=1,sessionGeneration=1,busy=false,swapController,controlRecoveryAvailable=true,focuses=0,closed=0,historyViews=0;
  let swapJournal={close(){closed++;}},selectedBinding={},swapInfo={},watchRunning=false;
  const sessionSelect={value:'original-session'},recoveryControlSelect={value:'original-nonce'},recoveryControlRecords=[{nonce:'original-nonce',status:'commit-intent',sdk_found:true}],recoveryControlStatus={textContent:''};
  const operation=stage==='history'?'history':stage==='reconcile'?'reconcile':'restore',buttonId='wallet-control-recovery-'+(operation==='restore'?'start':operation),body={},other={},entry={disabled:false,isConnected:true,focus(options){if(options.preventScroll!==true)throw Error('unexpected focus options');focuses++;document.activeElement=entry;}},document={body,activeElement:entry},walletButton=id=>{if(id!==buttonId)throw Error('wrong recovery entry');return entry;};
  const walletButtons=()=>{entry.disabled=busy||mode==='disabled';if(busy)document.activeElement=mode==='other'?other:body;},walletChainConfigs=()=>({}),showControlRecoveryHistory=()=>historyViews++,clearControlRecoveryHistory=()=>{};
  const approvals=[],decide=async name=>{approvals.push(name);return mode==='accepted'||name!==stage;},approveControlProof=()=>decide('proof'),approveControlRecovery=()=>decide('review'),approveControlCommit=()=>decide('commit'),approveControlReconcile=()=>decide('reconcile');
  const result={control_checkpoint_committed:true,control_restored_for_this_handle:true,completion_recorded:true};
  for(const k of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated','new_trades_allowed'])result[k]=false;
  const calls=[];
  const act=async(name,options)=>{
   calls.push(name);const callbacks=name==='restore'?[options.approve_signature,options.approve_recovery,options.approve_commit]:[options.approve];let allowed=true;
   for(const approve of callbacks)if(!await approve({},options.signal)){allowed=false;break;}
   if(mode==='selection')sessionGeneration++;if(mode==='wallet')wallet={};if(mode==='generation')walletGeneration++;if(mode==='aborted')options.signal.abortForTest();if(mode==='error')throw Error('controlled recovery failure');return allowed?result:null;
  };
  wallet.authorizeSwapRecovery=async(id,configs,options)=>{options.signal.abortForTest=()=>swapController.abort();return act('restore',options);};
  wallet.reconcileSwapRecovery=async(id,nonce,options)=>{options.signal.abortForTest=()=>swapController.abort();return act('reconcile',options);};
  wallet.getSwapRecoveryHistory=async()=>{calls.push('history');return {};};
  ${compile('restoreApprovalFocus')}
  ${compile('runControlRecovery')}
  await runControlRecovery(operation);
  return {focuses,busy,closed,calls,approvals,historyViews,focusStillOther:document.activeElement===other,controlRecoveryAvailable};
 })();`)(stage,mode);
}

for(const stage of stages)test(`refused control recovery ${stage} restores its original re-enabled entry`,async()=>{
 const r=await exercise(stage);assert.equal(r.focuses,1);assert.equal(r.busy,false);assert.equal(r.closed,0);assert.equal(r.controlRecoveryAvailable,true);assert.deepEqual(r.calls,[stage==='reconcile'?'reconcile':'restore']);assert.equal(r.approvals.at(-1),stage);
});
for(const mode of ['other','selection','wallet','generation','disabled','aborted','error','accepted'])test(`control recovery ${mode} preserves focus and independent recovery boundaries`,async()=>{
 for(const stage of stages){const r=await exercise(stage,mode);assert.equal(r.focuses,0,stage);assert.equal(r.calls.filter(x=>x!=='history').length,1,stage);if(mode==='other')assert.equal(r.focusStillOther,true,stage);if(mode==='accepted')assert.equal(r.historyViews,stage==='reconcile'?1:0,stage);}
});
test('read-only control recovery history does not restore an approval entry or authorize recovery',async()=>{
 const r=await exercise('history');assert.equal(r.focuses,0);assert.deepEqual(r.calls,['history']);assert.deepEqual(r.approvals,[]);assert.equal(r.historyViews,1);assert.equal(r.controlRecoveryAvailable,true);assert.equal(r.closed,0);
});

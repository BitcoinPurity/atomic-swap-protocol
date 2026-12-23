import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const entries=['maker-create','maker-publish','reply-bind','reject-create','reject-send','control-update','control-cancel','control-publish','swap-journal-create'];

async function exercise(button,mode='declined'){
 const text=readFileSync('web/src/trading.ts','utf8'),source=ts.createSourceFile('trading.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);let handler,restore;
 const visit=node=>{const code=node.getText(source);if(ts.isFunctionDeclaration(node)&&node.name?.text==='restoreApprovalFocus')restore=node;
  if(ts.isExpressionStatement(node)&&code.startsWith(`walletButton('${button}').onclick=`))handler=node;
  if(['control-update','control-cancel'].includes(button)&&ts.isForOfStatement(node)&&code.includes("['control-update','ORDER_UPDATE']")&&code.includes('walletButton(button).onclick='))handler=node;
  ts.forEachChild(node,visit);};visit(source);assert(handler&&restore);
 const compile=node=>ts.transpileModule(node.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const run=new Function('button','mode',`return (async()=>{
  let wallet={},walletGeneration=1,sessionGeneration=1,busy=false,focuses=0,replyController,rejectController,controlController,swapController,swapJournal,replyAlreadyBound=false,replyData={conflicted:false,binding_decision:null,replies:[{message_type:'ACCEPT',event_id:'original-accept'}]},rejectRecords=[],controlLoaded=true,controlClosed=false,controlPending=false,swapInfo=null;
  const body={},other={},nodes=new Map(),entry={disabled:false,isConnected:true,focus(options){if(options.preventScroll!==true)throw Error('unexpected focus options');focuses++;document.activeElement=entry;}},buttons=new Map([[button,entry]]),walletButton=id=>{if(!buttons.has(id))buttons.set(id,{disabled:false});return buttons.get(id);};
  const document={body,activeElement:entry,getElementById(id){if(!nodes.has(id))nodes.set(id,{textContent:''});return nodes.get(id);}},sessionSelect={value:'original-session'},rejectSelect={value:'original-take'},controlSelect={value:'original-control'},selectedBinding={},replyStatus={textContent:''},rejectStatus={textContent:''},controlStatus={textContent:''},swapStatus={textContent:''};
  const walletButtons=()=>{entry.disabled=busy||mode==='disabled';if(busy)document.activeElement=mode==='other'?other:body;},field=id=>({value:id.startsWith('balance-')||id==='maker-limits'?'{}':id==='maker-expiry'||id.endsWith('expiry')?'300':id==='maker-side'?'SELL':'1'}),priceFraction=()=>({N:'1',D:'1'}),decimalUnits=()=> '100000000',storageKey='public',localStorage={getItem:()=>'{"relays":[]}'},parseTradingSettings=value=>value,showReplies=()=>{},showSwapInfo=()=>{},refreshControls=async()=>true;
  const decide=async()=>mode==='accepted',approveMakerAction=decide,approveReplyBinding=decide,approveRejectAction=decide,approveOrderControl=decide,approveSwapJournal=decide,calls=[];
  const results={createMakerOrder:{order_json:'{"event_id":"original-order"}'},publishMakerOrder:{accepted:2,outcomes:[{},{}]},bindTakeReply:{agreement_id:'original-agreement'},createReject:{reject_json:'{"event_id":"original-reject"}'},publishReject:{accepted:2,outcomes:[{},{}]},createOrderControl:{prepared_json:'{"nonce":"original-control"}'},publishOrderControl:{accepted:2,outcomes:[{},{}]},createSwapJournal:{id:'original-journal'}};
  for(const [name,value] of Object.entries(results))wallet[name]=async(...args)=>{
   calls.push(name);const options=args.at(-1),allowed=await options.approve({},options.signal??new AbortController().signal);
   if(mode==='selection')sessionGeneration++;if(mode==='wallet')wallet={};if(mode==='generation')walletGeneration++;
   if(mode==='abort'){const controller=replyController??rejectController??controlController??swapController;if(!controller)throw Error('expected existing action controller');controller.abort();}
   if(mode==='error')throw Error('controlled market action failure');return allowed?value:null;
  };
  wallet.getTakeReplies=async()=>replyData;wallet.getMakerRejects=async()=>[];wallet.getSwapJournalInfo=async()=>({trade_id:'original-trade'});
  ${compile(restore)}
  ${compile(handler)}
  await entry.onclick();
  return {focuses,busy,calls,focusStillOther:document.activeElement===other,swapCreated:swapJournal!==undefined};
 })();`);
 return run(button,mode);
}

for(const button of entries)test(`refused ${button} restores the original re-enabled approval entry`,async()=>{
 const r=await exercise(button);assert.equal(r.focuses,1);assert.equal(r.busy,false);assert.equal(r.calls.length,1);assert.equal(r.swapCreated,false);
});
for(const mode of ['other','selection','wallet','generation','disabled','error','accepted'])test(`market approvals ${mode} preserve focus and independent action boundaries`,async()=>{
 for(const button of entries){const r=await exercise(button,mode);assert.equal(r.focuses,0,button);assert.equal(r.calls.length,1,button);if(mode==='other')assert.equal(r.focusStillOther,true,button);if(mode==='accepted'&&button==='swap-journal-create')assert.equal(r.swapCreated,true);}
});
test('existing binding rejection control and journal abort signals suppress focus restoration',async()=>{
 for(const button of entries.filter(id=>!id.startsWith('maker-'))){const r=await exercise(button,'abort');assert.equal(r.focuses,0,button);assert.equal(r.calls.length,1,button);}
});

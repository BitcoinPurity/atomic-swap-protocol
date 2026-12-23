import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

async function exercise(mode){
 const text=readFileSync('web/src/trading.ts','utf8'),source=ts.createSourceFile('trading.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);let block;
 const visit=node=>{if(ts.isIfStatement(node)&&node.expression.getText(source)==='fundingRequested')block=node;ts.forEachChild(node,visit);};visit(source);assert(block);
 const javascript=ts.transpileModule(block.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const run=new Function('mode',`return (async()=>{
  const body={},other={},entry={disabled:false,focus(){focuses++;document.activeElement=entry;}},history={disabled:false,focus(){focuses++;document.activeElement=history;}},txid={textContent:''},document={body,activeElement:['other','success-other'].includes(mode)?other:body,getElementById:()=>txid};let focuses=0,buttons=0,prepared=0,fundingRequested={},fundingBlocked=false,fundingFrozen=false,fundingVersion=1,fundingApproval,busy=false,wallet={},walletGeneration=1,sessionGeneration=1;const current=wallet,generation=1,selection=1,fundingMessage={textContent:''};
  const walletButton=id=>{if(id==='funding-prepare')return entry;if(id==='funding-read')return history;throw Error('unexpected button');},walletButtons=()=>{buttons++;entry.disabled=busy||fundingBlocked||mode==='disabled';history.disabled=busy||mode==='success-disabled';},approveWalletFunding=async()=>false;
  const actions={prepareFunding:async()=>{prepared++;if(['version','success-version'].includes(mode))fundingVersion++;if(['abort','success-abort'].includes(mode))fundingApproval.abort();if(['selection','success-selection'].includes(mode))sessionGeneration++;if(mode==='wallet')wallet={};if(mode==='generation')walletGeneration++;if(mode==='error')throw Error('controlled preparation failure');return mode.startsWith('success')?{txid:'public-template'}:null;}};
  await (async()=>{${javascript}})();
  return {focuses,buttons,prepared,busy,fundingBlocked,fundingFrozen,focusStillOther:document.activeElement===other,historyFocused:document.activeElement===history,message:fundingMessage.textContent,txid:txid.textContent};
 })();`);
 return run(mode);
}

test('refused funding restores the re-enabled original entry when focus has fallen to the document body',async()=>{
 const r=await exercise('refused');assert.equal(r.focuses,1);assert.equal(r.prepared,1);assert.equal(r.busy,false);assert.equal(r.fundingBlocked,false);assert.equal(r.fundingFrozen,false);assert.match(r.message,/Declined/);
});
for(const mode of ['other','version','abort','selection','wallet','generation','disabled'])test(`refused funding ${mode} does not steal focus or revive a stale action`,async()=>{
 const r=await exercise(mode);assert.equal(r.focuses,0);assert.equal(r.prepared,1);if(mode==='other')assert.equal(r.focusStillOther,true);
});
test('successful funding keeps its frozen candidate and focuses the read-only history button',async()=>{
 const r=await exercise('success');assert.equal(r.focuses,1);assert.equal(r.historyFocused,true);assert.equal(r.fundingBlocked,true);assert.equal(r.fundingFrozen,true);assert.equal(r.txid,'public-template');
});
for(const mode of ['success-other','success-disabled','success-version','success-abort','success-selection'])test(`successful funding ${mode} leaves focus alone`,async()=>{
 const r=await exercise(mode);assert.equal(r.focuses,0);if(mode==='success-other')assert.equal(r.focusStillOther,true);
});
test('failed funding does not return focus to an automatically repeatable signing entry',async()=>{
 const r=await exercise('error');assert.equal(r.focuses,0);assert.equal(r.fundingBlocked,true);assert.equal(r.fundingFrozen,false);assert.match(r.message,/Do not automatically re-sign/);
});

async function exerciseFee(operation,mode='declined',refuseAt=operation==='stage'?'candidate':'broadcast'){
 const text=readFileSync('web/src/trading.ts','utf8'),source=ts.createSourceFile('trading.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);let block,restore;
 const visit=node=>{if(ts.isIfStatement(node)&&node.expression.getText(source)==='feeRequest')block=node;if(ts.isFunctionDeclaration(node)&&node.name?.text==='restoreApprovalFocus')restore=node;ts.forEachChild(node,visit);};visit(source);assert(block&&restore);
 const javascript=ts.transpileModule(restore.getText(source)+'\n'+block.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const run=new Function('operation','mode','refuseAt',`return (async()=>{
  let focuses=0,busy=false,feeVersion=1,feeApproval,feeCandidate=operation==='broadcast'?{context:'original-fee',txid:'public-template'}:undefined,feeAccepted=false,feeBlocked=false,wallet={},walletGeneration=1,sessionGeneration=1;
  const current=wallet,generation=1,selection=1,id='original-session',stop=new AbortController(),body={},other={},visits=[],nodes=new Map(),entry={disabled:false,isConnected:true,focus(options){if(options.preventScroll!==true)throw Error('unexpected focus options');focuses++;document.activeElement=entry;}};
  const document={body,activeElement:mode==='other'?other:body,getElementById(id){if(!nodes.has(id))nodes.set(id,{textContent:''});return nodes.get(id);}},feeMessage={textContent:''};
  let feeRequest={operation,previous:entry,plan:{fee_policy:{},fee_cap:'10000',min_fee_increment_sat:'1000',max_quote_age_seconds:'30'}};
  const walletButton=button=>{if(button!=='funding-fee-'+operation)throw Error('unexpected focus target');return entry;},walletButtons=()=>{entry.disabled=busy||feeBlocked||mode==='disabled';},showFundingFeeHistory=()=>{};
  current.getFundingFeeDisclosures=async()=>[];
  const decide=async name=>{visits.push(name);return mode==='accepted'||name!==refuseAt;},approveFeeCandidate=()=>decide('candidate'),approveFeeSigning=()=>decide('signing'),approveFeeBroadcast=()=>decide('broadcast'),approveFeeDisclosure=()=>decide('disclosure');
  const finish=result=>{if(mode==='version')feeVersion++;if(mode==='abort')feeApproval.abort();if(mode==='stop')stop.abort();if(mode==='selection')sessionGeneration++;if(mode==='wallet')wallet={};if(mode==='generation')walletGeneration++;if(mode==='error')throw Error('controlled fee action failure');return result;};
  const actions={stageFundingFee:async request=>finish(await request.approveFee({})&&await request.approveSigning({},new AbortController().signal)?{context:'new-fee',txid:'public-template'}:null),dispatchFundingFee:async request=>finish(await request.approve({},new AbortController().signal)&&await request.approveDisclosure({},new AbortController().signal)?{state:'accepted'}:null)};
  await (async()=>{${javascript}})();
  return {focuses,busy,feeBlocked,feeAccepted,candidate:feeCandidate?.context??null,visits,focusStillOther:document.activeElement===other,message:feeMessage.textContent};
 })();`);
 return run(operation,mode,refuseAt);
}

for(const [operation,approval] of [['stage','candidate'],['stage','signing'],['broadcast','broadcast'],['broadcast','disclosure']])test(`refused fee ${approval} restores only the original re-enabled action`,async()=>{
 const r=await exerciseFee(operation,'declined',approval);assert.equal(r.focuses,1);assert.equal(r.busy,false);assert.equal(r.feeBlocked,false);assert.equal(r.feeAccepted,false);assert.equal(r.candidate,operation==='broadcast'?'original-fee':null);assert.match(r.message,/Declined/);
 assert.deepEqual(r.visits,operation==='stage'?(approval==='candidate'?['candidate']:['candidate','signing']):(approval==='broadcast'?['broadcast']:['broadcast','disclosure']));
});

for(const mode of ['other','version','abort','selection','wallet','generation','disabled','stop','error','accepted'])test(`fee ${mode} preserves focus and action validity`,async()=>{
 for(const operation of ['stage','broadcast']){
  const r=await exerciseFee(operation,mode);assert.equal(r.focuses,0);
  if(mode==='other')assert.equal(r.focusStillOther,true);
  if(mode==='error'){assert.equal(r.feeBlocked,operation==='stage');assert.match(r.message,/Do not automatically re-sign or retry/);}
  if(mode==='accepted'){assert.equal(r.candidate,operation==='stage'?'new-fee':'original-fee');assert.equal(r.feeAccepted,operation==='broadcast');}
 }
});

async function exerciseNotice(operation,mode='declined'){
 const text=readFileSync('web/src/trading.ts','utf8'),source=ts.createSourceFile('trading.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);let block,restore;
 const visit=node=>{if(ts.isIfStatement(node)&&node.expression.getText(source)==='noticeRequest')block=node;if(ts.isFunctionDeclaration(node)&&node.name?.text==='restoreApprovalFocus')restore=node;ts.forEachChild(node,visit);};visit(source);assert(block&&restore);
 const javascript=ts.transpileModule(restore.getText(source)+'\n'+block.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const run=new Function('operation','mode',`return (async()=>{
  let focuses=0,busy=false,noticeVersion=1,noticeApproval,noticeExists=operation==='send',noticeQueued=operation==='send',wallet={},walletGeneration=1,sessionGeneration=1,approvals=0,histories=0;
  const current=wallet,generation=1,selection=1,stop=new AbortController(),body={},other={},nodes=new Map(),entry={disabled:false,isConnected:true,focus(options){if(options.preventScroll!==true)throw Error('unexpected focus options');focuses++;document.activeElement=entry;}};
  const document={body,activeElement:mode==='other'?other:body,getElementById(id){if(!nodes.has(id))nodes.set(id,{textContent:''});return nodes.get(id);}},noticeMessage={textContent:''};
  let noticeRequest={operation,previous:entry,expiry:'300',version:1};
  const walletButton=button=>{if(button!=='funding-notice-'+operation)throw Error('unexpected focus target');return entry;},walletButtons=()=>{entry.disabled=busy||mode==='disabled';},showFundingNoticeHistory=()=>{histories++;};
  const storageKey='public',localStorage={getItem:()=>'{"relays":[]}'},parseTradingSettings=value=>value,approveWalletFundingNotice=async()=>{approvals++;return mode==='accepted';};
  const finish=result=>{if(mode==='version')noticeVersion++;if(mode==='abort')noticeApproval.abort();if(mode==='stop')stop.abort();if(mode==='selection')sessionGeneration++;if(mode==='wallet')wallet={};if(mode==='generation')walletGeneration++;if(mode==='error')throw Error('controlled notice action failure');return result;};
  const actions={queueFundingNotice:async request=>finish(await request.approve({},new AbortController().signal)?{event_id:'original-notice'}:null),sendFundingNotice:async(urls,request)=>finish(await request.approve({},new AbortController().signal)?{accepted:2,outcomes:[{},{}]}:null),getFundingNoticeHistory:async()=>({})};
  await (async()=>{${javascript}})();
  return {focuses,busy,noticeExists,noticeQueued,approvals,histories,focusStillOther:document.activeElement===other,message:noticeMessage.textContent};
 })();`);
 return run(operation,mode);
}

for(const operation of ['sign','send'])test(`refused funding notice ${operation} restores its original re-enabled entry`,async()=>{
 const r=await exerciseNotice(operation);assert.equal(r.focuses,1);assert.equal(r.busy,false);assert.equal(r.approvals,1);assert.equal(r.noticeExists,operation==='send');assert.equal(r.noticeQueued,operation==='send');assert.match(r.message,/Declined/);
});

for(const mode of ['other','version','abort','selection','wallet','generation','disabled','stop','error','accepted'])test(`funding notice ${mode} preserves focus and original signing state`,async()=>{
 for(const operation of ['sign','send']){
  const r=await exerciseNotice(operation,mode);assert.equal(r.focuses,0);assert.equal(r.approvals,1);
  if(mode==='other')assert.equal(r.focusStillOther,true);
  if(mode==='error'){assert.equal(r.noticeExists,true);assert.match(r.message,/Do not automatically re-sign or resend/);}
  if(mode==='accepted'){assert.equal(r.noticeExists,true);assert.equal(r.noticeQueued,true);}
 }
});

async function exerciseControl(kind,mode='declined'){
 const text=readFileSync('web/src/trading.ts','utf8'),source=ts.createSourceFile('trading.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const ready=kind.startsWith('ready-'),sign=kind==='ready-sign',name=ready?(sign?'readyRequested':'readyTransportRequest'):'terminalRequest';let block,restore,handler;
 const visit=node=>{const code=node.getText(source);if(ts.isIfStatement(node)&&node.expression.getText(source)===name)block=node;if(ts.isFunctionDeclaration(node)&&node.name?.text==='restoreApprovalFocus')restore=node;
  if(sign&&ts.isExpressionStatement(node)&&code.startsWith("walletButton('wallet-ready-sign').onclick="))handler=node;
  if(!sign&&ts.isForOfStatement(node)&&code.includes('walletButton(id).onclick=')&&code.includes(ready?'readyTransportRequest=':'terminalRequest={operation,'))handler=node;
  ts.forEachChild(node,visit);};visit(source);assert(block&&restore&&handler);
 const transpile=node=>ts.transpileModule(node.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const run=new Function('kind','mode',`return (async()=>{
  let focuses=0,busy=false,wallet={},walletGeneration=1,sessionGeneration=1,readyRequested=false,readyTransportRequest,readyExists=kind!=='ready-sign',terminalRequest,terminalVersion=1,terminalApproval,terminalBlocked=false,approvals=0,activated=false;
  const current=wallet,generation=1,selection=1,id='original-session',stop=new AbortController(),body={},other={},nodes=new Map(),entry={disabled:false,isConnected:true,focus(options){if(options.preventScroll!==true)throw Error('unexpected focus options');focuses++;document.activeElement=entry;}};
  const target=kind==='ready-sign'?'wallet-ready-sign':kind==='ready-send'?'wallet-ready-send':'terminal-'+kind,buttons=new Map([[target,entry]]),walletButton=id=>{if(!buttons.has(id))buttons.set(id,{disabled:false});return buttons.get(id);};
  const document={body,activeElement:entry,getElementById(id){if(!nodes.has(id))nodes.set(id,{textContent:''});return nodes.get(id);}},readyMessage={textContent:''},readyTransportStatus={textContent:''},terminalMessage={textContent:''};
  const walletButtons=()=>{entry.disabled=activated&&(busy||terminalBlocked||mode==='disabled');},field=id=>({value:id==='terminal-reason'?'cancelled':'300'}),terminalDraft=()=>({expires_seconds:'300',reason_code:'cancelled'}),storageKey='public',localStorage={getItem:()=>'{"relays":[]}'},parseTradingSettings=value=>value,showTerminalRecords=()=>{},showTerminalHistory=()=>{},showReadyHistory=()=>{};
  current.getAbortRecord=async()=>null;current.getAbortAckRecord=async()=>null;
  const decide=async()=>{approvals++;return mode==='accepted';},approveWalletReady=decide,approveReadySend=decide,approveTerminal=decide;
  const finish=result=>{if(mode==='version')terminalVersion++;if(mode==='abort')terminalApproval.abort();if(mode==='stop')stop.abort();if(mode==='selection')sessionGeneration++;if(mode==='wallet')wallet={};if(mode==='generation')walletGeneration++;if(mode==='error')throw Error('controlled control-message action failure');return result;};
  const result=async request=>finish(await request.approve({},stop.signal)?{event_id:'original-control',accepted:2,outcomes:[{},{}]}:null);
  const actions={queueReady:result,sendReady:async(urls,request)=>result(request),queueAbort:result,queueAbortAck:result,sendAbort:async(urls,request)=>result(request),sendAbortAck:async(urls,request)=>result(request),getAbortHistory:async()=>({}),getReadyHistory:async()=>({})};
  ${transpile(handler)}
  entry.onclick();activated=true;document.activeElement=mode==='other'?other:body;
  await (async()=>{${transpile(restore)}\n${transpile(block)}})();
  return {focuses,busy,approvals,readyExists,terminalBlocked,focusStillOther:document.activeElement===other,message:kind==='ready-sign'?readyMessage.textContent:kind==='ready-send'?readyTransportStatus.textContent:terminalMessage.textContent};
 })();`);
 return run(kind,mode);
}

const controlKinds=['ready-sign','ready-send','sign-abort','sign-ack','send-abort','send-ack'];
for(const kind of controlKinds)test(`refused ${kind} restores the original re-enabled control entry`,async()=>{
 const r=await exerciseControl(kind);assert.equal(r.focuses,1);assert.equal(r.busy,false);assert.equal(r.approvals,1);assert.equal(r.terminalBlocked,false);assert.match(r.message,/Declined/);
});
for(const mode of ['other','selection','wallet','generation','disabled','stop','error','accepted'])test(`control messages ${mode} preserve focus and signing boundaries`,async()=>{
 for(const kind of controlKinds){const r=await exerciseControl(kind,mode);assert.equal(r.focuses,0);assert.equal(r.approvals,1);if(mode==='other')assert.equal(r.focusStillOther,true);if(mode==='error'){assert.match(r.message,/Do not automatically re-sign|Do not automatically retry/);if(kind==='ready-sign')assert.equal(r.readyExists,true);if(kind.startsWith('sign-'))assert.equal(r.terminalBlocked,true);}if(mode==='accepted'&&kind.startsWith('ready-'))assert.equal(r.readyExists,true);}
});
for(const mode of ['version','abort'])test(`exit ${mode} revocation prevents focus restoration for all four actions`,async()=>{
 for(const kind of controlKinds.filter(kind=>!kind.startsWith('ready-'))){const r=await exerciseControl(kind,mode);assert.equal(r.focuses,0);assert.equal(r.approvals,1);}
});

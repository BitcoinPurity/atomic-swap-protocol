import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const text=readFileSync('web/src/wallet-recovery-ui.ts','utf8');
const file=ts.createSourceFile('wallet-recovery-ui.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const fn=file.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='approveRecoveryAction');
assert.ok(fn);
const warningText=readFileSync('web/src/wallet-funding-transport-dialog.ts','utf8');
const warningFile=ts.createSourceFile('wallet-funding-transport-dialog.ts',warningText,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const counter=warningFile.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(warningFile)==='consentDescriptionSequence'));
const warning=warningFile.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='createConsentWarning');
assert.ok(counter&&warning);
const source=[counter.getText(warningFile),warning.getText(warningFile).replace(/^export /,''),fn.getText(file).replace(/^export /,'')].join('\n');
const javascript=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;

function fixture({operation='INSTALL_RECOVERED_WALLET',aborted=false,expired=false,changes={}}={}){
 const timers=[],cleared=[],focuses=[];let now=2000000000000,settled=false,value;
 const document={activeElement:null};
 class Element{
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.isConnected=false;this.disabled=false;this.attributes={};}
  connect(value){this.isConnected=value;for(const child of this.children)child.connect(value);}
  append(...nodes){for(const node of nodes){node.parent=this;node.connect(this.isConnected);this.children.push(node);}}
  setAttribute(name,value){this.attributes[name]=value;}
  contains(node){return this===node||this.children.some(child=>child.contains(node));}
  querySelectorAll(selector){const tags=selector.split(',').map(x=>x.trim().toUpperCase()),out=[];for(const child of this.children){if(tags.includes(child.tagName))out.push(child);out.push(...child.querySelectorAll(selector));}return out;}
  focus(){if(this.isConnected){document.activeElement=this;focuses.push(this);}}
  showModal(){this.open=true;}
  close(){this.open=false;this.onclose?.();}
  remove(){this.connect(false);this.parent.children=this.parent.children.filter(x=>x!==this);}
 }
 document.body=new Element('body');document.body.connect(true);document.createElement=tag=>new Element(tag);
 const previous=new Element('button'),outside=new Element('a');document.body.append(previous,outside);previous.focus();
 const stop=new AbortController();if(aborted)stop.abort();
 const request={operation,expires_at_utc:String(Math.floor(now/1000)+(expired?0:60)),source_id:'source',wallet_id:'wallet',recovery_only:true,records_validated:false,runtime_restored:false,source_latestness_verified:false,funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false,session_manifest:{count:'3'},recovery_manifest:{count:'1'},sdk_manifest:{count:'0'},session_missing:3,recovery_missing:1,sdk_missing:0,root_published:false,...changes};
 const call=new Function('document','HTMLElement','Date','setTimeout','clearTimeout',javascript+';return approveRecoveryAction;')(document,Element,{now:()=>now},(callback,ms)=>{const timer={callback,ms};timers.push(timer);return timer;},timer=>cleared.push(timer));
 const result=call(request,stop.signal);result.then(v=>{settled=true;value=v;});
 const dialog=document.body.children.find(e=>e.tagName==='DIALOG'),buttons=dialog?.querySelectorAll('button')??[],summary=dialog?.querySelectorAll('summary')[0],title=dialog?.querySelectorAll('h2')[0];
 function key(key,shiftKey=false){let prevented=false;const e={key,shiftKey,preventDefault(){prevented=true;}};dialog.onkeydown?.(e);if(key==='Tab'&&!prevented&&dialog.isConnected)outside.focus();return prevented;}
 return {document,dialog,buttons,summary,title,previous,outside,stop,result,timers,cleared,focuses,key,settled:()=>settled,value:()=>value,expire:()=>{now+=61000;},cleanup(){stop.abort();}};
}

test('recovery dialog intercepts forward Tab from its heading before native focus can leave',async()=>{
 const f=fixture();try{assert.equal(f.document.activeElement,f.title);assert.equal(f.key('Tab'),true);assert.equal(f.document.activeElement,f.summary);assert.equal(f.settled(),false);}finally{f.cleanup();await f.result;}
});
test('recovery dialog cycles summary refuse approve and never approves through Tab',async()=>{
 const f=fixture();try{for(const target of [f.summary,f.buttons[0],f.buttons[1],f.summary]){assert.equal(f.key('Tab'),true);assert.equal(f.document.activeElement,target);assert.equal(f.dialog.contains(target),true);await Promise.resolve();assert.equal(f.settled(),false);}}finally{f.cleanup();await f.result;}
});
test('recovery dialog Shift+Tab from heading wraps and stays inside',async()=>{
 const f=fixture();try{for(const target of [f.buttons[1],f.buttons[0],f.summary,f.buttons[1]]){assert.equal(f.key('Tab',true),true);assert.equal(f.document.activeElement,target);assert.equal(f.settled(),false);}}finally{f.cleanup();await f.result;}
});
test('recovery dialog Tab from another local non-tab stop enters the explicit sequence',async()=>{
 const f=fixture();try{f.dialog.querySelectorAll('p')[0].focus();assert.equal(f.key('Tab'),true);assert.equal(f.document.activeElement,f.summary);}finally{f.cleanup();await f.result;}
});
test('generic recovery approval without details starts Tab at refusal and wraps',async()=>{
 const f=fixture({operation:'SIGN_RECOVERY_OWNERSHIP'});try{assert.equal(f.summary,undefined);for(const target of [f.buttons[0],f.buttons[1],f.buttons[0]]){assert.equal(f.key('Tab'),true);assert.equal(f.document.activeElement,target);assert.equal(f.settled(),false);}}finally{f.cleanup();await f.result;}
});
test('recovery dialog does not intercept Enter or resolve approval on a key event',async()=>{
 const f=fixture();try{assert.equal(f.key('Enter'),false);await Promise.resolve();assert.equal(f.settled(),false);}finally{f.cleanup();await f.result;}
});
test('explicit approval after keyboard navigation still requires the original live action',async()=>{
 const f=fixture();try{for(let i=0;i<3;i++)f.key('Tab');assert.equal(f.document.activeElement,f.buttons[1]);f.buttons[1].onclick();assert.equal(await f.result,true);assert.equal(f.document.activeElement,f.previous);assert.equal(f.dialog.isConnected,false);}finally{f.cleanup();}
});
test('Escape retains the original cancellation and prior-focus behavior',async()=>{
 const f=fixture();try{assert.equal(f.key('Escape'),false);let prevented=false;f.dialog.oncancel({preventDefault(){prevented=true;}});assert.equal(await f.result,false);assert.equal(prevented,true);assert.equal(f.document.activeElement,f.previous);}finally{f.cleanup();}
});
test('mouse refusal remains independent and restores the prior control',async()=>{
 const f=fixture();try{f.buttons[0].onclick();assert.equal(await f.result,false);assert.equal(f.document.activeElement,f.previous);assert.equal(f.cleared.length,1);}finally{f.cleanup();}
});
test('mouse approval retains expiry and signal checks without requiring Tab',async()=>{
 const f=fixture();try{f.buttons[1].onclick();assert.equal(await f.result,true);assert.equal(f.cleared.length,1);}finally{f.cleanup();}
});
test('approval after expiry is refused even when the button was reached by keyboard',async()=>{
 const f=fixture();try{for(let i=0;i<3;i++)f.key('Tab');f.expire();f.buttons[1].onclick();assert.equal(await f.result,false);}finally{f.cleanup();}
});
test('aborting the live dialog refuses once and cannot move focus after cleanup',async()=>{
 const f=fixture();f.stop.abort();assert.equal(await f.result,false);assert.equal(f.document.activeElement,f.previous);f.key('Tab');assert.equal(f.document.activeElement,f.previous);assert.equal(f.cleared.length,1);
});
test('the original 30-second approval cap and timeout refusal remain',async()=>{
 const f=fixture();try{assert.equal(f.timers.length,1);assert.equal(f.timers[0].ms,30000);f.timers[0].callback();assert.equal(await f.result,false);assert.equal(f.document.activeElement,f.previous);}finally{f.cleanup();}
});
test('closing and refusing repeatedly cannot resolve twice or restore focus twice',async()=>{
 const f=fixture();try{f.buttons[0].onclick();assert.equal(await f.result,false);const count=f.focuses.length;f.dialog.onclose();f.buttons[1].onclick();assert.equal(f.value(),false);assert.equal(f.focuses.length,count);}finally{f.cleanup();}
});
for(const kind of ['aborted','expired','unknown'])test(`recovery ${kind} request creates no approval dialog`,async()=>{
 const f=fixture({aborted:kind==='aborted',expired:kind==='expired',operation:kind==='unknown'?'UNKNOWN':'INSTALL_RECOVERED_WALLET'});assert.equal(await f.result,false);assert.equal(f.dialog,undefined);assert.equal(f.timers.length,0);f.cleanup();
});
test('wallet installation authority flags still reject before creating a dialog',async()=>{
 for(const name of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated','records_validated','runtime_restored','source_latestness_verified']){const f=fixture({changes:{[name]:true}});assert.equal(await f.result,false,name);assert.equal(f.dialog,undefined,name);f.cleanup();}
});

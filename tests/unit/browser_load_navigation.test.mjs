import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {test as playwrightTest} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {configureBackupUI} from '../helpers/wallet-backup-ui.mjs';
const baseURL='http://127.0.0.1:18080';
const target=baseURL+'/trading.html';
class Page extends EventEmitter{
 constructor(options={}){super();Object.assign(this,{engine:'firefox',current:target,newDocument:true,emitLoad:true,ready:'complete',form:true,writes:[],gotos:[],evaluations:0},options);this.realm=vm.createContext({window:{},document:{readyState:'complete',querySelector:()=>({})},location:{href:this.current,assign:url=>this.navigate(url)},setTimeout:fn=>{if(this.lateBlankLoad){this.emit('load');setImmediate(fn);}else queueMicrotask(fn);}});}
 context(){return {browser:()=>this.engine===null?null:{browserType:()=>({name:()=>this.engine})}};}
 url(){return this.current;}
 locator(selector){return {fill:async value=>this.writes.push({selector,value})};}
 getByRole(role,{name,exact}){return {click:async()=>this.writes.push({role,name,exact})};}
 async goto(...args){this.gotos.push(args);if(this.engine==='firefox'&&this.current===target)throw Error('unobserved HTTP response');return 'original HTTP response';}
 navigate(url){this.navigationObserved=true;this.listenersBeforeNavigation=this.listenerCount('load')>0&&this.listenerCount('close')>0;this.current=this.redirect??url;if(this.newDocument)this.realm.window={};this.realm.location.href=this.current;this.realm.document={readyState:this.ready,querySelector:selector=>this.readySelectors?.includes(selector)||this.form&&selector==='#trading-settings'?{}:null};if(this.closeDuringNavigation)this.emit('close');else if(this.emitLoad)this.emit('load');}
 async evaluate(fn,arg){this.evaluations++;if(this.failDispatch&&typeof arg==='object')throw Error('script dispatch failed');return vm.runInContext('('+fn.toString()+')',this.realm)(arg);}
}
const clean=page=>{assert.equal(page.listenerCount('load'),0);assert.equal(page.listenerCount('close'),0);};

test('Chromium WebKit and browserless contexts keep the original goto unchanged',async()=>{
 for(const engine of ['chromium','webkit',null]){const page=new Page({engine});assert.equal(await loadTradingPage(page,baseURL),'original HTTP response');assert.deepEqual(page.gotos,[['/trading.html']]);assert.equal(page.evaluations,0);clean(page);}
});
test('Firefox initial visits from about blank verify a real fresh load without waiting for a Response',async()=>{
 const page=new Page({current:'about:blank'});await loadTradingPage(page,baseURL);assert.deepEqual(page.gotos,[]);assert.equal(page.navigationObserved,true);assert.equal(page.current,target);assert.equal(page.listenersBeforeNavigation,true);clean(page);
});
test('Firefox ignores a delayed initial about blank load and waits for the trading load',async()=>{
 const page=new Page({current:'about:blank',lateBlankLoad:true});await loadTradingPage(page,baseURL);assert.equal(page.current,target);assert.equal(page.navigationObserved,true);clean(page);
});
test('Firefox configured TLS and other origins keep the original navigation path',async()=>{
 for(const configuredBaseURL of ['https://127.0.0.1:18443','http://other.invalid']){const page=new Page({current:'about:blank'});assert.equal(await loadTradingPage(page,configuredBaseURL),'original HTTP response');assert.deepEqual(page.gotos,[['/trading.html']]);assert.equal(page.evaluations,0);clean(page);}
});
test('Firefox same-page load completes without depending on an unobserved Response',async()=>{
 const page=new Page();await loadTradingPage(page,baseURL);assert.deepEqual(page.gotos,[]);assert.equal(page.navigationObserved,true);assert.equal(page.listenersBeforeNavigation,true);assert.equal(page.current,target);assert.equal(page.evaluations,2);clean(page);
});
test('a complete DOM without a real new load cannot complete navigation',async()=>{
 const page=new Page({emitLoad:false});const pending=loadTradingPage(page,baseURL);let settled=false;pending.then(()=>settled=true,()=>settled=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);assert.equal(page.navigationObserved,true);page.emit('close');await assert.rejects(pending,/closed before load/);clean(page);
});
test('a load from the old document cannot authenticate the new navigation',async()=>{
 const page=new Page({newDocument:false});await assert.rejects(loadTradingPage(page,baseURL),/load not verified/);clean(page);
});
test('a load redirected to another URL is rejected',async()=>{
 const page=new Page({redirect:'http://127.0.0.1:18080/other.html'});await assert.rejects(loadTradingPage(page,baseURL),/load not verified/);clean(page);
});
test('a new load without the actual trading form is rejected',async()=>{
 const page=new Page({form:false});await assert.rejects(loadTradingPage(page,baseURL),/load not verified/);clean(page);
});
test('an interactive document is rejected even if a load notification arrives',async()=>{
 const page=new Page({ready:'interactive'});await assert.rejects(loadTradingPage(page,baseURL),/load not verified/);clean(page);
});
test('script dispatch failures propagate and detach both listeners',async()=>{
 const page=new Page({failDispatch:true});await assert.rejects(loadTradingPage(page,baseURL),/script dispatch failed/);clean(page);
});
test('page closure before load rejects and detaches both listeners',async()=>{
 const page=new Page({closeDuringNavigation:true});await assert.rejects(loadTradingPage(page,baseURL),/closed before load/);clean(page);
});

const settings={relays:['ws://127.0.0.1:18877','ws://127.0.0.1:18878'],bitcoin_chain:'regtest-bitcoin',purity_chain:'regtest-purity',bitcoin_profile:'bitcoin-profile',purity_profile:'purity-profile'};
const configurationWrites=[{selector:'#trading-relays',value:settings.relays.join('\n')},...['bitcoin-chain','purity-chain','bitcoin-profile','purity-profile'].map(name=>({selector:'#'+name,value:settings[name.replace('-','_')]})),{role:'button',name:'Save public settings',exact:true}];
test('backup configuration same-page revisit waits for a fresh real load before preserving every settings write',async()=>{
 const page=new Page();await configureBackupUI(page,settings,baseURL);assert.deepEqual(page.gotos,[]);assert.equal(page.navigationObserved,true);assert.deepEqual(page.writes,configurationWrites);clean(page);
});
test('backup configuration initial visits wait for the explicit target load and preserve settings sequence',async()=>{
 const page=new Page({current:'about:blank'});await configureBackupUI(page,settings,baseURL);assert.deepEqual(page.gotos,[]);assert.equal(page.navigationObserved,true);assert.deepEqual(page.writes,configurationWrites);clean(page);
});
test('backup configuration cannot write settings before a real replacement document load',async()=>{
 const page=new Page({emitLoad:false});const pending=configureBackupUI(page,settings,baseURL);let settled=false;pending.then(()=>settled=true,()=>settled=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);assert.deepEqual(page.writes,[]);page.emit('close');await assert.rejects(pending,/closed before load/);assert.deepEqual(page.writes,[]);clean(page);
});

test('Firefox outside the runner requires an explicit baseURL instead of guessing from an old document',async()=>{
 const page=new Page();await assert.rejects(loadTradingPage(page),/baseURL|Invalid URL|test.info/);assert.deepEqual(page.gotos,[]);assert.equal(page.evaluations,0);clean(page);
});
test('the configured target overrides old origins and fragments while verifying a fresh document',async()=>{
 for(const current of ['https://old.invalid/trading.html',target+'#old']){const page=new Page({current});await loadTradingPage(page,baseURL);assert.equal(page.current,target);assert.equal(page.navigationObserved,true);assert.deepEqual(page.gotos,[]);clean(page);}
});

test('Firefox resolves the public project baseURL for both HTTP load and unchanged TLS delegation',async t=>{
 let configured=baseURL;const info=t.mock.method(playwrightTest,'info',()=>({project:{use:{baseURL:configured}}}));
 const page=new Page({current:'about:blank'});await loadTradingPage(page);assert.equal(page.navigationObserved,true);assert.equal(page.current,target);assert.deepEqual(page.gotos,[]);clean(page);
 configured='https://127.0.0.1:18443';const tlsPage=new Page({current:'about:blank'});assert.equal(await loadTradingPage(tlsPage),'original HTTP response');assert.deepEqual(tlsPage.gotos,[['/trading.html']]);assert.equal(info.mock.calls.length,2);clean(tlsPage);
});
test('non-Firefox navigation never requires an active project fixture',async t=>{
 const info=t.mock.method(playwrightTest,'info',()=>{throw Error('project metadata must not be read');});
 for(const engine of ['chromium','webkit',null]){const page=new Page({engine});assert.equal(await loadTradingPage(page),'original HTTP response');assert.deepEqual(page.gotos,[['/trading.html']]);clean(page);}assert.equal(info.mock.calls.length,0);
});
test('all exact unused-Response trading page setups use the load-verified adapter',()=>{
 const root=fileURLToPath(new URL('../../',import.meta.url)),files=execFileSync('git',['ls-files','tests/helpers','tests/browser','tests/regtest'],{cwd:root,encoding:'utf8'}).trim().split('\n').filter(f=>f.endsWith('.mjs')),missing=[];
 for(const file of files){const source=ts.createSourceFile(file,readFileSync(new URL('../../'+file,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);assert.equal(source.parseDiagnostics.length,0,file);
  const visit=n=>{if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='goto'&&n.arguments.length===1&&ts.isStringLiteral(n.arguments[0])&&n.arguments[0].text==='/trading.html'&&ts.isAwaitExpression(n.parent)){
   let parent=n.parent.parent;while(ts.isParenthesizedExpression(parent))parent=parent.parent;if(ts.isExpressionStatement(parent)){const at=source.getLineAndCharacterOfPosition(n.getStart(source));missing.push(file+':'+(at.line+1));}
  }ts.forEachChild(n,visit);};visit(source);
 }assert.deepEqual(missing,[]);
});

test('Firefox minimal fixtures verify their own readiness element without a settings form',async()=>{
 for(const selector of ['#funding-fee-stage','#inventory-history-read']){
  const page=new Page({form:false,readySelectors:[selector]});await loadTradingPage(page,baseURL,selector);
  assert.equal(page.navigationObserved,true);assert.equal(page.current,target);assert.deepEqual(page.gotos,[]);clean(page);
 }
});
test('an explicit fixture readiness element cannot be replaced by the real settings form',async()=>{
 const page=new Page();await assert.rejects(loadTradingPage(page,baseURL,'#inventory-history-read'),/load not verified/);clean(page);
});
test('explicit fixture readiness still requires the new target document and complete load',async()=>{
 for(const options of [{newDocument:false},{redirect:baseURL+'/other.html'},{ready:'interactive'}]){
  const page=new Page({form:false,readySelectors:['#inventory-history-read'],...options});
  await assert.rejects(loadTradingPage(page,baseURL,'#inventory-history-read'),/load not verified/);clean(page);
 }
});
test('explicit fixture readiness still waits for load and rejects page closure',async()=>{
 const page=new Page({form:false,readySelectors:['#inventory-history-read'],emitLoad:false});
 const pending=loadTradingPage(page,baseURL,'#inventory-history-read');let settled=false;pending.then(()=>settled=true,()=>settled=true);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);page.emit('close');await assert.rejects(pending,/closed before load/);clean(page);
});
test('explicit fixture readiness leaves Chromium WebKit and TLS navigation unchanged',async()=>{
 for(const engine of ['chromium','webkit']){
  const page=new Page({engine});assert.equal(await loadTradingPage(page,baseURL,'#inventory-history-read'),'original HTTP response');assert.deepEqual(page.gotos,[['/trading.html']]);assert.equal(page.evaluations,0);clean(page);
 }
 const page=new Page({current:'about:blank'});assert.equal(await loadTradingPage(page,'https://127.0.0.1:18443','#inventory-history-read'),'original HTTP response');assert.equal(page.evaluations,0);clean(page);
});

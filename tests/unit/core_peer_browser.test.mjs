import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {recordBrowserRuntime} from '../helpers/browser-runtime.mjs';

function fixture(browserName='chromium',peerName='firefox',marketUi=true){
 const calls=[],state={},context={close:async()=>calls.push(['close-context','original'])},peerContext={close:async()=>{calls.push(['close-context','peer']);if(state.failClose)throw Error('controlled close failure');}},primaryContext={close:async()=>calls.push(['close-context','primary-created'])};
 const browser={newContext:async options=>{calls.push(['new-context','primary',options]);if(state.failContext)throw Error('controlled context failure');return primaryContext;},close:async()=>calls.push(['close-browser','primary'])};
 const owned={browserType:()=>({name:()=>state.reportedEngine??state.launchedEngine}),newContext:async options=>{calls.push(['new-context','peer',options]);if(state.failContext)throw Error('controlled context failure');return peerContext;},close:async()=>calls.push(['close-browser','peer'])};
 const projects=['chromium','firefox','webkit'].map(name=>({name,use:{browserName:name,...(name==='firefox'?{}:{launchOptions:{executablePath:'/unit/'+name,args:[name]}})}}));
 const types=Object.fromEntries(projects.map(p=>[p.name,{executablePath:()=>'/unit/'+p.name+'-bundled',launch:async options=>{state.effectiveLaunchOptions={...state.defaultLaunchOptions,...options};calls.push(['launch',p.name,options]);if(state.failLaunch)throw Error('controlled launch failure');state.launchedEngine=p.name;return owned;}}]));
 return {calls,state,context,peerContext,primaryContext,browser,owned,options:{browser,context,browserName,peerName,marketUi,projects,types}};
}
async function open(f){const {openCorePeer}=await import('../helpers/core-peer-browser.mjs');return openCorePeer(f.options);}
test('all six ordered engine pairs open independently using their exact project options',async()=>{
 for(const first of ['chromium','firefox','webkit'])for(const second of ['chromium','firefox','webkit']){if(first===second)continue;const f=fixture(first,second),r=await open(f);assert.equal(r.context,f.peerContext);assert.equal(r.browser,f.owned);assert.equal(r.name,second);assert.deepEqual(f.calls[0],['launch',second,second==='firefox'?{channel:undefined,executablePath:'/unit/firefox-bundled',args:[]}:{executablePath:'/unit/'+second,channel:undefined,args:[second]}]);assert.deepEqual(f.calls[1],['new-context','peer',{baseURL:'http://127.0.0.1:18080'}]);await r.close();assert.deepEqual(f.calls.slice(-2),[['close-context','peer'],['close-browser','peer']]);}
});
test('legacy shared-context mode never launches or closes framework-owned resources',async()=>{
 const f=fixture('chromium',null,false);f.options.peerName=undefined;const r=await open(f);assert.equal(r.context,f.context);assert.equal(r.browser,f.browser);assert.equal(r.name,'chromium');await r.close();assert.deepEqual(f.calls,[]);
});
test('legacy isolated-market mode closes its context but retains the framework browser',async()=>{
 const f=fixture('webkit',null),r=await open(f);assert.equal(r.context,f.primaryContext);await r.close();assert.deepEqual(f.calls,[['new-context','primary',{baseURL:'http://127.0.0.1:18080'}],['close-context','primary-created']]);
});
test('a mixed peer requires independent market contexts before resource allocation',async()=>{const f=fixture('chromium','firefox',false);await assert.rejects(open(f));assert.deepEqual(f.calls,[]);});
test('same-engine peers cannot be presented as mixed',async()=>{const f=fixture('firefox','firefox');await assert.rejects(open(f));assert.deepEqual(f.calls,[]);});
test('unknown peer engine fails without invoking a browser type',async()=>{const f=fixture('chromium','unknown');await assert.rejects(open(f));assert.deepEqual(f.calls,[]);});
test('unknown primary engine fails before resource allocation',async()=>{const f=fixture('unknown','firefox');await assert.rejects(open(f));assert.deepEqual(f.calls,[]);});
test('missing selected peer project fails before resource allocation',async()=>{const f=fixture();f.options.projects=[];await assert.rejects(open(f));assert.deepEqual(f.calls,[]);});
test('a project cannot silently launch another browser type',async()=>{const f=fixture();f.options.projects.find(p=>p.name==='firefox').use.browserName='webkit';await assert.rejects(open(f));assert.deepEqual(f.calls,[]);});
test('a failed launch never closes the primary browser or context',async()=>{const f=fixture();f.state.failLaunch=true;await assert.rejects(open(f),/controlled launch failure/);assert.deepEqual(f.calls.map(c=>c[0]),['launch']);});
test('a failed peer context creation closes the newly launched browser',async()=>{const f=fixture();f.state.failContext=true;await assert.rejects(open(f),/controlled context failure/);assert.deepEqual(f.calls.map(c=>c[0]),['launch','new-context','close-browser']);assert.equal(f.calls.at(-1)[1],'peer');});
test('a failed legacy context creation cannot close the framework browser',async()=>{const f=fixture('chromium',null);f.state.failContext=true;await assert.rejects(open(f),/controlled context failure/);assert.deepEqual(f.calls.map(c=>c[0]),['new-context']);});
test('an incorrect launched engine is closed before any context is opened',async()=>{const f=fixture();f.state.reportedEngine='webkit';await assert.rejects(open(f));assert.deepEqual(f.calls.map(c=>c[0]),['launch','close-browser']);});
test('peer browser cleanup still runs when context cleanup fails',async()=>{const f=fixture(),r=await open(f);f.state.failClose=true;await assert.rejects(r.close(),/controlled close failure/);assert.deepEqual(f.calls.slice(-2),[['close-context','peer'],['close-browser','peer']]);});

function runtimeFixture(engine='firefox'){
 const attachments=[],caps={user_agent:'unit/'+engine,secure_context:true,web_crypto:true,indexed_db:true,web_locks:true,websocket:true,native_wallet:true};
 return {attachments,caps,page:{evaluate:async()=>({...caps})},browser:{browserType:()=>({name:()=>engine}),version:()=> '1.2.3'},info:{attach:async(name,options)=>attachments.push({name,body:JSON.parse(options.body)})}};
}
test('peer runtime evidence gets its own attachment without changing original runtime fields',async()=>{const f=runtimeFixture();await recordBrowserRuntime(f.page,f.browser,'firefox',f.info,'browser-runtime-peer');assert.deepEqual(f.attachments,[{name:'browser-runtime-peer',body:{engine:'firefox',version:'1.2.3',...f.caps}}]);});
test('legacy runtime attachment name and body remain unchanged',async()=>{const f=runtimeFixture('chromium');await recordBrowserRuntime(f.page,f.browser,'chromium',f.info);assert.deepEqual(f.attachments,[{name:'browser-runtime',body:{engine:'chromium',version:'1.2.3',...f.caps}}]);});
test('runtime evidence cannot relabel the actual browser type',async()=>{const f=runtimeFixture();await assert.rejects(recordBrowserRuntime(f.page,f.browser,'webkit',f.info));assert.deepEqual(f.attachments,[]);});
test('default checkpoint gate explicitly runs the peer lifecycle contracts',()=>{const scripts=JSON.parse(readFileSync('package.json','utf8')).scripts;assert(scripts.check.includes('npm run test:checkpoint-fixtures'));assert(scripts['test:checkpoint-fixtures'].includes('tests/unit/core_peer_browser.test.mjs'));});

test('an explicit secure frontend reaches the isolated same-engine peer context',async()=>{const f=fixture('chromium',null);f.options.baseURL='https://127.0.0.1:18443';const r=await open(f);assert.deepEqual(f.calls[0],['new-context','primary',{baseURL:f.options.baseURL}]);await r.close();});
test('an explicit frontend reaches a distinct peer without changing its project launch options',async()=>{const f=fixture();f.options.baseURL='https://127.0.0.1:18443';const r=await open(f);assert.deepEqual(f.calls.slice(0,2),[['launch','firefox',{channel:undefined,executablePath:'/unit/firefox-bundled',args:[]}],['new-context','peer',{baseURL:f.options.baseURL}]]);await r.close();});
test('an explicit frontend cannot replace a shared framework context',async()=>{const f=fixture('chromium',null,false);f.options.baseURL='https://127.0.0.1:18443';const r=await open(f);assert.equal(r.context,f.context);await r.close();assert.deepEqual(f.calls,[]);});

test('a Firefox peer cannot inherit the primary Chromium executable',async()=>{
 const f=fixture('chromium','firefox');f.state.defaultLaunchOptions={executablePath:'/unit/chromium',args:['--chromium-only']};
 const r=await open(f);try{assert.equal(f.state.effectiveLaunchOptions.executablePath,'/unit/firefox-bundled');assert.deepEqual(f.state.effectiveLaunchOptions.args,[]);}finally{await r.close();}
});
test('an explicit peer executable clears inherited WebKit wrapper arguments',async()=>{
 const f=fixture('webkit','firefox');f.state.defaultLaunchOptions={executablePath:'/unit/webkit-wrapper',args:['--purity-webkit-executable=/unit/webkit'],slowMo:10};f.options.projects.find(p=>p.name==='firefox').use.launchOptions={executablePath:'/unit/firefox-custom',slowMo:17};
 const r=await open(f);try{assert.equal(f.state.effectiveLaunchOptions.executablePath,'/unit/firefox-custom');assert.deepEqual(f.state.effectiveLaunchOptions.args,[]);assert.equal(f.state.effectiveLaunchOptions.slowMo,17);}finally{await r.close();}
});

test('an explicit stock Firefox peer selects its own BiDi channel',async()=>{
 const f=fixture('chromium','firefox'),project=f.options.projects.find(p=>p.name==='firefox');project.use.channel='moz-firefox';project.use.launchOptions={executablePath:'/unit/stock-firefox'};
 const r=await open(f);try{assert.equal(f.state.effectiveLaunchOptions.channel,'moz-firefox');assert.equal(f.state.effectiveLaunchOptions.executablePath,'/unit/stock-firefox');}finally{await r.close();}
});
test('a non-BiDi peer cannot inherit the primary stock Firefox channel',async()=>{
 for(const peer of ['chromium','webkit']){const f=fixture('firefox',peer);f.state.defaultLaunchOptions={channel:'moz-firefox',executablePath:'/unit/stock-firefox'};const r=await open(f);try{assert.equal(f.state.effectiveLaunchOptions.channel,undefined);}finally{await r.close();}}
});

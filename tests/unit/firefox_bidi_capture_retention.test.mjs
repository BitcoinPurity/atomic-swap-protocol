import test from 'node:test';
import assert from 'node:assert/strict';
import {installFirefoxBidiCaptureBoundaries} from '../helpers/firefox-bidi-capture-retention.mjs';

const capture={dataTypes:['response'],maxEncodedDataSize:20000000};
function fixture(options={}){
 let current='case-A';const servers=new WeakMap(),events=[],calls=[];
 class Session{
  constructor(connection={}){this.connection=connection;servers.set(connection,servers.get(connection)??{collectors:new Set(),bodies:new Map(),contexts:new Set(),next:0,fail:undefined,hold:undefined});}
  async send(method,params){const s=servers.get(this.connection);calls.push({receiver:this,method,params});if(s.hold?.method===method){const h=s.hold;s.hold=undefined;await h.promise;}if(s.fail?.method===method){const e=s.fail.error;s.fail=undefined;throw e;}switch(method){
   case'network.addDataCollector':{const collector='collector-'+ ++s.next;s.collectors.add(collector);return {collector};}
   case'network.removeDataCollector':assert(s.collectors.delete(params.collector));s.bodies.clear();return {};
   case'browser.createUserContext':{const userContext='context-'+ ++s.next;s.contexts.add(userContext);return {userContext};}
   case'browser.removeUserContext':assert(s.contexts.delete(params.userContext));return {};
   case'network.getData':if(!s.bodies.has(params.request))throw Error('response data absent');return s.bodies.get(params.request);
   default:return params.result;
  }}
 }
 const original=Session.prototype.send,controller=installFirefoxBidiCaptureBoundaries({Session,currentTestId:()=>current,observe:options.observe??(e=>events.push(e))}),session=new Session();
 return {Session,session,controller,events,calls,original,case:id=>current=id,server:s=>servers.get(s.connection),start:async(s=session)=>s.send('network.addDataCollector',structuredClone(capture)),create:async(s=session)=>(await s.send('browser.createUserContext',{})).userContext,close:async(id,s=session)=>s.send('browser.removeUserContext',{userContext:id}),record:(id,value,s=session)=>{assert(servers.get(s.connection).collectors.size);servers.get(s.connection).bodies.set(id,value);},read:(id,s=session)=>s.send('network.getData',{request:id,dataType:'response'}),resets:()=>calls.filter(c=>c.method==='network.removeDataCollector').length};
}

test('capture boundary adapter forwards unrelated parameters, receiver, results and original errors unchanged',async()=>{
 const f=fixture(),params={result:{privateFixture:'never log opaque response'}};try{assert.equal(await f.session.send('script.evaluate',params),params.result);assert.equal(f.calls[0].receiver,f.session);assert.equal(f.calls[0].params,params);const error=Error('opaque upstream failure');f.server(f.session).fail={method:'script.evaluate',error};await assert.rejects(f.session.send('script.evaluate',params),e=>e===error);}finally{f.controller.dispose();}
});
test('response data stays readable throughout one open context',async()=>{
 const f=fixture();try{await f.start();await f.create();const body={value:'original response'};f.record('request',body);assert.equal(await f.read('request'),body);assert.equal(f.resets(),0);}finally{f.controller.dispose();}
});
test('same test cold reopen retains earlier response data even after its context closes',async()=>{
 const f=fixture();try{await f.start();const id=await f.create();f.record('request',{value:'cold source'});await f.close(id);assert.deepEqual(await f.read('request'),{value:'cold source'});await f.create();assert.deepEqual(await f.read('request'),{value:'cold source'});assert.equal(f.resets(),0);}finally{f.controller.dispose();}
});
test('completed test data is released only before a different test creates its first context',async()=>{
 const f=fixture();try{await f.start();const id=await f.create();f.record('old',{value:'old response'});await f.close(id);assert.equal(f.resets(),0);f.case('case-B');await f.create();assert.equal(f.resets(),1);await assert.rejects(f.read('old'),/absent/);assert.equal(f.server(f.session).collectors.size,1);f.record('new',{value:'new response'});assert.deepEqual(await f.read('new'),{value:'new response'});assert.deepEqual(f.calls.filter(c=>c.method==='network.addDataCollector').map(c=>c.params),[capture,capture]);}finally{f.controller.dispose();}
});
test('a new test never clears a collector while an older context remains alive',async()=>{
 const f=fixture();try{await f.start();const first=await f.create();f.record('old',{value:'live older context'});f.case('case-B');const second=await f.create();assert.equal(f.resets(),0);assert.deepEqual(await f.read('old'),{value:'live older context'});await f.close(first);await f.close(second);f.case('case-C');await f.create();assert.equal(f.resets(),1);}finally{f.controller.dispose();}
});
test('closing one of several same-test contexts preserves response data for its peers',async()=>{
 const f=fixture();try{await f.start();const a=await f.create(),b=await f.create();f.record('request',{value:'paired context source'});await f.close(a);assert.deepEqual(await f.read('request'),{value:'paired context source'});await f.close(b);assert.deepEqual(await f.read('request'),{value:'paired context source'});f.case('case-B');await f.create();assert.equal(f.resets(),1);}finally{f.controller.dispose();}
});
test('concurrent first-context creations at one test boundary reset the collector exactly once',async()=>{
 const f=fixture();try{await f.start();const a=await f.create();await f.close(a);f.case('case-B');await Promise.all([f.create(),f.create()]);assert.equal(f.resets(),1);assert.equal(f.server(f.session).contexts.size,2);}finally{f.controller.dispose();}
});
test('failed context removal keeps its live-context protection until removal actually succeeds',async()=>{
 const f=fixture();try{await f.start();const a=await f.create(),error=Error('close refused');f.record('request',{value:'must retain'});f.server(f.session).fail={method:'browser.removeUserContext',error};await assert.rejects(f.close(a),e=>e===error);f.case('case-B');const b=await f.create();assert.equal(f.resets(),0);assert.deepEqual(await f.read('request'),{value:'must retain'});await f.close(a);await f.close(b);f.case('case-C');await f.create();assert.equal(f.resets(),1);}finally{f.controller.dispose();}
});
test('collector removal failure prevents the next context and poisons further boundary mutations',async()=>{
 const f=fixture();try{await f.start();const a=await f.create();await f.close(a);f.case('case-B');const error=Error('collector remove refused');f.server(f.session).fail={method:'network.removeDataCollector',error};const before=f.calls.filter(c=>c.method==='browser.createUserContext').length;await assert.rejects(f.create(),e=>e===error);await assert.rejects(f.create(),/unavailable/);assert.equal(f.calls.filter(c=>c.method==='browser.createUserContext').length,before);}finally{f.controller.dispose();}
});
test('collector recreation failure cannot continue with capture silently disabled',async()=>{
 const f=fixture();try{await f.start();const a=await f.create();await f.close(a);f.case('case-B');const error=Error('collector recreation refused');f.server(f.session).fail={method:'network.addDataCollector',error};await assert.rejects(f.create(),e=>e===error);await assert.rejects(f.create(),/unavailable/);assert.equal(f.server(f.session).contexts.size,0);}finally{f.controller.dispose();}
});
test('collector boundaries are isolated between independent browser connections',async()=>{
 const f=fixture();try{const other=new f.Session();await f.start();await f.start(other);const a=await f.create(),b=await f.create(other);f.record('other',{value:'other browser'},other);await f.close(a);f.case('case-B');await f.create();assert.deepEqual(await f.read('other',other),{value:'other browser'});assert.equal(f.resets(),1);await f.close(b,other);}finally{f.controller.dispose();}
});
test('a failed reset observation blocks context creation rather than losing its audit boundary',async()=>{
 const error=Error('metadata writer refused'),f=fixture({observe:e=>{if(e.stage==='test_boundary_reset')throw error;}});try{await f.start();const a=await f.create();await f.close(a);f.case('case-B');await assert.rejects(f.create(),e=>e===error);assert.equal(f.server(f.session).contexts.size,0);await assert.rejects(f.create(),/unavailable/);}finally{f.controller.dispose();}
});
test('unsupported collector configuration is rejected before forwarding it upstream',async()=>{
 for(const params of [{...capture,maxEncodedDataSize:1},{...capture,dataTypes:['request']},{...capture,contexts:['foreign']}]){const f=fixture();try{await assert.rejects(f.session.send('network.addDataCollector',params),/configuration/);assert.equal(f.calls.length,0);}finally{f.controller.dispose();}}
});
test('capture observations contain counters only and never request, response, test or collector identities',async()=>{
 const f=fixture();try{await f.start();const a=await f.create();f.record('sensitive-request',{value:'opaque-body'});await f.close(a);f.case('private-test-name');await f.create();assert.equal(f.events.length,2);for(const e of f.events){assert.deepEqual(Object.keys(e).sort(),['contexts_created','contexts_removed','resets','sessions','stage']);assert(Object.isFrozen(e));}assert(!/opaque-body|private-test-name|sensitive-request|collector-/.test(JSON.stringify(f.events)));assert.equal(f.controller.snapshot().resets,1);}finally{f.controller.dispose();}
});
test('duplicate installation is refused and disposal restores the exact original send function',()=>{
 const f=fixture();try{assert.throws(()=>installFirefoxBidiCaptureBoundaries({Session:f.Session,currentTestId:()=> 'another'}),/already installed/);}finally{f.controller.dispose();}assert.equal(f.Session.prototype.send,f.original);
});
test('ordinary context creation errors preserve their identity and do not corrupt later valid calls',async()=>{
 const f=fixture();try{await f.start();const error=Error('invalid ordinary context option');f.server(f.session).fail={method:'browser.createUserContext',error};await assert.rejects(f.create(),e=>e===error);const a=await f.create();assert(f.server(f.session).contexts.has(a));}finally{f.controller.dispose();}
});
test('missing active-test identity fails before any new context is created',async()=>{
 const f=fixture();try{await f.start();f.case(undefined);await assert.rejects(f.create(),/test identity/);assert.equal(f.calls.filter(c=>c.method==='browser.createUserContext').length,0);}finally{f.controller.dispose();}
});
test('a pending removal is joined before a following case can reset and create its context',async()=>{
 const f=fixture();try{await f.start();const a=await f.create();let release;const promise=new Promise(r=>release=r);f.server(f.session).hold={method:'browser.removeUserContext',promise};const close=f.close(a);f.case('case-B');const create=f.create();await new Promise(setImmediate);const beforeRelease=f.calls.filter(c=>c.method==='browser.createUserContext').length;release();await Promise.all([close,create]);assert.equal(beforeRelease,1,'next context must wait for removal');assert.equal(f.resets(),1);}finally{f.controller.dispose();}
});
test('later caller mutation cannot change the originally registered collector options',async()=>{
 const f=fixture();try{const params=structuredClone(capture);await f.session.send('network.addDataCollector',params);assert.equal(f.calls[0].params,params);params.dataTypes.push('request');params.maxEncodedDataSize=1;const a=await f.create();await f.close(a);f.case('case-B');await f.create();const additions=f.calls.filter(c=>c.method==='network.addDataCollector');assert.equal(additions.length,2);assert.deepEqual(additions[1].params,capture);}finally{f.controller.dispose();}
});

import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,mkdirSync,chmodSync,symlinkSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
function matrixConfig(extra){
 const env={...process.env};for(const k of ['PURITY_FIREFOX_EXECUTABLE','PURITY_FIREFOX_DOWNLOADS_PATH','PURITY_FIREFOX_BIDI_CAPTURE','PURITY_FIREFOX_BIDI_CAPTURE_METADATA'])delete env[k];
 return spawnSync(process.execPath,['--input-type=module','-e',"import * as module from './playwright.matrix.config.mjs';const c=module.default,firefoxCaptureControl=module.firefoxCaptureControl;console.log(JSON.stringify({use:c.projects.find(p=>p.name==='firefox').use,stats:firefoxCaptureControl?.snapshot()??null}));"],{cwd:fileURLToPath(new URL('../../',import.meta.url)),env:{...env,...extra},encoding:'utf8'});
}
test('capture mode rejects unknown policies before loading a browser',()=>{
 const r=matrixConfig({PURITY_FIREFOX_EXECUTABLE:'/owned/firefox',PURITY_FIREFOX_BIDI_CAPTURE:'unknown'});assert.notEqual(r.status,0);assert.match(r.stderr,/capture mode/i);
});
test('capture mode requires the explicit official Firefox executable',()=>{
 const r=matrixConfig({PURITY_FIREFOX_BIDI_CAPTURE:'per-test'});assert.notEqual(r.status,0);assert.match(r.stderr,/explicit Firefox/i);
});
test('capture mode enables only the capture boundary controller without changing browser launch options',()=>{
 const r=matrixConfig({PURITY_FIREFOX_EXECUTABLE:'/owned/firefox',PURITY_FIREFOX_BIDI_CAPTURE:'per-test'});assert.equal(r.status,0,r.stderr);const v=JSON.parse(r.stdout);assert.deepEqual(v.use,{browserName:'firefox',channel:'moz-firefox',launchOptions:process.platform==='darwin'?{executablePath:fileURLToPath(new URL('../../tools/firefox-home-launcher.sh',import.meta.url)),args:['--purity-firefox-executable=/owned/firefox']}:{executablePath:'/owned/firefox'}});assert.deepEqual(v.stats,{sessions:0,resets:0,contexts_created:0,contexts_removed:0});
});
test('capture mode rejects relative metadata directories',()=>{
 const r=matrixConfig({PURITY_FIREFOX_EXECUTABLE:'/owned/firefox',PURITY_FIREFOX_BIDI_CAPTURE:'per-test',PURITY_FIREFOX_BIDI_CAPTURE_METADATA:'relative'});assert.notEqual(r.status,0);assert.match(r.stderr,/absolute.*metadata/i);
});
test('capture mode rejects nonprivate and symlinked metadata directories',()=>{
 const parent=mkdtempSync(join(tmpdir(),'purity-bidi-metadata-')),publicDir=join(parent,'public'),privateDir=join(parent,'private'),link=join(parent,'link');mkdirSync(publicDir,{mode:0o755});chmodSync(publicDir,0o755);mkdirSync(privateDir,{mode:0o700});symlinkSync(privateDir,link);
 for(const directory of [publicDir,link]){const r=matrixConfig({PURITY_FIREFOX_EXECUTABLE:'/owned/firefox',PURITY_FIREFOX_BIDI_CAPTURE:'per-test',PURITY_FIREFOX_BIDI_CAPTURE_METADATA:directory});assert.notEqual(r.status,0);assert.match(r.stderr,/private.*metadata/i);}
});
test('capture mode keeps metadata creation lazy until a real collector boundary is observed',()=>{
 const directory=mkdtempSync(join(tmpdir(),'purity-bidi-private-'));const r=matrixConfig({PURITY_FIREFOX_EXECUTABLE:'/owned/firefox',PURITY_FIREFOX_BIDI_CAPTURE:'per-test',PURITY_FIREFOX_BIDI_CAPTURE_METADATA:directory});assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout).stats,{sessions:0,resets:0,contexts_created:0,contexts_removed:0});assert.deepEqual(readdirSync(directory),[]);
});

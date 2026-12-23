import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {recordBrowserRuntime} from '../helpers/browser-runtime.mjs';
import {verifyLiveWatchRoundRequests} from '../helpers/live-watch-requests.mjs';
import {observeOwnedQueryBodies} from '../helpers/owned-query-bodies.mjs';
import {EventEmitter} from 'node:events';
import vm from 'node:vm';

function readerFixture() {
  const source = ts.createSourceFile('real-chain-access.spec.mjs', readFileSync(
    new URL('../browser/real-chain-access.spec.mjs', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let options;
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'test'
        && ts.isCallExpression(node.initializer)
        && node.initializer.expression.getText(source) === 'base.extend') {
      options = node.initializer.arguments[0].getText(source);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(options, 'Electrum reader must install an automatic runtime fixture');
  const fixtures = Function('recordBrowserRuntime', `return (${options});`)(recordBrowserRuntime);
  assert.equal(fixtures.readerRuntime[1].auto, true);
  return fixtures.readerRuntime[0];
}

function context(engine, observed = engine, capability = true) {
  const events = [], attachments = [];
  const runtime = {user_agent: 'owned-reader-unit', secure_context: capability,
    web_crypto: true, indexed_db: true, web_locks: true, websocket: true, native_wallet: true};
  return {events, attachments,
    dependencies: {
      page: {goto: async path => events.push(['goto', path]), evaluate: async () => {
        events.push(['evaluate']); return runtime;
      }},
      browser: {browserType: () => ({name: () => observed}), version: () => 'reader-unit-version'},
      browserName: engine,
    },
    info: {attach: async (name, value) => {
      events.push(['attach', name]); attachments.push({name, record: JSON.parse(value.body)});
    }},
  };
}

for (const engine of ['chromium', 'firefox', 'webkit']) {
  test(`reader ${engine} records observed runtime before each test body`, async () => {
    const fixture = readerFixture(), c = context(engine);
    await fixture(c.dependencies, async () => c.events.push(['use']), c.info);
    assert.deepEqual(c.events.map(e => e[0]), ['goto', 'evaluate', 'attach', 'use']);
    assert.equal(c.attachments.length, 1);
    assert.equal(c.attachments[0].name, 'verified-reader-runtime');
    assert.equal(c.attachments[0].record.engine, engine);
    assert.equal(c.attachments[0].record.version, 'reader-unit-version');
  });
}

test('browser Electrum regressions run without a legacy chain manifest', () => {
  const source=readFileSync(new URL('../browser/real-chain-access.spec.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/PURITY_LIVE_CHAIN_FIXTURE|test\.(skip|fixme)\s*\(/);
});

test('requested reader engine cannot replace a different observed browser type', async () => {
  const fixture = readerFixture(), c = context('firefox', 'chromium');
  await assert.rejects(fixture(c.dependencies, async () => c.events.push(['use']), c.info));
  assert.equal(c.events.some(e => e[0] === 'use'), false);
  assert.deepEqual(c.attachments, []);
});

test('reader runtime capability failure prevents the test body', async () => {
  const fixture = readerFixture(), c = context('webkit', 'webkit', false);
  await assert.rejects(fixture(c.dependencies, async () => c.events.push(['use']), c.info));
  assert.equal(c.events.some(e => e[0] === 'use'), false);
});

const watchHash = value => value.toString(16).padStart(64, '0');
const watchChains = [
  {chain:'bitcoin',tip_height:'2',tip_hash:watchHash(12),birthday_height:'1',script_pubkey:'0020'+watchHash(1),config:{endpoint:'http://127.0.0.1:4001/v1/query'}},
  {chain:'purity',tip_height:'3',tip_hash:watchHash(23),birthday_height:'1',script_pubkey:'0020'+watchHash(2),config:{endpoint:'http://127.0.0.1:4002/v1/query'}},
];

function watchRequests(phase='before',round=1) {
  return {phase,round,requests:watchChains.flatMap(chain=>{
    const request=query=>({url:chain.config.endpoint,query}),tip=request({op:'tip'});
    const birth=request({op:'electrum_positions',heights:['1'],expected_tip_hash:chain.tip_hash});
    const signingReady=phase==='before'&&round===1;
    return [tip,
      signingReady?birth:request({op:'electrum_positions',heights:['1',chain.tip_height],expected_tip_hash:chain.tip_hash}),
      request({op:'electrum_script_history',script_pubkey:chain.script_pubkey,from_height:'1',expected_tip_hash:chain.tip_hash}),tip,
      ...(signingReady?[tip,birth]:[])];
  })};
}

test('live watch validates three active and two cold-recovery rounds with bounded Electrum queries',()=>{
  for(const [phase,count]of [['before',3],['after',2]])for(let round=1;round<=count;round++){
    const trace=watchRequests(phase,round),original=structuredClone(trace);
    verifyLiveWatchRoundRequests(trace,watchChains);assert.deepEqual(trace,original);
  }
});

test('live watch rejects a missing current tip even when another leg supplies compensating requests',()=>{
  const trace=watchRequests('before',2);trace.requests.splice(0,1);trace.requests.push(trace.requests.at(-1));
  assert.throws(()=>verifyLiveWatchRoundRequests(trace,watchChains));
});

test('live watch rejects expanded or duplicate Electrum position queries',()=>{
  for(const heights of [['1','1'],['0','1','2']]){
    const trace=watchRequests();trace.requests[1].query.heights=heights;
    assert.throws(()=>verifyLiveWatchRoundRequests(trace,watchChains));
  }
});

test('live watch rejects reordered history and unrelated scripts',()=>{
  for(const change of ['order','script']){
    const trace=watchRequests();
    if(change==='order')[trace.requests[1],trace.requests[2]]=[trace.requests[2],trace.requests[1]];
    else trace.requests[2].query.script_pubkey='0020'+watchHash(99);
    assert.throws(()=>verifyLiveWatchRoundRequests(trace,watchChains));
  }
});

test('live watch rejects foreign endpoints and private or full-block requests',()=>{
  for(const request of [{url:'http://127.0.0.1:4999/v1/query',query:{op:'tip'}},{url:watchChains[0].config.endpoint,query:{op:'block',hash:watchHash(1)}},{url:watchChains[0].config.endpoint,query:{op:'tip',raw:'private'}}]){
    const trace=watchRequests();trace.requests.push(request);assert.throws(()=>verifyLiveWatchRoundRequests(trace,watchChains));
  }
});

test('live watch binds positions and script history to the recorded tip and birthday',()=>{
  for(const field of ['tip_height','tip_hash','birthday_height']){
    const chains=structuredClone(watchChains);chains[0][field]=field==='tip_hash'?watchHash(98):'3';
    assert.throws(()=>verifyLiveWatchRoundRequests(watchRequests('before',2),chains));
  }
});

test('live watch rejects missing legs and invalid active or recovery round identities',()=>{
  const missing=watchRequests();missing.requests=missing.requests.filter(r=>r.url===watchChains[0].config.endpoint);
  assert.throws(()=>verifyLiveWatchRoundRequests(missing,watchChains));
  for(const [phase,round]of [['unknown',1],['before',0],['before',4],['after',3],['after','1']]){
    assert.throws(()=>verifyLiveWatchRoundRequests(watchRequests(phase,round),watchChains));
  }
});

test('live watch uses the retained tip again on the first round after reopening',()=>{
  const cold=watchRequests('before',1);
  cold.phase='after';
  assert.throws(()=>verifyLiveWatchRoundRequests(cold,watchChains));
});

const captureEndpoints=['http://127.0.0.1:4101/v1/query','http://127.0.0.1:4102/v1/query'];
class CapturePage extends EventEmitter {
  constructor(){
    super();this.frame={};this.bindings=new Map();this.ready=[];this.waiters=[];this.requests=[];
    this.sdk='missing';this.manual=false;this.omitEvent=false;this.errorBefore=false;this.errorAfter=false;
    this.native=async(input,init)=>{
      const request=new Request(input,init);
      if(request.signal.aborted)throw new DOMException('Aborted','AbortError');
      const raw=await request.clone().text();let start,response;
      const startGate=new Promise(resolve=>{start=resolve;}),responseGate=new Promise(resolve=>{response=resolve;});
      const sdk={url:()=>request.url,method:()=>request.method,frame:()=>this.observedFrame??this.frame,
        postData:()=>this.sdk==='same'?raw:this.sdk==='wrong'?'changed':null};
      const operation={request,raw,sdk,start,response};this.lastNativeArguments=[input,init];
      if(this.waiters.length)this.waiters.shift()(operation);else this.ready.push(operation);
      if(this.errorBefore)throw Error('network before start');
      if(this.manual)await startGate;
      if(!this.omitEvent){this.requests.push(sdk);this.emit('request',sdk);}
      if(this.manual)await responseGate;
      if(this.errorAfter)throw Error('network after start');
      return new Response(raw);
    };
  }
  mainFrame(){return this.frame;}
  async exposeBinding(name,callback){assert.equal(this.bindings.has(name),false);this.bindings.set(name,callback);if(this.context)this.context[name]=(...args)=>callback({frame:this.frame},...args);}
  async addInitScript(script,args){this.script=script;this.args=args;if(!this.deferInit)this.initialize();}
  async evaluate(script,args){return vm.runInContext(`(${script.toString()})(${JSON.stringify(args)})`,this.context);}
  initialize(){
    const sandbox={Request,URL,Response,DOMException,fetch:this.native};
    for(const [name,callback]of this.bindings)sandbox[name]=(...args)=>callback({frame:this.frame},...args);
    this.context=vm.createContext(sandbox);vm.runInContext(`(${this.script.toString()})(${JSON.stringify(this.args)})`,this.context);
  }
  fetch(url,init={method:'POST',body:'{"op":"tip"}'}){return this.context.fetch(url,init);}
  next(){return this.ready.length?Promise.resolve(this.ready.shift()):new Promise(resolve=>this.waiters.push(resolve));}
  reload(){this.emit('framenavigated',this.frame);this.initialize();}
}

test('owned POST observation preserves exact Unicode bytes and independently checks available SDK data',async()=>{
  for(const sdk of ['missing','same']){
    const page=new CapturePage();page.sdk=sdk;const observer=await observeOwnedQueryBodies(page,captureEndpoints);
    const raw=' {"op":"tip","label":"λ\u4e2d"} ',response=await page.fetch(captureEndpoints[0],{method:'POST',body:raw});
    assert.equal(await response.text(),raw);assert.equal(observer.rawBody(page.requests[0]),raw);
    assert.deepEqual(observer.postDataJSON(page.requests[0]),JSON.parse(raw));observer.assertComplete();
  }
});

test('owned OPTIONS observations cannot consume a POST registration',async()=>{
  const page=new CapturePage(),observer=await observeOwnedQueryBodies(page,captureEndpoints);
  const options={url:()=>captureEndpoints[0],method:()=>'OPTIONS',postData:()=>null};page.emit('request',options);
  assert.equal(observer.rawBody(options),null);assert.equal(observer.postDataJSON(options),null);
  await page.fetch(captureEndpoints[0]);assert.deepEqual(observer.postDataJSON(page.requests[0]),{op:'tip'});observer.assertComplete();
});

test('same-endpoint concurrent requests wait for physical observation but not earlier responses',async()=>{
  const page=new CapturePage();page.manual=true;const observer=await observeOwnedQueryBodies(page,captureEndpoints);
  const first=page.fetch(captureEndpoints[0],{method:'POST',body:'{"n":1}'}),one=await page.next();
  const second=page.fetch(captureEndpoints[0],{method:'POST',body:'{"n":2}'});one.start();const two=await page.next();
  two.start();two.response();assert.equal(await(await second).text(),'{"n":2}');
  one.response();assert.equal(await(await first).text(),'{"n":1}');
  assert.equal(observer.rawBody(one.sdk),'{"n":1}');assert.equal(observer.rawBody(two.sdk),'{"n":2}');observer.assertComplete();
});

test('different owned endpoints can be dispatched before either physical request is released',async()=>{
  const page=new CapturePage();page.manual=true;const observer=await observeOwnedQueryBodies(page,captureEndpoints);
  const first=page.fetch(captureEndpoints[0]),one=await page.next(),second=page.fetch(captureEndpoints[1]),two=await page.next();
  one.start();two.start();one.response();two.response();await Promise.all([first,second]);observer.assertComplete();
});

test('a changed SDK body cannot be replaced by the expected observer body',async()=>{
  const page=new CapturePage();page.sdk='wrong';const observer=await observeOwnedQueryBodies(page,captureEndpoints);
  await assert.rejects(page.fetch(captureEndpoints[0]));assert.throws(()=>observer.assertComplete());
});

test('unregistered POSTs and unknown Request objects fail closed instead of using SDK or fixture data',async()=>{
  const page=new CapturePage(),observer=await observeOwnedQueryBodies(page,captureEndpoints);
  const unexpected={url:()=>captureEndpoints[0],method:()=>'POST',frame:()=>page.frame,postData:()=>'{"op":"tip"}'};
  assert.throws(()=>observer.rawBody(unexpected));page.emit('request',unexpected);assert.throws(()=>observer.assertComplete());
});

test('idle reload creates fresh browser queues while retaining already observed Request identities',async()=>{
  const page=new CapturePage(),observer=await observeOwnedQueryBodies(page,captureEndpoints);
  await page.fetch(captureEndpoints[0],{method:'POST',body:'{"before":1}'});const old=page.requests[0];observer.assertComplete();page.reload();
  await page.fetch(captureEndpoints[0],{method:'POST',body:'{"after":1}'});
  assert.equal(observer.rawBody(old),'{"before":1}');assert.equal(observer.rawBody(page.requests[1]),'{"after":1}');observer.assertComplete();
});

test('navigation or close during an unobserved dispatch rejects ambiguous continuation',async()=>{
  for(const event of ['navigation','close']){
    const page=new CapturePage();page.manual=true;const observer=await observeOwnedQueryBodies(page,captureEndpoints);
    const result=page.fetch(captureEndpoints[0]),rejected=assert.rejects(result),operation=await page.next();
    if(event==='navigation')page.reload();else page.emit('close');
    await rejected;assert.throws(()=>observer.assertComplete());operation.start();operation.response();
  }
});

test('an already aborted request keeps native rejection without creating an observation',async()=>{
  const page=new CapturePage(),observer=await observeOwnedQueryBodies(page,captureEndpoints),stop=new AbortController();stop.abort();
  await assert.rejects(page.fetch(captureEndpoints[0],{method:'POST',body:'{"op":"tip"}',signal:stop.signal}),{name:'AbortError'});
  assert.equal(page.requests.length,0);observer.assertComplete();
});

test('network rejection before observation poisons reuse while a rejection after observation keeps its body',async()=>{
  for(const before of [true,false]){
    const page=new CapturePage();page.errorBefore=before;page.errorAfter=!before;const observer=await observeOwnedQueryBodies(page,captureEndpoints);
    await assert.rejects(page.fetch(captureEndpoints[0]),/network/);
    if(before)assert.throws(()=>observer.assertComplete());else{assert.equal(observer.rawBody(page.requests[0]),'{"op":"tip"}');observer.assertComplete();}
  }
});

test('foreign-frame observations and missing SDK start events cannot authorize a captured body',async()=>{
  for(const mode of ['frame','event']){
    const page=new CapturePage();if(mode==='frame')page.observedFrame={};else page.omitEvent=true;
    const observer=await observeOwnedQueryBodies(page,captureEndpoints);await assert.rejects(page.fetch(captureEndpoints[0]));assert.throws(()=>observer.assertComplete());
  }
});

test('captured owned requests snapshot caller arguments and leave unrelated fetch calls untouched',async()=>{
  const page=new CapturePage(),observer=await observeOwnedQueryBodies(page,captureEndpoints),init={method:'POST',body:'{"n":1}'};
  const result=page.fetch(captureEndpoints[0],init);init.body='{"n":2}';assert.equal(await(await result).text(),'{"n":1}');observer.assertComplete();
  const other='http://127.0.0.1:4900/unrelated',otherInit={method:'POST',body:'plain'};
  assert.equal(await(await page.fetch(other,otherInit)).text(),'plain');assert.equal(page.lastNativeArguments[0],other);assert.equal(page.lastNativeArguments[1],otherInit);
  observer.assertComplete();
});

test('unsupported owned Request inputs are rejected before any inferred or synthesized dispatch',async()=>{
  const page=new CapturePage(),observer=await observeOwnedQueryBodies(page,captureEndpoints);
  await assert.rejects(page.fetch(new Request(captureEndpoints[0],{method:'POST',body:'{"op":"tip"}'})),/URL and string body/);
  assert.equal(page.requests.length,0);observer.assertComplete();
});

test('owned body observation can attach before watchers in an already loaded document',async()=>{
  const page=new CapturePage();page.deferInit=true;page.script=()=>{};page.args={};page.initialize();
  const observer=await observeOwnedQueryBodies(page,captureEndpoints,{currentDocument:true});
  const raw=' {"op":"block","note":"λ\u4e2d"} ';
  assert.equal(await(await page.fetch(captureEndpoints[0],{method:'POST',body:raw})).text(),raw);
  assert.equal(observer.rawBody(page.requests[0]),raw);observer.assertComplete();
});

test('current document observation keeps two pages and a later reload independently bound',async()=>{
  const pages=[new CapturePage(),new CapturePage()],observers=[];
  for(const page of pages){page.deferInit=true;page.script=()=>{};page.args={};page.initialize();observers.push(await observeOwnedQueryBodies(page,captureEndpoints,{currentDocument:true}));}
  await Promise.all(pages.map((page,i)=>page.fetch(captureEndpoints[0],{method:'POST',body:JSON.stringify({page:i})})));
  for(const [i,page]of pages.entries()){assert.equal(observers[i].rawBody(page.requests[0]),JSON.stringify({page:i}));assert.throws(()=>observers[i].rawBody(pages[1-i].requests[0]));observers[i].assertComplete();}
  pages[0].reload();await pages[0].fetch(captureEndpoints[0]);assert.deepEqual(observers[0].postDataJSON(pages[0].requests[1]),{op:'tip'});observers[0].assertComplete();observers[1].assertComplete();
});

test('default body observation waits for navigation without wrapping the current document',async()=>{
  const page=new CapturePage();page.deferInit=true;page.script=()=>{};page.args={};page.initialize();
  const observer=await observeOwnedQueryBodies(page,captureEndpoints);assert.equal(page.context.fetch,page.native);
  page.reload();await page.fetch(captureEndpoints[0]);assert.deepEqual(observer.postDataJSON(page.requests[0]),{op:'tip'});observer.assertComplete();
});

function bodyRoute(file,owner,bindings){
  const source=ts.createSourceFile(file,readFileSync(new URL('../browser/'+file,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),routes=[];
  const visit=node=>{if(ts.isCallExpression(node)&&node.expression.getText(source)===owner+'.route')routes.push(node.arguments[1].getText(source));ts.forEachChild(node,visit);};visit(source);
  assert.equal(routes.length,1);return Function(...Object.keys(bindings),`return (${routes[0]});`)(...Object.values(bindings));
}

test('mempool history route reads verified POST bytes when the SDK body is unavailable',async()=>{
  const url=captureEndpoints[0],request={url:()=>url,method:()=>'POST',postDataJSON:()=>{throw Error('SDK body unavailable');}},query={op:'tip'},observed=[];
  const queries={postDataJSON:r=>{assert.equal(r,request);return query;}},recoveryIndex=(_wasm,_branch,_now,_pending,q)=>{observed.push(q);return {ok:true};};
  const route=bodyRoute('mempool-preimage.spec.mjs','page',{queries,endpoints:{first:url},e:{f:{legs:{first:{}}}},recoveryIndex,wasm:{},leg:'second'});let fulfilled;
  await route({request:()=>request,fulfill:async value=>{fulfilled=value;}});assert.deepEqual(observed,[query]);assert.equal(fulfilled.status,200);assert.deepEqual(JSON.parse(fulfilled.body),{ok:true});
});

test('mock mempool preflight has exact own Origin CORS and never asks for a POST body',async()=>{
  const request={url:()=>captureEndpoints[0],method:()=>'OPTIONS',headers:()=>({origin:'http://127.0.0.1:18080'}),postDataJSON:()=>{throw Error('OPTIONS has no POST body');}};
  const queries={postDataJSON:()=>{throw Error('preflight consumed a body registration');}},route=bodyRoute('mempool-preimage.spec.mjs','page',{queries,expect:value=>({toBe:expected=>assert.equal(value,expected)})});let fulfilled;
  await route({request:()=>request,fulfill:async value=>{fulfilled=value;}});assert.equal(fulfilled.status,204);assert.equal(fulfilled.headers['access-control-allow-origin'],'http://127.0.0.1:18080');assert.equal(fulfilled.headers['access-control-allow-methods'],'POST');assert.equal(fulfilled.headers['access-control-allow-headers'],'content-type');
});

test('funding boundary forwards the verified Electrum history POST before its single confirmation',async()=>{
  const request={method:()=>'POST',postDataJSON:()=>{throw Error('SDK body unavailable');}},rawBody=' {"op":"electrum_script_history","expected_tip_hash":"public"} ',fetches=[],mined=[],continued=[],response={owned:true};let fulfilled;
  const queries={postDataJSON:r=>{assert.equal(r,request);return JSON.parse(rawBody);},rawBody:r=>{assert.equal(r,request);return rawBody;}};
  const callback=bodyRoute('wallet-funding-watch-boundary.spec.mjs','f.secondPage',{queries,f:{firstChain:'bitcoin'},raw:'funding',txid:'original',service:{mineFunding:(...args)=>mined.push(args)},injected:0});
  const route={request:()=>request,fetch:async options=>{fetches.push(options);return response;},fulfill:async value=>{fulfilled=value;},continue:async()=>{continued.push(true);}};
  await callback(route);await callback(route);assert.deepEqual(fetches,[{postData:rawBody}]);assert.deepEqual(mined,[['bitcoin','funding','original']]);assert.equal(fulfilled.response,response);assert.equal(continued.length,1);
});

test('a fast response cannot erase a start already observed before the binding acknowledgement arrives',async()=>{
  for(const sdk of ['missing','same']){
    const page=new CapturePage();page.sdk=sdk;
    let release;const delivery=new Promise(resolve=>{release=resolve;}),expose=page.exposeBinding.bind(page);
    page.exposeBinding=(name,callback)=>expose(name,name.endsWith('Seen')?async(...args)=>{const observed=await callback(...args);await delivery;return observed;}:callback);
    const observer=await observeOwnedQueryBodies(page,captureEndpoints),raw=' {"op":"tip","label":"λ\u4e2d"} ';
    try{assert.equal(await(await page.fetch(captureEndpoints[0],{method:'POST',body:raw})).text(),raw);assert.equal(observer.rawBody(page.requests[0]),raw);observer.assertComplete();}
    finally{release();}
  }
});

test('uncoordinated funding fixture creates a fresh public block only after both original writers are held',async()=>{
  const source=ts.createSourceFile('wallet-funding-watch-boundary.spec.mjs',readFileSync(new URL('../browser/wallet-funding-watch-boundary.spec.mjs',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),callbacks=[];
  const visit=node=>{if(ts.isCallExpression(node)&&node.expression.getText(source)==='test'&&node.arguments[0]?.getText(source).includes('a funding confirmation during participant Electrum history lookup'))callbacks.push(node.arguments[1]);ts.forEachChild(node,visit);};visit(source);assert.equal(callbacks.length,1);
  const body=callbacks[0].body.getText(source).slice(1,-1),boundary=body.indexOf(' let injected=0;');assert.ok(boundary>0);
  const states=[{coreHeld:true,coreHoldRequested:false},{coreHeld:true,coreHoldRequested:false}],pages=states.map(window=>({evaluate:async fn=>vm.runInNewContext(`(${fn.toString()})()`,{window})})),mined=[];
  const service={fundingCalls:[],mineEmpty:chain=>{assert.ok(states.every(s=>s.coreHeld&&s.coreHoldRequested));assert.equal(service.fundingCalls.length,1);mined.push(chain);}},f={firstPage:pages[0],secondPage:pages[1],firstChain:'bitcoin',parties:{taker:{},context:{}}};
  const funding={provisionTwoWalletUI:async()=>f,prepareAndBroadcastUI:async()=>{service.fundingCalls.push({op:'electrum_funding_broadcast',raw:'original-funding'});return 'original-txid';}},expect={poll:fn=>({toBe:async value=>assert.equal(await fn(),value)})};
  await Function('funding','service','page','context','test','expect',`return (async()=>{${body.slice(0,boundary)}})();`)(funding,service,pages[0],{}, {setTimeout:value=>assert.equal(value,240000)},expect);
  assert.deepEqual(mined,['bitcoin']);assert.equal(service.fundingCalls.length,1);assert.ok(states.every(s=>s.coreHeld&&s.coreHoldRequested));
});

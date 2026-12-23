import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {decodeControlRecoveryUITimingEvent,observeControlRecoveryUI} from '../helpers/control-recovery-ui-timing.mjs';

const prefix='__PURITY_CONTROL_RECOVERY_TIMING_V1__';
const message=value=>({text:()=>prefix+JSON.stringify(value)});
const page=()=>Object.assign(new EventEmitter(),{evaluate:async()=>{}});
const report=()=>{let saved;return {annotations:[],attach:async(name,attachment)=>{assert.equal(name,'owned-control-recovery-ui-timing');saved=JSON.parse(attachment.body);},read:()=>saved};};

test('control recovery timing accepts only enumerated public events',()=>{
 for(const value of [{kind:'click',button:'restore',browser_ms:0},{kind:'status',state:'verifying',browser_ms:12},{kind:'dialog',stage:'proof',browser_ms:18}])assert.deepEqual(decodeControlRecoveryUITimingEvent(message(value).text()),value);
 for(const value of [{kind:'status',state:'private wallet material',browser_ms:1},{kind:'dialog',stage:'proof',browser_ms:-1},{kind:'click',button:'restore',browser_ms:1,secret:'must not escape'},{kind:'status',state:'verifying',browser_ms:1.5},[],null])assert.equal(decodeControlRecoveryUITimingEvent(message(value).text()),null);
 assert.equal(decodeControlRecoveryUITimingEvent(prefix+'{'),null);
 assert.equal(decodeControlRecoveryUITimingEvent('unrelated console output'),null);
});

test('control recovery timing never retains arbitrary console or status text',async()=>{
 const p=page(),finish=await observeControlRecoveryUI(p),info=report(),privateText='private-material-must-not-be-recorded';
 p.emit('console',{text:()=>privateText});p.emit('console',message({kind:'status',state:privateText,browser_ms:1}));p.emit('console',message({kind:'status',state:'verifying',browser_ms:2,body:privateText}));p.emit('console',message({kind:'status',state:'verifying',browser_ms:3}));
 assert.equal(await finish(info,'maker'),true);assert.equal(info.read().events.length,1);assert.equal(info.read().ignored_messages,2);assert.ok(!JSON.stringify(info.read()).includes(privateText));
});

test('control recovery timing keeps local read request metadata without bodies or URLs',async()=>{
 const p=page(),finish=await observeControlRecoveryUI(p),info=report(),privateText='private-material-must-not-be-recorded';
 p.emit('console',message({kind:'click',button:'restore',browser_ms:0}));
 const request={url:()=>`http://127.0.0.1:18345/api?token=${privateText}`,postData:()=>JSON.stringify({op:'outpoint_status',txid:'ab'.repeat(32),secret:privateText})};
 p.emit('request',request);p.emit('requestfinished',request);p.emit('console',message({kind:'dialog',stage:'proof',browser_ms:100}));await finish(info,'taker');
 const events=info.read().events;assert.deepEqual(events.filter(e=>e.kind.startsWith('request')).map(({kind,op,port})=>({kind,op,port})),[{kind:'request_start',op:'outpoint_status',port:18345},{kind:'requestfinished',op:'outpoint_status',port:18345}]);assert.ok(events.find(e=>e.kind==='requestfinished').duration_ms>=0);assert.ok(!JSON.stringify(info.read()).includes(privateText));assert.ok(!JSON.stringify(info.read()).includes('ab'.repeat(32)));assert.ok(!JSON.stringify(info.read()).includes('/api'));
});

test('control recovery timing ignores inactive remote and funding requests',async()=>{
 const p=page(),finish=await observeControlRecoveryUI(p),info=report();let reads=0;
 const read={url:()=> 'http://127.0.0.1:18345/',postData:()=>{reads++;return '{"op":"tip"}';}};p.emit('request',read);assert.equal(reads,0);
 p.emit('console',message({kind:'click',button:'restore',browser_ms:0}));p.emit('request',{url:()=> 'https://remote.example/',postData:()=>{throw Error('must not read remote body');}});p.emit('request',{url:()=> 'http://127.0.0.1:18345/',postData:()=>'{"op":"broadcast","raw":"private transaction"}'});p.emit('console',message({kind:'dialog',stage:'proof',browser_ms:1}));p.emit('request',read);await finish(info,'maker');assert.equal(reads,0);assert.equal(info.read().events.filter(e=>e.kind.startsWith('request')).length,0);
});

test('control recovery timing bounds its recent history and removes only its listeners',async()=>{
 const p=page(),existing=()=>{};p.on('console',existing);const finish=await observeControlRecoveryUI(p),info=report();
 for(let n=0;n<600;n++)p.emit('console',message({kind:'status',state:'verifying',browser_ms:n}));await finish(info,'maker');assert.equal(info.read().events.length,512);assert.equal(info.read().dropped_events,88);assert.equal(info.read().events[0].browser_ms,88);assert.equal(info.read().events.at(-1).browser_ms,599);assert.deepEqual(p.listeners('console'),[existing]);for(const event of ['request','requestfinished','requestfailed'])assert.equal(p.listenerCount(event),0);
});

test('control recovery timing attachment failure preserves the original assertion',async()=>{
 const p=page(),finish=await observeControlRecoveryUI(p),original=Error('original proof dialog assertion'),info={annotations:[],attach:async()=>{throw Error('private filesystem detail');}};
 await assert.rejects(async()=>{try{throw original;}finally{await finish(info,'maker');}},error=>error===original);assert.deepEqual(info.annotations,[{type:'diagnostic-unavailable',description:'Control recovery timing attachment could not be saved.'}]);assert.equal(p.listenerCount('console'),0);
});

test('control recovery timing setup failure removes its observers and preserves the cause',async()=>{
 const original=Error('page closed during observer setup'),p=page(),existing=()=>{};p.on('console',existing);p.evaluate=async()=>{throw original;};await assert.rejects(observeControlRecoveryUI(p),error=>error===original);assert.deepEqual(p.listeners('console'),[existing]);for(const event of ['request','requestfinished','requestfailed'])assert.equal(p.listenerCount(event),0);
});

test('control recovery timing rejects a non-string discriminant without replacing an assertion',async()=>{
 const p=page(),finish=await observeControlRecoveryUI(p),info=report();
 const malformed={kind:{toString:null,valueOf:null},state:'verifying',browser_ms:0};
 assert.doesNotThrow(()=>p.emit('console',message(malformed)));await finish(info,'maker');assert.equal(info.read().events.length,0);assert.equal(info.read().ignored_messages,1);
});

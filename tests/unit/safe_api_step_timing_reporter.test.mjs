import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import SafeAPIStepTimingReporter from '../helpers/safe-api-step-timing-reporter.mjs';

function fixture(t){
 const directory=mkdtempSync(path.join(tmpdir(),'purity-safe-api-timing-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 return {directory,reporter:new SafeAPIStepTimingReporter({directory,root:process.cwd()}),read:(number=1)=>JSON.parse(readFileSync(path.join(directory,`case-${number}.json`),'utf8'))};
}

test('safe API timing pairs calls using only elapsed time and approved source locations',t=>{
 const {directory,reporter,read}=fixture(t),caseInfo={},result=Object.freeze({status:'passed'}),step={category:'pw:api',location:{file:path.resolve('tests/helpers/lineage-archive-history-browser.mjs'),line:78,column:94}};
 reporter.onTestBegin(caseInfo);reporter.onStepBegin(caseInfo,result,step);reporter.onStepEnd(caseInfo,result,step);assert.equal(reporter.onTestEnd(caseInfo,result),true);
 const report=read();assert.equal(report.format,'purity-safe-api-step-timing-v1');assert.equal(report.case_number,1);assert.equal(report.status,'passed');assert.equal(report.steps_started,1);assert.equal(report.steps_ended,1);assert.equal(report.dropped_events,0);
 assert.deepEqual(report.events.map(e=>e.kind),['api_begin','api_end']);assert.equal(report.events[0].step,report.events[1].step);assert.deepEqual(report.events[0].location,{file:'tests/helpers/lineage-archive-history-browser.mjs',line:78,column:94});assert.ok(report.events[1].duration_ms>=0);assert.ok(report.events[1].at_ms>=report.events[0].at_ms);assert.equal(statSync(path.join(directory,'case-1.json')).mode&0o777,0o600);
});

test('safe API timing never reads titles arguments results attachments or error material',t=>{
 const {reporter,read}=fixture(t),fail=()=>{throw Error('private-material-must-not-be-read');};
 const caseInfo=Object.freeze({get title(){return fail();},get id(){return fail();}}),result=Object.freeze({status:'timedOut',get errors(){return fail();},get attachments(){return fail();}}),step=Object.freeze({category:'pw:api',location:{file:path.resolve('tests/browser/wallet-receipt-ui.spec.mjs'),line:31,column:84},get title(){return fail();},get args(){return fail();},get result(){return fail();},get error(){return fail();}});
 reporter.onTestBegin(caseInfo);reporter.onStepBegin(caseInfo,result,step);reporter.onStepEnd(caseInfo,result,step);assert.equal(reporter.onTestEnd(caseInfo,result),true);assert.ok(!JSON.stringify(read()).includes('private-material'));assert.equal(read().status,'timedOut');
});

test('safe API timing omits arbitrary paths fields and invalid line coordinates',t=>{
 const {reporter,read}=fixture(t),caseInfo={},result={status:'passed'},privateText='private-material-must-not-be-recorded';reporter.onTestBegin(caseInfo);
 for(const location of [{file:path.resolve(`tests/helpers/${privateText}.mjs`),line:1,column:1},{file:path.resolve('tests/helpers/lineage-archive-history-browser.mjs'),line:Infinity,column:1},{file:path.resolve('tests/helpers/lineage-archive-history-browser.mjs'),line:1,column:-1},{file:{secret:privateText},line:1,column:1}]){
  const step={category:'pw:api',location,secret:privateText};reporter.onStepBegin(caseInfo,result,step);reporter.onStepEnd(caseInfo,result,step);
 }
 assert.equal(reporter.onTestEnd(caseInfo,result),true);const report=read();assert.ok(report.events.filter(e=>e.kind==='api_begin').every(e=>e.location===null));assert.ok(!JSON.stringify(report).includes(privateText));
});

test('safe API timing ignores non API steps without reading their metadata',t=>{
 const {reporter,read}=fixture(t),caseInfo={},result={status:'passed'},step={category:'expect',get location(){throw Error('must not read');},get title(){throw Error('must not read');}};
 reporter.onTestBegin(caseInfo);reporter.onStepBegin(caseInfo,result,step);reporter.onStepEnd(caseInfo,result,step);reporter.onTestEnd(caseInfo,result);assert.deepEqual(read().events,[]);assert.equal(read().steps_started,0);
});

test('safe API timing bounds recent events and reports discarded history explicitly',t=>{
 const {reporter,read}=fixture(t),caseInfo={},result={status:'passed'};reporter.onTestBegin(caseInfo);
 for(let n=0;n<5000;n++){const step={category:'pw:api'};reporter.onStepBegin(caseInfo,result,step);reporter.onStepEnd(caseInfo,result,step);}
 reporter.onTestEnd(caseInfo,result);const report=read();assert.equal(report.steps_started,5000);assert.equal(report.steps_ended,5000);assert.ok(report.events.length<=2048);assert.ok(report.dropped_events>0);assert.equal(report.events.length+report.dropped_events,10000);assert.equal(report.events.at(-1).step,5000);
});

test('safe API timing preserves pending calls and keeps test cases separate',t=>{
 const {reporter,read}=fixture(t),first={},second={},pending={category:'pw:api'};reporter.onTestBegin(first);reporter.onStepBegin(first,{status:'timedOut'},pending);reporter.onTestEnd(first,{status:'timedOut'});
 reporter.onTestBegin(second);reporter.onTestEnd(second,{status:'interrupted'});assert.equal(read(1).steps_started,1);assert.equal(read(1).steps_ended,0);assert.deepEqual(read(1).events.map(e=>e.kind),['api_begin']);assert.equal(read(2).status,'interrupted');assert.deepEqual(read(2).events,[]);
});

test('safe API timing output failure never replaces the original test exception',async t=>{
 const {directory}=fixture(t),blocked=path.join(directory,'blocked');writeFileSync(blocked,'private path detail');const reporter=new SafeAPIStepTimingReporter({directory:blocked,root:process.cwd()}),caseInfo={},original=Error('original test timeout');reporter.onTestBegin(caseInfo);
 await assert.rejects(async()=>{try{throw original;}finally{assert.equal(reporter.onTestEnd(caseInfo,Object.freeze({status:'timedOut'})),false);}},error=>error===original);
});

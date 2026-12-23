import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

function harness(parties=['maker','taker'],timeout=300000,callerRegistration=false){
 const source=readFileSync(new URL('../helpers/owned-lineage-stages.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'').replace('export function','function');
 const names=[],bodies=[],budgets=[],attachments=[],afterEach=[],afterAll=[],service={fundingCalls:['original']},title='original owned flow';let reviews=0,inject=false,substitute=false,reviewError;
 const fixture={entries:parties.map(party=>({party,data:{party,sources_closed:true,backup_bytes:[21,22],unlock_bytes:[31,32]},archive:{warm:{report:{source:party,evaluated_at_utc:'1',retained:true}}}})),pages:parties.map(()=>({isClosed:()=>true})),original:parties.length===2?{side:'SELL',initiator:'maker'}:{side:'BUY',party:parties[0],mode:'hot'},source_test_id:'original-id',funding_baseline:1,service};
 const register=(name,body)=>{names.push(name);bodies.push(body);};register.setTimeout=n=>budgets.push(n);register.afterEach=fn=>afterEach.push(fn);register.afterAll=fn=>afterAll.push(fn);
 const expect=value=>({toBe:other=>assert.equal(value,other),toEqual:other=>assert.deepEqual(value,other),toHaveLength:n=>assert.equal(value.length,n)});
 const review=async(_browser,data)=>{reviews++;if(inject)service.fundingCalls.push('unexpected');try{if(reviewError)throw reviewError;return {initial:{archive:{warm:{report:{source:substitute?'different-wallet':data.party,evaluated_at_utc:'2',retained:true}}}}};}finally{data.backup_bytes.fill(0);data.unlock_bytes.fill(0);}};
 const install=new Function('reviewPreparedLineageArchiveHistory',source+'\nreturn registerOwnedLineageStages;')(review);
 const api=callerRegistration?Object.assign(()=>{throw Error('stage declaration escaped owning spec');},register):register;
 install({test:api,registerStage:register,expect,title,fixture,timeout,parties,attachment:parties.length===2?'control-owned-lineage-history':'inventory-owned-lineage-history'});
 let prepared=false;const prepare=async()=>{if(prepared)return;for(const fn of afterEach)await fn({},{title,testId:'original-id',status:'passed'});prepared=true;};
 const raw=bodies.map(body=>()=>body({browser:{}},{attach:async(name,data)=>attachments.push({name,body:JSON.parse(data.body.toString())})}));
 return {fixture,service,names,budgets,attachments,afterEach,afterAll,prepare,raw,bodies:raw.map(body=>async()=>{await prepare();return body();}),reviews:()=>reviews,inject:()=>{inject=true;},substitute:()=>{substitute=true;},failReview:error=>{reviewError=error;}};
}

test('owned lineage stages retain legacy then v3 and bilateral original timeout',async()=>{
 const h=harness();assert.deepEqual(h.names,['original owned flow [lineage legacy]','original owned flow [lineage v3]']);for(const body of h.bodies)await body();assert.deepEqual(h.budgets,[300000,300000]);assert.equal(h.reviews(),4);
 for(const entry of h.fixture.entries){assert.deepEqual(entry.data.backup_bytes,[21,22]);assert.deepEqual(entry.data.unlock_bytes,[31,32]);}
});

test('owned inventory stages keep their unary attachment shape and 240 second budget',async()=>{
 const h=harness(['taker'],240000);for(const body of h.bodies)await body();assert.equal(h.reviews(),2);assert.deepEqual(h.budgets,[240000,240000]);
 for(const [i,a] of h.attachments.entries()){assert.equal(a.name,'inventory-owned-lineage-history');assert.equal(a.body.party,'taker');assert.equal(a.body.mode,'hot');assert.equal(a.body.proofs.length,1);assert.equal(a.body.proofs[0].carrier,['legacy','v3'][i]);assert.ok(a.body.proofs[0].initial);}
});

test('owned lineage source cleanup closes original pages before any target',async()=>{
 const h=harness(),closed=[false,false];let closes=0;h.fixture.pages=closed.map((_v,i)=>({isClosed:()=>closed[i],close:async()=>{closes++;closed[i]=true;}}));
 for(const body of h.bodies)await body();assert.deepEqual(closed,[true,true]);assert.equal(closes,2);assert.equal(h.reviews(),4);
});

test('owned lineage source close error propagates before target creation',async()=>{
 const h=harness(),error=Error('controlled source close error');h.fixture.pages=[{isClosed:()=>false,close:async()=>{throw error;}},{isClosed:()=>true}];await assert.rejects(h.bodies[0],e=>e===error);assert.equal(h.reviews(),0);
});

test('owned lineage source close callback must actually close the page',async()=>{
 const h=harness();h.fixture.pages=[{isClosed:()=>false,close:async()=>{}},{isClosed:()=>true}];await assert.rejects(h.bodies[0],assert.AssertionError);assert.equal(h.reviews(),0);
});

test('owned lineage stages reject incomplete bilateral sources before a target',async()=>{
 const h=harness();h.fixture.entries.pop();await assert.rejects(h.bodies[0],assert.AssertionError);assert.equal(h.reviews(),0);
});

test('owned lineage stages cannot run before the original source cleanup hook',async()=>{
 const h=harness();await assert.rejects(h.raw[0],assert.AssertionError);assert.equal(h.reviews(),0);
});

test('owned lineage stages reject funding drift before target creation',async()=>{
 const h=harness();await h.prepare();h.service.fundingCalls.push('unexpected');await assert.rejects(h.raw[0],assert.AssertionError);assert.equal(h.reviews(),0);
});

test('owned lineage stages reject a funding call made during carrier review',async()=>{
 const h=harness();h.inject();await assert.rejects(h.bodies[0],assert.AssertionError);assert.ok(h.reviews()>0);
});

test('owned lineage stages reject a different authenticated source report',async()=>{
 const h=harness();h.substitute();await assert.rejects(h.bodies[0],assert.AssertionError);
});

test('owned lineage attachments bind actual original identity and contain no key arrays',async()=>{
 const h=harness();for(const body of h.bodies)await body();assert.equal(h.attachments.length,2);
 for(const [i,a] of h.attachments.entries()){assert.equal(a.name,'control-owned-lineage-history');assert.equal(a.body.source_test_id,'original-id');assert.equal(a.body.source_pages_closed,true);assert.equal(a.body.side,'SELL');assert.equal(a.body.initiator,'maker');assert.equal(a.body.carrier,['legacy','v3'][i]);assert.deepEqual(a.body.proofs.map(p=>p.party),['maker','taker']);assert.ok(!JSON.stringify(a.body).includes('backup_bytes'));assert.ok(!JSON.stringify(a.body).includes('unlock_bytes'));}
});

test('owned lineage stages reject source identity or metadata replacement after cleanup',async()=>{
 for(const field of ['source_test_id','original']){const h=harness();await h.prepare();h.fixture[field]=field==='source_test_id'?'different-id':{side:'BUY',initiator:'taker'};await assert.rejects(h.raw[0],assert.AssertionError);assert.equal(h.reviews(),0);}
});

test('owned lineage review failure propagates and final cleanup wipes retained keys',async()=>{
 const h=harness(),entries=[...h.fixture.entries],error=Error('controlled carrier failure');h.failReview(error);try{await assert.rejects(h.bodies[0],e=>e===error);}finally{for(const fn of h.afterAll)await fn();}
 for(const entry of entries){assert.deepEqual(entry.data.backup_bytes,[0,0]);assert.deepEqual(entry.data.unlock_bytes,[0,0]);}assert.deepEqual(h.fixture.entries,[]);assert.deepEqual(h.fixture.pages,[]);assert.equal(h.fixture.original,undefined);assert.equal(h.fixture.service,undefined);
});

test('owned lineage stages reject unclosed authenticated data before a target',async()=>{
 const h=harness();h.fixture.entries[0].data.sources_closed=false;await assert.rejects(h.bodies[0],assert.AssertionError);assert.equal(h.reviews(),0);
});

test('owned lineage stages declare tests through the owning spec registration callback',async()=>{
 const h=harness(['maker','taker'],300000,true);assert.equal(h.names.length,2);for(const body of h.bodies)await body();assert.equal(h.reviews(),4);
});

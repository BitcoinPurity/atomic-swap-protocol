import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

function harness(){
 const text=readFileSync('tests/browser/wallet-receipt-ui.spec.mjs','utf8'),source=ts.createSourceFile('receipt.mjs',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),registration=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='registerReceiptLineageStages');assert(registration,'receipt lineage stages are not registered');
 const bodies=[],names=[],budgets=[],attachments=[],finalizers=[],service={fundingCalls:['original']},fixture={entries:['maker','taker'].map(party=>({party,data:{party,sources_closed:true,backup_bytes:[21,22],unlock_bytes:[31,32]},archive:{warm:{report:{source:party,evaluated_at_utc:'1'}}}})),pages:[{isClosed:()=>true},{isClosed:()=>true}],original:{side:'SELL',initiator:'maker'},source_test_id:'original-receipt',funding_baseline:1};let reviews=0,inject=false,substitute=false;
 const stageTest=(name,body)=>{names.push(name);bodies.push(body);};stageTest.afterAll=body=>finalizers.push(body);stageTest.setTimeout=n=>budgets.push(n);
 const expect=value=>({toHaveLength:n=>assert.equal(value.length,n),toBe:v=>assert.equal(value,v),toEqual:v=>assert.deepEqual(value,v)});
 const review=async(_browser,data)=>{reviews++;if(inject)service.fundingCalls.push('unexpected');data.backup_bytes.fill(0);data.unlock_bytes.fill(0);return {initial:{archive:{warm:{report:{source:substitute?'different-wallet':data.party,evaluated_at_utc:'2'}}}}};};
 const register=new Function('test','expect','reviewPreparedLineageArchiveHistory','service',registration.getText(source)+';return registerReceiptLineageStages;')(stageTest,expect,review,service);register('original receipt',fixture);
 const hook=source.statements.find(n=>ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.expression.getText(source)==='test.afterEach');assert(hook,'explicit receipt source cleanup is missing');const registry=new Map(),cleanup=new Function('receiptLineageSourcePages','expect','return ('+hook.expression.arguments[0].getText(source)+');')(registry,expect);let cleaned=false;
 const staged=bodies.map(body=>async()=>{if(!cleaned){cleaned=true;registry.set(fixture.source_test_id,fixture.pages);await cleanup({},{testId:fixture.source_test_id});}return body({browser:{}},{attach:async(name,data)=>attachments.push({name,body:JSON.parse(data.body.toString())})});});
 return {fixture,names,budgets,attachments,finalizers,service,bodies:staged,reviews:()=>reviews,inject:()=>{inject=true;},substitute:()=>{substitute=true;}};
}

test('receipt stages keep legacy then v3 and use independent copies of the same bilateral keys',async()=>{
 const h=harness();assert.deepEqual(h.names,['original receipt [lineage legacy]','original receipt [lineage v3]']);for(const body of h.bodies)await body();assert.deepEqual(h.budgets,[480000,480000]);assert.equal(h.reviews(),4);for(const e of h.fixture.entries){assert.deepEqual(e.data.backup_bytes,[21,22]);assert.deepEqual(e.data.unlock_bytes,[31,32]);}
});
test('receipt stages explicitly close both original pages before any carrier target',async()=>{
 const h=harness(),closed=[false,false];let closes=0;h.fixture.pages=closed.map((_v,i)=>({isClosed:()=>closed[i],close:async()=>{closes++;closed[i]=true;}}));for(const body of h.bodies)await body();assert.deepEqual(closed,[true,true]);assert.equal(closes,2);assert.equal(h.reviews(),4);
});
test('receipt stages reject an original page close error before any target',async()=>{
 const h=harness(),failure=Error('source close failed');h.fixture.pages=[{isClosed:()=>false,close:async()=>{throw failure;}},{isClosed:()=>true}];await assert.rejects(h.bodies[0],error=>error===failure);assert.equal(h.reviews(),0);
});
test('receipt stages reject a source still open after its close callback',async()=>{
 const h=harness();h.fixture.pages=[{isClosed:()=>false,close:async()=>{}},{isClosed:()=>true}];await assert.rejects(h.bodies[0],assert.AssertionError);assert.equal(h.reviews(),0);
});
test('receipt stages reject drift from the original funding baseline before target creation',async()=>{
 const h=harness();h.service.fundingCalls.push('unexpected');await assert.rejects(h.bodies[0],assert.AssertionError);assert.equal(h.reviews(),0);
});
test('receipt stages reject a funding call during carrier review',async()=>{
 const h=harness();h.inject();await assert.rejects(h.bodies[0],assert.AssertionError);assert.ok(h.reviews()>0);assert.ok(h.service.fundingCalls.length>1);
});
test('receipt stages reject a different authenticated source report',async()=>{
 const h=harness();h.substitute();await assert.rejects(h.bodies[0],assert.AssertionError);
});
test('receipt stage attachments bind the original test and both parties without key material',async()=>{
 const h=harness();for(const body of h.bodies)await body();assert.equal(h.attachments.length,2);for(const [i,a]of h.attachments.entries()){assert.equal(a.name,'receipt-owned-lineage-history');assert.equal(a.body.source_test_id,'original-receipt');assert.equal(a.body.source_pages_closed,true);assert.equal(a.body.side,'SELL');assert.equal(a.body.initiator,'maker');assert.equal(a.body.carrier,['legacy','v3'][i]);assert.deepEqual(a.body.proofs.map(p=>p.party),['maker','taker']);assert.ok(!JSON.stringify(a.body).includes('backup_bytes'));assert.ok(!JSON.stringify(a.body).includes('unlock_bytes'));}
});
test('receipt group cleanup wipes retained keys and releases archive references',async()=>{
 const h=harness(),entries=[...h.fixture.entries];for(const fn of h.finalizers)await fn();for(const e of entries){assert.deepEqual(e.data.backup_bytes,[0,0]);assert.deepEqual(e.data.unlock_bytes,[0,0]);}assert.deepEqual(h.fixture.entries,[]);assert.deepEqual(h.fixture.pages,[]);assert.equal(h.fixture.original,undefined);
});
test('receipt stages reject incomplete bilateral sources without another wallet fallback',async()=>{
 const h=harness();h.fixture.entries.pop();await assert.rejects(h.bodies[0],assert.AssertionError);assert.equal(h.reviews(),0);
});

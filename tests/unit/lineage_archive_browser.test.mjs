import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewNativeLineageFixture} from '../helpers/lineage-archive-history-browser.mjs';
test('active original lineage wallet is rejected before any target context can be created',async()=>{let contexts=0;const page={evaluate:async()=>false},browser={newContext:async()=>{contexts++;throw Error('target context created before original source was closed');}};await assert.rejects(()=>reviewNativeLineageFixture(page,browser,{},'maker','legacy','Initiator'),/original lineage source still open/);assert.equal(contexts,0);});

import * as lineageBrowser from '../helpers/lineage-archive-history-browser.mjs';
for(const entry of [
 {name:'missing source fixture',fixture:null,locked:true},
 {name:'still-open export source',fixture:{source_closed:false},locked:true},
 {name:'unlocked UI wallet',fixture:{source_closed:true},locked:false},
])test('owned lineage rejects '+entry.name+' before exporting or opening any target',async()=>{
 assert.equal(typeof lineageBrowser.reviewOwnedLineageArchiveHistory,'function');
 const previousWindow=globalThis.window,previousDocument=globalThis.document;let contexts=0;
 globalThis.window={completeOwnedArchiveFixture:entry.fixture};globalThis.document={getElementById:()=>({textContent:entry.locked?'Wallet locked':'Wallet unlocked'})};
 const page={evaluate:async(fn,arg)=>fn(arg)},browser={newContext:async()=>{contexts++;throw Error('unexpected target context');}};
 try{await assert.rejects(()=>lineageBrowser.reviewOwnedLineageArchiveHistory(page,browser,{expected:{}},'legacy'),/original owned archive source still open/);assert.equal(contexts,0);}finally{globalThis.window=previousWindow;globalThis.document=previousDocument;}
});
test('owned lineage rejects a different archive identity before decrypting or creating a target',async()=>{
 assert.equal(typeof lineageBrowser.reviewOwnedLineageArchiveHistory,'function');
 const previousWindow=globalThis.window,previousDocument=globalThis.document;let contexts=0;
 globalThis.window={completeOwnedArchiveFixture:{source_closed:true,expected:{wallet_id:'other',target_session_id:'session'}}};globalThis.document={getElementById:()=>({textContent:'Wallet locked'})};
 const page={evaluate:async(fn,arg)=>fn(arg)},browser={newContext:async()=>{contexts++;throw Error('unexpected target context');}};
 try{await assert.rejects(()=>lineageBrowser.reviewOwnedLineageArchiveHistory(page,browser,{expected:{wallet_id:'wallet',target_session_id:'session'}},'legacy'),/owned lineage archive identity mismatch/);assert.equal(contexts,0);}finally{globalThis.window=previousWindow;globalThis.document=previousDocument;}
});
test('owned lineage requires an explicit closed-source export result before any target',async()=>{
 assert.equal(typeof lineageBrowser.reviewOwnedLineageArchiveHistory,'function');let contexts=0;
 const page={evaluate:async()=>({sources_closed:false})},browser={newContext:async()=>{contexts++;throw Error('unexpected target context');}};
 await assert.rejects(()=>lineageBrowser.reviewOwnedLineageArchiveHistory(page,browser,{expected:{}},'legacy'),/original owned archive source still open/);assert.equal(contexts,0);
});

function uncreatedArchive(){
 const wallet='11'.repeat(32),session='22'.repeat(32),other='33'.repeat(32),archive='44'.repeat(32),flags={archive_authenticated:true,root_authenticated:true,recovery_only:true};
 for(const key of ['records_validated','runtime_restored','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])flags[key]=false;
 const rows=[{key:wallet+'/'+session,session_id:session,kind:'session',status:'verified'},{key:wallet+'/'+other,session_id:other,kind:'session',status:'verified'},{key:wallet+'/'+session+'/accept',session_id:session,kind:'accept',status:'verified',record_status:'signed'}],report={format:'purity-local-wallet-recovery-archive-history-v1',archive_id:archive,wallet_id:wallet,evaluated_at_utc:'10',...flags,sessions:[session,other].map(id=>({session_id:id,role:'Initiator',origin_status:null,sdk_namespace:null,sdk_status:'not-applicable',market_pending:1})),session_rows:rows,sdk_rows:[],orders:[{reserved_amount:'1'}],unreviewed_session_rows:[],orphan_session_rows:[],unreviewed_sdk_rows:[]};
 return {archive_unchanged:true,source_closed:true,expected:{archive_id:archive,wallet_id:wallet,target_session_id:session,role:'Initiator',session_ids:[session,other],session_rows:rows.map(r=>r.key),sdk_rows:[],required_families:[]},warm:{report,effects:0,signs:0,recovery_opens:0},cold:{report:{...structuredClone(report),evaluated_at_utc:'11'},effects:0,signs:0,recovery_opens:1}};
}
for(const [name,mutate]of [
 ['a different session already has an SDK row',f=>{const row={key:'55'.repeat(32),status:'verified'};f.expected.sdk_rows=[row.key];for(const mode of ['warm','cold'])f[mode].report.sdk_rows=[structuredClone(row)];}],
 ['created origin with missing SDK',f=>{for(const mode of ['warm','cold'])f[mode].report.sessions[0].origin_status='created';}],
 ['another session has an origin intent',f=>{for(const mode of ['warm','cold'])f[mode].report.sessions[1].origin_status='intent';}],
 ['another session has an SDK namespace',f=>{for(const mode of ['warm','cold'])f[mode].report.sessions[1].sdk_namespace='55'.repeat(32);}],
 ['another session reports missing SDK',f=>{for(const mode of ['warm','cold'])f[mode].report.sessions[1].sdk_status='missing';}],
 ['only the cold origin changed',f=>{f.cold.report.sessions[1].origin_status='created';}],
 ['the expected SDK inventory is nonempty',f=>{f.expected.sdk_rows=['55'.repeat(32)];}],
])test('uncreated preservation rejects '+name+' before source export or target creation',async()=>{
 const archive=uncreatedArchive();mutate(archive);let exports=0,contexts=0;const reached=new Error('source export reached'),page={evaluate:async()=>{exports++;throw reached;}},browser={newContext:async()=>{contexts++;throw Error('unexpected target');}};
 await assert.rejects(()=>lineageBrowser.reviewOwnedLineageArchiveHistory(page,browser,archive,'legacy',{preserveUncreated:true}),error=>error!==reached);assert.equal(exports,0);assert.equal(contexts,0);
});
test('uncreated preservation permits signed ACCEPT, reserved inventory and unresolved market rows while still requiring the original source',async()=>{
 const archive=uncreatedArchive();let exports=0,contexts=0;const reached=new Error('source export reached'),page={evaluate:async()=>{exports++;throw reached;}},browser={newContext:async()=>{contexts++;throw Error('unexpected target');}};
 await assert.rejects(()=>lineageBrowser.reviewOwnedLineageArchiveHistory(page,browser,archive,'legacy',{preserveUncreated:true}),error=>error===reached);assert.equal(exports,1);assert.equal(contexts,0);
});

test('preparing an owned lineage source preserves closed snapshot keys for subsequent independent carriers',async()=>{
 assert.equal(typeof lineageBrowser.prepareOwnedLineageArchiveHistory,'function');
 const data={sources_closed:true,kind:'maker',backup_bytes:[21,22],unlock_bytes:[31,32]},page={evaluate:async()=>structuredClone(data)};
 const prepared=await lineageBrowser.prepareOwnedLineageArchiveHistory(page,{expected:{}});
 assert.deepEqual(prepared,data);assert.deepEqual(data.backup_bytes,[21,22]);assert.deepEqual(data.unlock_bytes,[31,32]);
});
test('preparing an owned lineage source rejects an unclosed exported snapshot',async()=>{
 assert.equal(typeof lineageBrowser.prepareOwnedLineageArchiveHistory,'function');
 await assert.rejects(()=>lineageBrowser.prepareOwnedLineageArchiveHistory({evaluate:async()=>({sources_closed:false})},{expected:{}}),/original owned archive source still open/);
});
test('prepared lineage history rejects an unclosed source before any fresh context',async()=>{
 assert.equal(typeof lineageBrowser.reviewPreparedLineageArchiveHistory,'function');let contexts=0;
 await assert.rejects(()=>lineageBrowser.reviewPreparedLineageArchiveHistory({newContext:async()=>{contexts++;}}, {sources_closed:false},'legacy'),/original owned archive source still open/);assert.equal(contexts,0);
});
test('failed carrier setup wipes only each consumed key copy and leaves the same bilateral source reusable',async()=>{
 assert.equal(typeof lineageBrowser.reviewPreparedLineageArchiveHistory,'function');const source={sources_closed:true,backup_bytes:[21,22],unlock_bytes:[31,32]},failure=new Error('target setup failed');let contexts=0;
 for(const carrier of ['legacy','v3']){const data={...source,backup_bytes:[...source.backup_bytes],unlock_bytes:[...source.unlock_bytes]};await assert.rejects(()=>lineageBrowser.reviewPreparedLineageArchiveHistory({newContext:async()=>{contexts++;throw failure;}},data,carrier),error=>error===failure);assert.deepEqual(data.backup_bytes,[0,0]);assert.deepEqual(data.unlock_bytes,[0,0]);assert.deepEqual(source.backup_bytes,[21,22]);assert.deepEqual(source.unlock_bytes,[31,32]);}
 assert.equal(contexts,2);
});
test('prepared lineage history closes a fresh context when page setup fails and wipes consumed keys',async()=>{
 assert.equal(typeof lineageBrowser.reviewPreparedLineageArchiveHistory,'function');const data={sources_closed:true,backup_bytes:[21,22],unlock_bytes:[31,32]},failure=new Error('page setup failed');let closed=0;
 await assert.rejects(()=>lineageBrowser.reviewPreparedLineageArchiveHistory({newContext:async()=>({newPage:async()=>{throw failure;},close:async()=>{closed++;}})},data,'legacy'),error=>error===failure);assert.equal(closed,1);assert.deepEqual(data.backup_bytes,[0,0]);assert.deepEqual(data.unlock_bytes,[0,0]);
});

import {readFileSync} from 'node:fs';
import ts from 'typescript';
function stagedFundingHarness(){
 const text=readFileSync('tests/browser/funded-archive-complete-history.spec.mjs','utf8'),source=ts.createSourceFile('staged.mjs',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS),node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='registerLineageStages');assert(node);
 const bodies=[],service={fundingCalls:[]},stageTest=(_name,body)=>bodies.push(body);stageTest.afterAll=()=>{};stageTest.setTimeout=n=>assert.equal(n,180000);const check=value=>({toHaveLength:n=>assert.equal(value.length,n),toBe:expected=>assert.equal(value,expected),toEqual:expected=>assert.deepEqual(value,expected)}),fixture={entries:['maker','taker'].map(party=>({party,data:{backup_bytes:[21,22],unlock_bytes:[31,32]},archive:{warm:{report:{source:party,evaluated_at_utc:'1'}}}})),pages:[{isClosed:()=>true},{isClosed:()=>true}],original:{mode:'abort',side:'BUY',initiator:'maker'},source_test_id:'original',funding_baseline:0};let reviews=0,inject=false;
 const review=async(_browser,data)=>{reviews++;if(inject)service.fundingCalls.push('unexpected test funding call');return {initial:{archive:{warm:{report:{source:reviews%2===1?'maker':'taker',evaluated_at_utc:'2'}}}}};};
 const hooks=source.statements.filter(n=>ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.expression.getText(source)==='test.afterEach').map(n=>n.expression.arguments[0]);assert.equal(hooks.length,2);const registry=new Map(),cleanup=new Function('lineageSourcePages','expect','return ('+hooks[1].getText(source)+');')(registry,check);
 const register=new Function('test','expect','reviewPreparedLineageArchiveHistory','service',node.getText(source)+';return registerLineageStages;')(stageTest,check,review,service);register('original',fixture,180000);let pending=true;const staged=bodies.map(body=>async(...args)=>{if(pending){pending=false;registry.set(fixture.source_test_id,fixture.pages);await cleanup({},{testId:fixture.source_test_id});}return body(...args);});return {service,fixture,bodies:staged,reviews:()=>reviews,inject:()=>{inject=true;},info:{attach:async()=>{}}};
}
test('staged lineage carriers retain the original funding counter when no calls occur',async()=>{const h=stagedFundingHarness();for(const body of h.bodies)await body({browser:{}},h.info);assert.equal(h.reviews(),4);assert.equal(h.service.fundingCalls.length,0);});
test('staged lineage rejects a funding call during carrier verification',async()=>{const h=stagedFundingHarness();h.inject();await assert.rejects(()=>h.bodies[0]({browser:{}},h.info),assert.AssertionError);assert.equal(h.service.fundingCalls.length,2);});
test('staged lineage rejects drift from the original funding counter before opening carrier targets',async()=>{const h=stagedFundingHarness();h.service.fundingCalls.push('unexpected call before stage');await assert.rejects(()=>h.bodies[0]({browser:{}},h.info),assert.AssertionError);assert.equal(h.reviews(),0);});

test('staged lineage explicitly closes every owned original page before target verification',async()=>{
 const h=stagedFundingHarness(),closed=[false,false];let closes=0;h.fixture.pages=closed.map((_value,i)=>({isClosed:()=>closed[i],close:async()=>{closes++;closed[i]=true;}}));
 for(const body of h.bodies)await body({browser:{}},h.info);assert.deepEqual(closed,[true,true]);assert.equal(closes,2);assert.equal(h.reviews(),4);
});
test('staged lineage rejects original page close failure before any target verification',async()=>{
 const h=stagedFundingHarness(),failure=new Error('owned original page close failed');h.fixture.pages=[{isClosed:()=>false,close:async()=>{throw failure;}},{isClosed:()=>true}];
 await assert.rejects(()=>h.bodies[0]({browser:{}},h.info),error=>error===failure);assert.equal(h.reviews(),0);
});
test('staged lineage still rejects a page reported open after explicit close',async()=>{
 const h=stagedFundingHarness();let closes=0;h.fixture.pages=[{isClosed:()=>false,close:async()=>{closes++;}},{isClosed:()=>true}];
 await assert.rejects(()=>h.bodies[0]({browser:{}},h.info),assert.AssertionError);assert.equal(closes,1);assert.equal(h.reviews(),0);
});

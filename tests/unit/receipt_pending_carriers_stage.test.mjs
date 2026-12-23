import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source=readFileSync(new URL('../browser/wallet-receipt-ui.spec.mjs',import.meta.url),'utf8');
const title='actual receipt UI SELL/maker independent dialogs both public signatures and current pair';

function fixture(){
 const tests=new Map(),budgets=[],attachments=[],calls=[],finalizers=[],service={fundingCalls:['existing']};
 const register=(name,fn)=>tests.set(name,fn);
 Object.assign(register,{afterAll:fn=>finalizers.push(fn),beforeAll:()=>{},afterEach:()=>{},
  describe:{serial:(_,fn)=>fn()},setTimeout:n=>budgets.push(n)});
 const clean=source.replace(/^import .*;\r?$/gm,'');
 const exposed=clean.replace(' registerReceiptLineageStages(title,fixture);',
  ' remember(title,fixture,pendingReceiptSources); registerReceiptLineageStages(title,fixture);');
 let state;
 const proof=(kind,receipt_kind,length)=>({kind,receipt_kind,fresh:true,isolated:true,closed:true,exact_bytes:true,
  identity:true,no_authority:true,effects:0,rows:Array(length).fill({intent:true,authenticated:true,unreviewed:true})});
 const inspect=async(_browser,_baseURL,entry,retain)=>{
  calls.push(entry.party);
  retain({legacy:{id:entry.party},v2:{id:entry.party},review:{backupBytes:[1],unlockBytes:[2]}});
  return {intent:true,unreviewed:true,rejected:true,cold:[
   proof('archive',entry.receiptKind,1),proof('workspace',entry.receiptKind,1),
   proof('legacy',entry.receiptKind,2),proof('legacy-v2',entry.receiptKind,3),proof('v3',entry.receiptKind,2),
  ]};
 };
 const expect=value=>({toHaveLength:n=>assert.equal(value.length,n),toBe:x=>assert.equal(value,x),
  toEqual:x=>assert.deepEqual(value,x)});
 const configured=exposed.replace('let service;','let service=chainFixture;');
 new Function('test','expect','remember','inspectTerminalArchive','chainFixture',configured)(
  register,expect,(name,f,s)=>{if(name===title)state={f,s};},inspect,service);
 state.f.pages.push({isClosed:()=>true},{isClosed:()=>true});
 state.f.source_test_id='original';
 state.f.funding_baseline=service.fundingCalls.length;
 state.s.push(...[['maker','private'],['taker','public']].map(([party,receiptKind])=>({
  party,receiptKind,review:{backupBytes:[1],unlockBytes:[2]},
 })));
 return {tests,budgets,attachments,calls,finalizers,service,...state,
  info:{attach:async(name,{body})=>attachments.push({name,body:JSON.parse(body)})}};
}

test('pending receipt carrier replay is registered separately with an original budget and source binding',async()=>{
 const h=fixture();
 const stage=h.tests.get(title+' [pending receipt carriers]');
 assert.equal(typeof stage,'function');
 assert.ok(h.tests.has(title+' [lineage legacy]'));
 assert.ok(h.tests.has(title+' [lineage v3]'));
 assert.ok(h.tests.has(title+' [pending receipt v3 from v2]'));
 await stage({browser:{}},h.info);
 assert.deepEqual(h.budgets,[480000]);
 assert.deepEqual(h.calls,['maker','taker']);
 assert.deepEqual(h.attachments.map(x=>x.name),['fresh-receipt-intent-proof']);
 assert.equal(h.attachments[0].body.source_test_id,'original');
 assert.equal(h.attachments[0].body.source_pages_closed,true);
 assert.deepEqual(h.attachments[0].body.proofs.map(x=>x.cold.map(view=>view.kind)),
  Array(2).fill(['archive','workspace','legacy','legacy-v2','v3']));
});

test('pending carrier review rejects an open source page or a changed funding baseline',async()=>{
 for(const mode of ['open source','new funding']){
  const h=fixture();
  if(mode==='open source')h.f.pages[1]={isClosed:()=>false};
  else h.service.fundingCalls.push('unexpected');
  await assert.rejects(h.tests.get(title+' [pending receipt carriers]')({browser:{}},h.info),assert.AssertionError);
  assert.deepEqual(h.calls,[]);
 }
});

test('original receipt UI captures both encrypted sources without running carrier review during watch',()=>{
 const original=fixture().tests.get(title).toString();
 assert.match(original,/await captureTerminalArchive\(/);
 assert.doesNotMatch(original,/await inspectTerminalArchive\(/);
 assert.match(original,/receiptStep\(maker,'history',null,'Read authenticated'\)/);
});

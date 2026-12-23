import {reviewPreparedLineageArchiveHistory} from './lineage-archive-history-browser.mjs';

export function registerOwnedLineageStages({test,registerStage,expect,title,fixture,timeout,parties,attachment}){
 let source;
 test.afterEach(async({},info)=>{
  if(info.title!==title)return;
  expect(fixture.source_test_id).toBe(info.testId);
  for(const page of fixture.pages)if(!page.isClosed())await page.close();
  expect(fixture.pages.every(page=>page.isClosed())).toBe(true);
  if(info.status==='passed')source={test_id:info.testId,original:structuredClone(fixture.original),funding_baseline:fixture.funding_baseline,service:fixture.service,pages:[...fixture.pages],entries:fixture.entries.map(entry=>({party:entry.party,data:entry.data,report:structuredClone(entry.archive.warm.report)}))};
 });
 test.afterAll(async()=>{
  for(const entry of [...fixture.entries,...(source?.entries??[])]){entry.data.backup_bytes.fill(0);entry.data.unlock_bytes.fill(0);}
  fixture.entries.length=0;fixture.pages.length=0;fixture.original=undefined;fixture.source_test_id=undefined;fixture.funding_baseline=undefined;fixture.service=undefined;source=undefined;
 });
 for(const carrier of ['legacy','v3'])registerStage(`${title} [lineage ${carrier}]`,async({browser},info)=>{
  test.setTimeout(timeout);expect(source!==undefined).toBe(true);expect(fixture.source_test_id).toBe(source.test_id);expect(fixture.original).toEqual(source.original);
  expect(fixture.entries).toHaveLength(parties.length);expect(source.entries.map(entry=>entry.party)).toEqual(parties);expect(fixture.entries.map(entry=>entry.party)).toEqual(parties);
  expect(fixture.pages).toHaveLength(parties.length);expect(fixture.pages.every((page,i)=>page===source.pages[i]&&page.isClosed())).toBe(true);
  expect(fixture.entries.every((entry,i)=>entry.data===source.entries[i].data&&entry.data.sources_closed===true)).toBe(true);
  expect(fixture.service===source.service).toBe(true);expect(Boolean(source.service&&Array.isArray(source.service.fundingCalls))).toBe(true);expect(Number.isSafeInteger(source.funding_baseline)).toBe(true);expect(fixture.funding_baseline).toBe(source.funding_baseline);expect(source.service.fundingCalls.length).toBe(source.funding_baseline);
  const proofs=[];
  for(const entry of source.entries){
   const data={...entry.data,backup_bytes:[...entry.data.backup_bytes],unlock_bytes:[...entry.data.unlock_bytes]},proof=await reviewPreparedLineageArchiveHistory(browser,data,carrier),actual={...proof.initial.archive.warm.report},original={...entry.report};delete actual.evaluated_at_utc;delete original.evaluated_at_utc;expect(actual).toEqual(original);proofs.push({party:entry.party,evidence:[{carrier,...proof}]});
  }
  expect(source.service.fundingCalls.length).toBe(source.funding_baseline);
  await info.attach(attachment,{body:JSON.stringify({...source.original,source_test_id:source.test_id,carrier,source_pages_closed:true,proofs:parties.length===1?proofs[0].evidence:proofs}),contentType:'application/json'});
 });
}

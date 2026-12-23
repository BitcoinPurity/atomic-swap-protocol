import {test,expect} from '@playwright/test';
import {provisionMakerControl} from '../helpers/wallet-control-browser.mjs';
import {provisionMakerReject} from '../helpers/wallet-reject-browser.mjs';
import {reviewOwnedMarketArchives,reviewOriginalArchives,checkReadonly} from '../helpers/market-archive-history-browser.mjs';
import {reviewOwnedLineageArchiveHistory} from '../helpers/lineage-archive-history-browser.mjs';
import {verifyMarketArchiveHistory} from '../helpers/market-archive-history-proof.mjs';

for(const mode of ['control','reject'])for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`uncreated market ${side}/${initiator}/${mode} preserves both owned archives through legacy and v3 successors`,async({page,browser})=>{
 test.setTimeout(180000);const fixture=mode==='control'?'makerControl':'makerReject';
 if(mode==='control'){
  await provisionMakerControl(page,'ORDER_UPDATE',side,initiator);
  await page.evaluate(async()=>{const t=makerControl,relays=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'],options={approve:()=>true,clock:()=>t.context.now_utc};await t.maker.publishMakerOrder(t.pub.session_id,relays,options);await t.maker.publishOrderControl(t.pub.session_id,t.nonce,relays,options);await t.maker.publishAccept(t.child.session_id,relays,options);await t.taker.receiveTakeReplies(t.taker_pub.session_id,relays,{clock:()=>t.context.now_utc});});
 }else{
  await provisionMakerReject(page,side,initiator);
  await page.evaluate(async()=>{const t=makerReject,relays=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];await t.maker.publishReject(t.pub.session_id,t.take_id,relays,{approve:()=>true,clock:()=>t.context.now_utc});await t.taker.receiveTakeReplies(t.taker_pub.session_id,relays,{clock:()=>t.context.now_utc});});
 }
 const original=await reviewOriginalArchives(page,fixture);checkReadonly(original,side,initiator);
 if(mode==='control')expect([...new Set(original.reviews.flatMap(x=>x.records.map(y=>y.kind)))].sort()).toEqual(['order','maker-state','maker-inbox','maker-control','control-publication','publication','accept','accept-transport','take','take-transport','take-replies'].sort());
 else expect(original.reviews.flatMap(x=>x.records.map(y=>y.kind))).toEqual(expect.arrayContaining(['maker-reject','reject-transport','take-replies']));
 await test.info().attach('archive-market-review',{body:JSON.stringify(original),contentType:'application/json'});const proofs=[];
 const archives=await reviewOwnedMarketArchives(page,fixture,original.reviews,{afterReview:async(actor,archive)=>{
  if(mode==='control'&&actor.party==='maker'){
   const accepts=archive.warm.report.session_rows.filter(r=>r.kind==='accept');expect(accepts).toHaveLength(1);expect(accepts[0].record_status).toBe('signed');expect(archive.warm.report.orders.some(o=>BigInt(o.reserved_amount)>0n)).toBe(true);
  }
  const evidence=[];
  for(const carrier of ['legacy','v3']){
   const entry=await reviewOwnedLineageArchiveHistory(page,browser,archive,carrier,{preserveUncreated:true});
   expect(entry.kind).toBe('uncreated');expect(entry.initial_context_closed).toBe(true);expect(entry.initial_fresh_sdk_empty).toBe(true);expect(entry.successor_fresh_sdk_empty).toBe(true);expect(entry.initial_sdk_still_empty).toBe(true);expect(entry.successor_sdk_still_empty).toBe(true);
   for(const stage of ['initial','successor']){
    const p=entry[stage];verifyMarketArchiveHistory(p.archive);expect(p.archive.expected.archive_id).toBe(archive.expected.archive_id);expect(p.archive.expected.wallet_id).toBe(actor.id);expect(p.archive.expected.target_session_id).toBe(actor.session.session_id);
    for(const view of [p.warm.report,p.cold.report]){
     for(const source of view.source_workspaces)expect(source.history.sdk_rows).toEqual([]);
     for(const node of view.nodes){
      expect(node.migration_rows).toEqual([]);expect(node.order_groups).toEqual([]);expect(node.taker_sessions).toEqual([]);expect(node.history.sdk_rows).toEqual([]);expect(p.expected.nodes.find(n=>n.lineage_id===node.lineage_id).current_sdk_checkpoints).toEqual({});
      const fields=['parent_session_id','order_id','projection_key','projection_status','order_revision','transport_attempts','unresolved_transport_attempts','control_pending','inventory_pending'],project=row=>Object.fromEntries(fields.map(k=>[k,row[k]]));expect(node.history.orders.map(project)).toEqual(archive.warm.report.orders.map(project));
     }
    }
   }
   evidence.push({carrier,...entry});
  }
  proofs.push({party:actor.party,evidence});
 }});
 expect(proofs.map(p=>p.party)).toEqual(['maker','taker']);expect(archives.map(p=>p.party)).toEqual(['maker','taker']);
 await test.info().attach('market-whole-archive-history',{body:JSON.stringify({side,initiator,proofs:archives}),contentType:'application/json'});
 await test.info().attach('uncreated-market-lineage-history',{body:JSON.stringify({mode,side,initiator,proofs}),contentType:'application/json'});
});

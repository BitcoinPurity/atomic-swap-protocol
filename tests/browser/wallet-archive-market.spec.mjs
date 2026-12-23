import {reviewOwnedMarketArchives,reviewOriginalArchives,checkReadonly} from '../helpers/market-archive-history-browser.mjs';
import {test,expect} from '@playwright/test';
import {provisionMakerControl} from '../helpers/wallet-control-browser.mjs';
import {provisionMakerReject} from '../helpers/wallet-reject-browser.mjs';

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`archive ${side}/${initiator} authenticates original Native ORDER control ACCEPT TAKE and transport histories without the live store`,async({page})=>{
 await provisionMakerControl(page,'ORDER_UPDATE',side,initiator);
 await page.evaluate(async()=>{const t=makerControl,relays=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'],options={approve:()=>true,clock:()=>t.context.now_utc};await t.maker.publishMakerOrder(t.pub.session_id,relays,options);await t.maker.publishOrderControl(t.pub.session_id,t.nonce,relays,options);await t.maker.publishAccept(t.child.session_id,relays,options);await t.taker.receiveTakeReplies(t.taker_pub.session_id,relays,{clock:()=>t.context.now_utc});});
 const r=await reviewOriginalArchives(page,'makerControl');checkReadonly(r,side,initiator);await test.info().attach('archive-market-review',{body:JSON.stringify(r),contentType:'application/json'});expect([...new Set(r.reviews.flatMap(x=>x.records.map(y=>y.kind)))].sort()).toEqual(['order','maker-state','maker-inbox','maker-control','control-publication','publication','accept','accept-transport','take','take-transport','take-replies'].sort());
 const proofs=await reviewOwnedMarketArchives(page,'makerControl',r.reviews);await test.info().attach('market-whole-archive-history',{body:Buffer.from(JSON.stringify({side,initiator,proofs})),contentType:'application/json'});
});

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`archive ${side}/${initiator} authenticates original Native REJECT and private delivery without resolving inventory or signing`,async({page})=>{
 await provisionMakerReject(page,side,initiator);
 await page.evaluate(async()=>{const t=makerReject,relays=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];await t.maker.publishReject(t.pub.session_id,t.take_id,relays,{approve:()=>true,clock:()=>t.context.now_utc});await t.taker.receiveTakeReplies(t.taker_pub.session_id,relays,{clock:()=>t.context.now_utc});});
 const r=await reviewOriginalArchives(page,'makerReject');checkReadonly(r,side,initiator);await test.info().attach('archive-market-review',{body:JSON.stringify(r),contentType:'application/json'});expect(r.reviews.flatMap(x=>x.records.map(y=>y.kind))).toEqual(expect.arrayContaining(['maker-reject','reject-transport','take-replies']));
 const proofs=await reviewOwnedMarketArchives(page,'makerReject',r.reviews);await test.info().attach('market-whole-archive-history',{body:Buffer.from(JSON.stringify({side,initiator,proofs})),contentType:'application/json'});
});

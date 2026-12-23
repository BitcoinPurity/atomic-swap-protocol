import {provisionMakerAccept} from './wallet-accept-browser.mjs';
export async function provisionReadyPair(page,service,side='SELL',initiator='maker'){
 const f=await provisionMakerAccept(page,side,initiator),configs=service.configsFor(f.f.context.now_utc,side,initiator);
 await page.evaluate(async()=>{const t=makerAccept,urls=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];await t.maker.publishAccept(t.child.session_id,urls,{approve:()=>true,clock:()=>t.context.now_utc});await t.taker.receiveTakeReplies(t.taker_pub.session_id,urls,{clock:()=>t.context.now_utc});await t.taker.bindTakeReply(t.taker_pub.session_id,JSON.parse(t.record.accept_json).event_id,{approve:()=>true,clock:()=>t.context.now_utc});for(const [wallet,id] of [[t.maker,t.child.session_id],[t.taker,t.taker_pub.session_id]])await wallet.createSwapJournal(id,{approve:()=>true,clock:()=>t.context.now_utc});});return {f,configs};
}

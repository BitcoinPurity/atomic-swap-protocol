import {test,expect} from '@playwright/test';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';

function controls(side='SELL',party='maker',leg='first'){
 const f=fundingReviewFixture(side,party),actor=f.actor(leg),ready=f.candidates[leg].funding[leg==='first'?'initiator_ready':'participant_ready'],other=f.candidates[leg].funding[leg==='first'?'participant_ready':'initiator_ready'];
 const abort=ready=>signRiskEvent(ready,e=>{e.message_type='ABORT';e.created_at=f.now;e.payload={trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'cancelled',known_transactions:[]};},ready.author_pubkey===f.context.order.author_pubkey?1:2);
 const local=abort(ready),peer=abort(other),ack=signRiskEvent(ready,e=>{e.message_type='ABORT_ACK';e.created_at=f.now;e.payload={trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,abort_id:peer.event_id,stopped_actions:[]};},actor===f.context.order.author_pubkey?1:2);
 return {context:JSON.stringify(f.context),actor,ready:JSON.stringify(ready),local:JSON.stringify(local),peer:JSON.stringify(peer),ack:JSON.stringify(ack),now:f.now};
}
test('Chrome Native local terminal bindings verify both roles and market sides without changing money state',async({page})=>{
 const cases=[];for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])cases.push(controls(side,party,leg));
 await page.goto('/');const results=await page.evaluate(async cases=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();return cases.map(c=>[JSON.parse(wasm.validate_browser_local_abort(c.context,c.actor,c.ready,c.local,c.now)),JSON.parse(wasm.validate_browser_local_abort_ack(c.context,c.actor,c.ready,c.peer,c.ack,c.now))]);
 },cases);
 results.forEach((pair,i)=>{expect(pair[0].inner_event_id).toBe(JSON.parse(cases[i].local).event_id);expect(pair[1].abort_id).toBe(JSON.parse(cases[i].peer).event_id);for(const v of pair){expect(v.local_author_pubkey).toBe(cases[i].actor);expect(v.funds_authorized).toBe(false);expect(v.secret_exposure_authorized).toBe(false);}});
});
test('Chrome Native ACK accepts original expired history and rejects conflicting signed references or chronology',async({page})=>{
 const c=controls(),ready=JSON.parse(c.ready),actorScalar=1,peer=JSON.parse(c.peer),now=String(BigInt(ready.expires_at)+1n),ack=signRiskEvent(JSON.parse(c.ack),e=>{e.created_at=now;e.expires_at=String(BigInt(now)+300n);},actorScalar);
 const conflicts=[e=>e.payload.abort_id='ab'.repeat(32),e=>e.network_context='cd'.repeat(32),e=>e.payload.stopped_actions=['FUNDING']].map(change=>JSON.stringify(signRiskEvent(ack,change,actorScalar)));
 const earlyPeer=signRiskEvent(peer,e=>e.created_at=String(BigInt(JSON.parse(c.context).accept.created_at)-1n),2),earlyAck=signRiskEvent(ack,e=>e.payload.abort_id=earlyPeer.event_id,actorScalar);
 await page.goto('/');const result=await page.evaluate(async({c,now,ack,conflicts,earlyPeer,earlyAck})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const call=(peer,ack,at=now)=>JSON.parse(wasm.validate_browser_local_abort_ack(c.context,c.actor,c.ready,peer,ack,at));
  const accepted=call(c.peer,JSON.stringify(ack)),rejects=[];for(const [peer,raw,at] of [...conflicts.map(raw=>[c.peer,raw,now]),[JSON.stringify(earlyPeer),JSON.stringify(earlyAck),now],[c.peer,JSON.stringify(ack),ack.expires_at]]){try{call(peer,raw,at);rejects.push(false);}catch{rejects.push(true);}}
  return {accepted,rejects};
 },{c,now,ack,conflicts,earlyPeer,earlyAck});
 expect(result.accepted.abort_id).toBe(peer.event_id);expect(result.accepted.funds_authorized).toBe(false);expect(result.accepted.secret_exposure_authorized).toBe(false);expect(result.rejects).toEqual([true,true,true,true,true]);
});

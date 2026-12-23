import {fundingReviewFixture} from './funding-review.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
export function terminalFixture(side='SELL',party='maker',leg='first',now,model=false){
 const f=fundingReviewFixture(side,party,1,now),actor=f.actor(leg),ready=f.candidates[leg].funding[leg==='first'?'initiator_ready':'participant_ready'],peerReady=f.candidates[leg].funding[leg==='first'?'participant_ready':'initiator_ready'];
 const control=ready=>signRiskEvent(ready,e=>{e.message_type='ABORT';e.created_at=f.now;e.payload={trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'cancelled',known_transactions:[]};},ready.author_pubkey===f.context.order.author_pubkey?1:2);
 const own=control(ready),peer=control(peerReady),ack=signRiskEvent(ready,e=>{e.message_type='ABORT_ACK';e.created_at=f.now;e.payload={trade_id:f.context.accept.payload.trade_id,agreement_id:f.context.accept.payload.agreement_id,abort_id:peer.event_id,stopped_actions:[]};},actor===f.context.order.author_pubkey?1:2);
 return {...(model?{model:f}:{}),context:JSON.stringify(f.context),actor,ready:JSON.stringify(ready),peer_ready:JSON.stringify(peerReady),abort:JSON.stringify(own),peer_abort:JSON.stringify(peer),ack:JSON.stringify(ack),now:f.now};
}

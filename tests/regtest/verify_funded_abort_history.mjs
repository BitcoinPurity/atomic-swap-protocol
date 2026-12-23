import assert from 'node:assert/strict';

export function verifyFundedAbortHistory(claim,trade,party,state,actions) {
 assert(party===0||party===1);
 const {abort,ack}=claim,sender=party===0;
 assert.deepEqual(state[sender?'local_abort_event':'peer_abort_event'],abort);
 assert.equal(state[sender?'local_abort_event_id':'peer_abort_event_id'],abort.event_id);
 assert.deepEqual(state[sender?'peer_abort_ack_event':'local_abort_ack_event'],ack);
 assert.equal(state[sender?'peer_abort_ack_event_id':'local_abort_ack_event_id'],ack.event_id);
 const event=sender?abort:ack;
 const found=actions.filter(a=>a.trade===trade&&a.id===event.event_id);
 assert.equal(found.length,1);
 assert.equal(found[0].sent,1);
 assert.deepEqual(found[0].payload,{type:sender?'ABORT':'ABORT_ACK',event});
}

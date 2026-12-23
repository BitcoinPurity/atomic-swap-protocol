import {createRequire} from 'node:module';
import {terminalFixture} from './terminal-controls.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function peerAckFixture(side='SELL',party='maker',leg='first',now){
 const d=terminalFixture(side,party,leg,now),c=JSON.parse(d.context),own=c[c.order.author_pubkey===d.actor?'order':'take'],scalar=own===c.order?2:1,hex=n=>n.toString(16).padStart(64,'0');
 const ack=signRiskEvent(JSON.parse(d.peer_abort),e=>{e.message_type='ABORT_ACK';e.payload={trade_id:c.accept.payload.trade_id,agreement_id:c.accept.payload.agreement_id,abort_id:JSON.parse(d.abort).event_id,stopped_actions:['BROADCAST_FUNDING']};},scalar);
 const seal=nonce=>wasm.seal_event(JSON.stringify(ack),JSON.stringify(own),hex(scalar),JSON.stringify({nonce:hex(nonce),entropy:hex(nonce+1),aux:hex(nonce+2)}),d.now);
 return {...d,peer_ack:JSON.stringify(ack),outer:seal(81),copy:seal(91),private_key:hex(scalar===2?21:22)};
}

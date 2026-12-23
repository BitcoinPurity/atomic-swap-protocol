import {postReadyUnreleasedFixture,unreleasedWasm as w} from './unreleased-inventory.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
import {recoveryDigest} from './browser-recovery-approval.mjs';
import {prepareTerminalControl} from '../../web/dist/terminal-controls.js';
const key=n=>n.toString(16).padStart(64,'0');
export function unreleasedPrivateFixture(side='SELL',party='maker',now){
 const d=postReadyUnreleasedFixture(side,party,now,true),own=party==='maker'?'first':'second',peer=own==='first'?'second':'first',agreement=JSON.parse(w.validate_swap_agreement(...['order','take','accept'].map(k=>JSON.stringify(d.c[k])),JSON.stringify(d.c.asset_limits),d.now));
 d.initial.private_material.negotiation_keys={encryption_key_hex:key(21)};
 const notice=signRiskEvent(JSON.parse(d.peer_ready),e=>{e.message_type='FUNDING_NOTICE';e.payload={trade_id:d.initial.trade_id,agreement_id:d.initial.agreement_id,leg:peer,txid:'cd'.repeat(32),vout:'0',amount:d.c.accept.payload.settlement[peer].amount,script_hash:agreement[peer].script_pubkey.slice(4),ready_events:[JSON.parse(d.ready),JSON.parse(d.peer_ready)].sort((a,b)=>a.payload.sender_role==='Initiator'?-1:1)};},2);
 const inners={ready:d.peer_ready,funding_notice:JSON.stringify(notice),abort:d.peer_abort},open={ready:w.open_browser_peer_ready,funding_notice:w.open_browser_peer_funding_notice,abort:w.open_browser_peer_abort};d.messages={};
 for(const [kind,inner] of Object.entries(inners)){
  const n=31+Object.keys(d.messages).length*10,outer=w.seal_event(inner,JSON.stringify(d.c.order),key(2),JSON.stringify({nonce:key(n),entropy:key(n+1),aux:key(n+2)}),d.now),decoded=JSON.parse(open[kind](d.context,d.actor,outer,key(21),d.now));
  d.messages[kind]={inner,outer,record:{...decoded,outer_event_json:outer,first_source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'unreleased',cursor:'41:'+String(n)},received_at_utc:d.now}};
 }
 const n=new w.BrowserSwapState(d.context,d.actor);try{n.record_local_ready(d.ready,true,JSON.parse(d.ready).created_at);n.record_peer_ready(d.peer_ready,d.now);const checkpoint=JSON.parse(n.snapshot());d.initial.state=checkpoint.state;d.initial.runtime.control=checkpoint;d.initial.runtime.peer_ready_json=d.peer_ready;}finally{n.free();}
 for(const [kind,m] of Object.entries(d.messages)){
  d.initial.private_material['private_peer_'+kind]=m.record;d.initial.runtime['private_'+kind+'_sources']={[m.record.first_source.relay_url]:{subscription_id:m.record.first_source.subscription_id,cursor:m.record.first_source.cursor,inner_event_id:m.record.inner_event_id,outer_event_id:m.record.outer_event_id,observed_at_utc:d.now}};
 }
 d.initial.runtime.watch.paused=true;d.initial.runtime.watch_pause_causes=[{reason:'PEER_ABORT',leg:null,round:'0',observed_at_utc:d.now,tip_hash:null}];d.initial.state.recovery_only=true;d.initial.runtime.control.state.recovery_only=true;
 d.source=prepareTerminalControl(d.initial,w,'1','1',{inner_event_json:d.abort,now_utc:d.now}).next;d.source.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_revision:'1',source_epoch:'1',state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',d.initial)};
 d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);return d;
}

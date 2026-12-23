import {createRequire} from 'node:module';
import {terminalFixture} from './terminal-controls.mjs';
import {recoveryDigest} from './browser-recovery-approval.mjs';
import {prepareTerminalControl} from '../../web/dist/terminal-controls.js';
export const unreleasedWasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function unreleasedFixture(side='SELL',party='maker',now,model=false){
 const d=terminalFixture(side,party,party==='maker'?'first':'second',now,model),c=JSON.parse(d.context),w=unreleasedWasm,n=new w.BrowserSwapState(d.context,d.actor);let initial;
 try{const m=JSON.parse(n.snapshot());initial={trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor},runtime:{},outbox:[]};}finally{n.free();}
 const source=prepareTerminalControl(initial,w,'1','1',{inner_event_json:d.abort,now_utc:d.now}).next;
 source.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_revision:'1',source_epoch:'1',state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',initial)};
 const ledger=JSON.parse(w.prepare_browser_order_accept(w.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc),JSON.stringify(c.take),JSON.stringify(c.accept),c.now_utc)).ledger_json;
 const binding={order_revision:'1',swap_revision:'2',writer_epoch:'1',state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',source),source_digest:recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',source),nonce:'ab'.repeat(32)};
 return {...d,c,initial,source,ledger,binding};
}
export function postReadyUnreleasedFixture(side='SELL',party='maker',now,model=false){
 const d=unreleasedFixture(side,party,now,model),w=unreleasedWasm,n=new w.BrowserSwapState(d.context,d.actor);
 try{n.record_local_ready(d.ready,true,JSON.parse(d.ready).created_at);const m=JSON.parse(n.snapshot()),agreement=JSON.parse(w.validate_swap_agreement(...['order','take','accept'].map(k=>JSON.stringify(d.c[k])),JSON.stringify(d.c.asset_limits),d.c.now_utc));
  d.initial.state=m.state;d.initial.runtime={control:m,local_ready_json:d.ready,watch_pause_causes:[],watch:{format:'purity-browser-watch-v1',local_author_pubkey:d.actor,round:'0',paused:false,checked_at_utc:d.now,legs:Object.fromEntries(['first','second'].map(k=>[k,{chain_profile:agreement[k].chain_profile,script_pubkey:agreement[k].script_pubkey,birthday_height:'1',birthday_block_hash:JSON.parse(d.ready).payload.observation_start.find(x=>x.chain_profile===agreement[k].chain_profile).block_hash,last:null,known_outputs:[],known_spends:[],error:null,reorg_seen:false}]))}};
  d.initial.outbox=[{action_id:JSON.parse(d.ready).event_id+':READY',kind:'READY',payload:{inner_event_json:d.ready},acknowledged:false}];
 }finally{n.free();}
 d.source=prepareTerminalControl(d.initial,w,'1','1',{inner_event_json:d.abort,now_utc:d.now}).next;d.source.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_revision:'1',source_epoch:'1',state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',d.initial)};
 d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);return d;
}

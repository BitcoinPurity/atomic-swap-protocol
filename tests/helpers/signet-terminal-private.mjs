import canonicalize from 'canonicalize';
import {terminalRecoveryFixture,terminalWasm as w} from './signet-terminal-signature-recovery.mjs';
import {terminalRecoveryFlags} from '../../web/dist/signet-terminal-signature-recovery.js';
import {terminalPrivateFlags,terminalPrivateReserve} from '../../web/dist/signet-terminal-private.js';
export {terminalWasm} from './signet-terminal-signature-recovery.mjs';
export function terminalPrivateFixture(side='SELL',initiator='maker',party='maker',kind='ABORT'){
 const f=terminalRecoveryFixture(side,initiator,party,kind),n=Number(f.now),wallet='71'.repeat(32),trade=JSON.parse(f.raw).payload.trade_id;
 const local={...f.original,format:'purity-signet-local-swap-control-recovered-v1',status:'signed',completion_reserve:'',event_json:f.raw,event_id:JSON.parse(f.raw).event_id,signature_recovery:{original_control_json:canonicalize({...f.original,draft_json:'',prepared_json:'',completion_reserve:''}),operation_nonce:'51'.repeat(32),source_digest:'52'.repeat(32),created_at_utc:String(n+40),approved_at_utc:String(n+41),completed_at_utc:String(n+42),approval_deadline_utc:String(n+70),recovery_only_at_adoption:false,signature_time:'not_proved',prior_propagation_possible:true,source_authenticated:false,history_completeness_proved:false,...terminalRecoveryFlags},...terminalRecoveryFlags};
 const pending={format:'purity-signet-terminal-private-v1',wallet_id:wallet,trade_id:trade,message_type:kind,inner_event_id:local.event_id,recovery_operation_nonce:local.signature_recovery.operation_nonce,operation_nonce:'61'.repeat(32),source_digest:'62'.repeat(32),status:'prepared',created_at_utc:String(n+45),approved_at_utc:String(n+46),approval_deadline_utc:String(n+75),native_at_utc:null,sealed_at_utc:null,outer_event_json:null,outer_event_id:null,completion_reserve:'0'.repeat(terminalPrivateReserve(f.raw)),...terminalPrivateFlags};
 const entropy=new Uint8Array(96).fill(98);entropy.set(new Uint8Array(32).fill(97));const native_at_utc=String(n+47),context=canonicalize({...JSON.parse(f.context),now_utc:native_at_utc});
 const outer_event_json=w.seal_signet_swap_control(f.seed,f.nonce,context,f.raw,entropy),sealed={...pending,status:'sealed',native_at_utc,sealed_at_utc:String(n+48),outer_event_json,outer_event_id:JSON.parse(outer_event_json).event_id,completion_reserve:''};entropy.fill(0);
 return {...f,wallet,trade,local,pending,sealed,party,kind,now:String(n+50)};
}

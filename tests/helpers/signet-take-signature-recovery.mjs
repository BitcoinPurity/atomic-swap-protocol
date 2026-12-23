import {createRequire} from 'node:module';
import {signetAcceptRecovery} from './signet-accept-recovery.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function signetTakeRecovery(side='SELL',initiator='maker',revision='0'){
 const f=signetAcceptRecovery(side,initiator),wallet='71'.repeat(32),at='1800000002',draft={...f.takeDraft,observed_revision:revision};let controls=[];
 if(revision==='1')controls=[JSON.parse(w.sign_signet_order_control(new Uint8Array(f.seed),f.parent,f.ledger,JSON.stringify({message_type:'ORDER_UPDATE',expires_at:'1800000300'}),JSON.stringify({nonce:'41'.repeat(32),aux:'42'.repeat(32)}),f.at))];
 const controls_json=JSON.stringify(controls),draft_json=JSON.stringify(draft),prepared_json=w.prepare_signet_take(new Uint8Array(f.taker),f.takeNonce,f.order,controls_json,draft_json,f.entropy.nonce,at),event=w.sign_signet_take(new Uint8Array(f.taker),f.takeNonce,f.order,controls_json,draft_json,JSON.stringify(f.entropy),at);
 const original={format:'purity-signet-taker-take-v1',wallet_id:wallet,session_nonce:f.takeNonce,order_json:f.order,controls_json,draft_json,created_at_utc:at,approval_deadline_utc:'1800000032',prepared_json,status:'prepared',event_json:null,event_id:null,binding:null,funds_authorized:false,broadcast_authorized:false};
 return {...f,event,original,wallet,nonce:f.takeNonce};
}

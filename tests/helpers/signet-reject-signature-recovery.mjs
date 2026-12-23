import {createRequire} from 'node:module';
import {signetAcceptRecovery} from './signet-accept-recovery.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function signetRejectRecovery(side='SELL',initiator='maker',inventory='reserved'){
 const f=signetAcceptRecovery(side,initiator),at='1800000003',entropy={nonce:'51'.repeat(32),aux:'52'.repeat(32)};
 let ledger=inventory==='empty'?f.ledger:JSON.parse(w.prepare_browser_order_accept(f.ledger,f.take,f.event,f.at)).ledger_json;
 if(inventory==='closed'){const event=w.sign_signet_order_control(new Uint8Array(f.seed),f.parent,ledger,JSON.stringify({message_type:'CANCEL',expires_at:'1800000101',reason_code:'STOP'}),JSON.stringify({...entropy,nonce:'53'.repeat(32)}),'1800000002');ledger=JSON.parse(w.prepare_browser_order_control(ledger,event,'1800000002')).ledger_json;}
 const take=w.sign_signet_take(new Uint8Array(f.taker),'b2'.repeat(32),f.order,'[]',JSON.stringify(f.takeDraft),JSON.stringify({...entropy,nonce:'54'.repeat(32)}),'1800000002');
 const draft={reason_code:'MAKER_DECLINED',expires_at:'1800000101'},prepared=w.prepare_signet_reject(new Uint8Array(f.seed),f.parent,ledger,take,JSON.stringify(draft),entropy.nonce,at),event=w.sign_signet_reject(new Uint8Array(f.seed),f.parent,ledger,take,JSON.stringify(draft),JSON.stringify(entropy),at);
 return {...f,originalAccept:f.event,ledger,take,draft,prepared,event,at,entropy};
}

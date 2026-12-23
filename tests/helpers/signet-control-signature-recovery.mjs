import {createRequire} from 'node:module';
import {signetAcceptRecovery} from './signet-accept-recovery.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function signetControlRecovery(kind='ORDER_UPDATE',side='SELL',initiator='maker'){
 const f=signetAcceptRecovery(side,initiator),at='1800000002',entropy={nonce:'41'.repeat(32),aux:'42'.repeat(32)};
 const ledger=JSON.parse(w.prepare_browser_order_accept(f.ledger,f.take,f.event,f.at)).ledger_json;
 const draft={message_type:kind,expires_at:'1800000101',...(kind==='CANCEL'?{reason_code:'USER_CANCEL'}:{})};
 const prepared=w.prepare_signet_order_control(new Uint8Array(f.seed),f.parent,ledger,JSON.stringify(draft),entropy.nonce,at);
 const event=w.sign_signet_order_control(new Uint8Array(f.seed),f.parent,ledger,JSON.stringify(draft),JSON.stringify(entropy),at);
 return {...f,accept:f.event,acceptDraft:f.draft,ledger,at,entropy,draft,prepared,event};
}

import {createRequire} from 'node:module';
import {signetCancelFixture} from './signet-cancel.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function signetCancelTransportFixture(chain){
 const f=signetCancelFixture(chain==='bitcoin'?'BUY':'SELL'),j=JSON.stringify,seed=Uint8Array.from(f.seed);
 const funding=JSON.parse(f.request.funding_request_json);
 for(let i=2;i<32;i++)funding.inputs.push({...funding.inputs[1],txid:(1000+i).toString(16).padStart(64,'0'),vout:'0'});
 const context={...JSON.parse(f.request.funding_context_json),now_utc:f.request.frozen_at_utc};
 const original=JSON.parse(w.build_signet_funding_template(chain,j(context),j(funding),f.wallet.pubkey));
 const signed=JSON.parse(w.sign_signet_funding_template(seed,chain,j(context),j(funding),original.unsigned_tx_hex));
 const abort=w.sign_signet_swap_control(seed,f.nonce,j({...context,now_utc:f.request.now_utc}),j({message_type:'ABORT',phase:'FUNDING',reason_code:'USER_ABORT',known_transactions:[{leg:funding.leg,txid:signed.txid,kind:'funding'}],expires_at:String(f.at+103)}),'4b'.repeat(32),new Uint8Array(32).fill(46));
 const request={...f.request,funding_context_json:j(context),funding_request_json:j(funding),signed_funding_hex:signed.signed_tx_hex,termination:{kind:'LOCAL_ABORT',abort_event_json:abort}};
 try{const prepared=JSON.parse(w.prepare_signet_funding_cancel(seed,f.nonce,j(request)));return JSON.parse(w.sign_signet_funding_cancel(seed,f.nonce,j(request),prepared.unsigned_tx_hex));}finally{seed.fill(0);}
}

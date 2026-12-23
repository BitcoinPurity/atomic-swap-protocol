import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {signetCancelFixture} from './signet-cancel.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function fundingRecoveryFixture(side='SELL',initiator='maker',party='maker'){
 const f=signetCancelFixture(side,initiator,party),context_json=JSON.stringify({...JSON.parse(f.request.funding_context_json),now_utc:f.request.frozen_at_utc}),request_json=f.request.funding_request_json,
 template=JSON.parse(w.build_signet_funding_template(f.chain,context_json,request_json,f.wallet.pubkey)),wallet='71'.repeat(32),flags={funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false,signing_authorized:false},
 original={format:'purity-signet-wallet-funding-signing-intent-v1',wallet_id:wallet,template,context_json,request_json,locators:[],input_policy:{},peer:null,review:{model:true},approved_at_utc:f.request.frozen_at_utc,approval_deadline_utc:String(f.at+32),prepared_at_utc:f.request.frozen_at_utc,completed_at_utc:null,status:'prepared',result:null,completion_reserve:'0000',...flags},
 original_json=canonicalize(original),digest=createHash('sha256').update(canonicalize(['Purity/SignetFundingIntent/v1',wallet,original_json])).digest('hex');
 return {f,w,flags,template,wallet,original,original_json,digest,raw:f.signed.signed_tx_hex,now:String(f.at+100)};
}

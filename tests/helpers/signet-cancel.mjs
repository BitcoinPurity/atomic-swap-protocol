import {createRequire} from 'node:module';
import {signetControlFixture} from './signet-controls.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function signetCancelFixture(side='SELL',initiator='maker',party='maker'){
 const f=signetControlFixture(side,initiator),context=f.contexts[party],seed=f.seeds[party],nonce=f.nonces[party],j=JSON.stringify;
 const own=JSON.parse(w.verify_signet_swap_ownership(seed,nonce,j(context))),chain=own[own.local_leg].chain,wallet=JSON.parse(w.derive_browser_signet_wallet_public(seed))[chain];
 const watch={registered_at_utc:f.now,first:{height:'327023',block_hash:'11'.repeat(32)},second:{height:'327023',block_hash:'22'.repeat(32)}};
 const ready=Object.fromEntries(['maker','taker'].map(p=>[p,JSON.parse(w.sign_signet_local_ready(f.seeds[p],f.nonces[p],j(f.contexts[p]),j(watch),j({nonce:'4a'.repeat(32),lifetime_seconds:'600'}),new Uint8Array(32).fill(45)))]));
 const frozen=String(f.at+2),at=String(f.at+3),funding={leg:own.local_leg,inputs:[
  {txid:'61'.repeat(32),vout:'1',amount:own[own.local_leg].amount_sat,script_pubkey:wallet.script_pubkey},
  {txid:'62'.repeat(32),vout:'2',amount:'101000',script_pubkey:wallet.script_pubkey},
 ],change_script:wallet.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',initiator_ready:ready[initiator],participant_ready:ready[initiator==='maker'?'taker':'maker']};
 const frozenContext=j({...context,now_utc:frozen}),template=JSON.parse(w.build_signet_funding_template(chain,frozenContext,j(funding),wallet.pubkey));
 const signed=JSON.parse(w.sign_signet_funding_template(seed,chain,frozenContext,j(funding),template.unsigned_tx_hex));
 const abort=w.sign_signet_swap_control(seed,nonce,j({...context,now_utc:at}),j({message_type:'ABORT',phase:'FUNDING',reason_code:'USER_ABORT',known_transactions:[{leg:own.local_leg,txid:signed.txid,kind:'funding'}],expires_at:String(f.at+103)}),'4b'.repeat(32),new Uint8Array(32).fill(46));
 const request={format:'purity-signet-funding-cancel-request-v1',funding_context_json:j(context),funding_request_json:j(funding),signed_funding_hex:signed.signed_tx_hex,frozen_at_utc:frozen,now_utc:at,
  parameters:{fee_sat:'5000',local_fee_cap:'20000',min_fee_increment_sat:'1000',local_min_net_amount:'546'},termination:{kind:'LOCAL_ABORT',abort_event_json:abort}};
 return {request,seed:Array.from(seed),nonce,chain,wallet,own,funding,signed,at:f.at,peer_seed:Array.from(f.seeds[party==='maker'?'taker':'maker']),peer_nonce:f.nonces[party==='maker'?'taker':'maker']};
}

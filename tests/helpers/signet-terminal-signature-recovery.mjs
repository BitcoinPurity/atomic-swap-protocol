import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {signetControlFixture} from './signet-controls.mjs';
export const terminalWasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function terminalRecoveryFixture(side='SELL',initiator='maker',party='maker',kind='ABORT',largePeer=false){
 const f=signetControlFixture(side,initiator),w=terminalWasm,context=JSON.stringify(f.contexts[party]),other=party==='maker'?'taker':'maker';let draft=f.draft;
 if(kind==='ABORT_ACK'){const peer=w.sign_signet_swap_control(f.seeds[other],f.nonces[other],JSON.stringify(f.contexts[other]),JSON.stringify(largePeer?{...f.draft,phase:'FUNDING',known_transactions:Array.from({length:64},(_,i)=>({leg:'first',kind:'funding',txid:(i+1).toString(16).padStart(64,'0')}))}:f.draft),f.event_nonce,new Uint8Array(32).fill(41));draft={message_type:kind,peer_abort_json:peer,expires_at:f.draft.expires_at};}
 const prepared_json=canonicalize(JSON.parse(w.prepare_signet_swap_control(f.seeds[party],f.nonces[party],context,JSON.stringify(draft),f.event_nonce))),body=JSON.parse(prepared_json).body;
 const original={message_type:kind,draft_json:canonicalize(draft),prepared_json,status:'prepared',event_json:null,event_id:null,outer_event_json:null,outer_event_id:null,completed_at_utc:null,approval_deadline_utc:String(Number(f.now)+30),completion_reserve:'0'.repeat(Buffer.byteLength(canonicalize(body))*3+8192)};
 const raw=w.sign_signet_swap_control(f.seeds[party],f.nonces[party],context,original.draft_json,f.event_nonce,new Uint8Array(32).fill(41));
 return {...f,seed:f.seeds[party],nonce:f.nonces[party],context,original,raw};
}

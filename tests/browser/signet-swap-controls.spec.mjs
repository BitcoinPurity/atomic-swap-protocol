import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetControlFixture} from '../helpers/signet-controls.mjs';
const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.setTimeout(60000);
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet Native ABORT/ACK ${side}/${initiator} preserves exact bytes in browser and cannot authorize funds`,async({page})=>{
 const f=signetControlFixture(side,initiator);await loadTradingPage(page);
 const expected=Object.fromEntries(['maker','taker'].map(p=>[p,native.sign_signet_swap_control(f.seeds[p],f.nonces[p],JSON.stringify(f.contexts[p]),JSON.stringify(f.draft),f.event_nonce,new Uint8Array(32).fill(41))]));
 const out=await page.evaluate(async({f})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();if(typeof w.prepare_signet_swap_control!=='function')throw Error('missing Signet Native control');
  const results=[];for(const party of ['maker','taker']){
   const peer=party==='maker'?'taker':'maker',seed=Uint8Array.from(Object.values(f.seeds[party])),other=Uint8Array.from(Object.values(f.seeds[peer])),c=JSON.stringify(f.contexts[party]),cp=JSON.stringify(f.contexts[peer]);
   const prepared=JSON.parse(w.prepare_signet_swap_control(seed,f.nonces[party],c,JSON.stringify(f.draft),f.event_nonce));
   const inner=w.sign_signet_swap_control(seed,f.nonces[party],c,JSON.stringify(f.draft),f.event_nonce,new Uint8Array(32).fill(41));
   const outer=w.seal_signet_swap_control(seed,f.nonces[party],c,inner,new Uint8Array(96).fill(42)),received=JSON.parse(w.inspect_signet_peer_swap_control(other,f.nonces[peer],cp,outer));
   const draft={message_type:'ABORT_ACK',peer_abort_json:received.inner_event_json,expires_at:f.draft.expires_at},ack=w.sign_signet_swap_control(other,f.nonces[peer],cp,JSON.stringify(draft),f.event_nonce,new Uint8Array(32).fill(43));
   const ackOuter=w.seal_signet_swap_control(other,f.nonces[peer],cp,ack,new Uint8Array(96).fill(44)),reply=JSON.parse(w.inspect_signet_peer_swap_control(seed,f.nonces[party],c,ackOuter));
   const changed=JSON.parse(inner);changed.payload.reason_code='OTHER';let rejects=false;try{w.verify_signet_swap_control(other,f.nonces[peer],cp,JSON.stringify(changed),false);}catch{rejects=true;}
   const watch=JSON.stringify({registered_at_utc:f.now,first:{height:'327023',block_hash:'11'.repeat(32)},second:{height:'327023',block_hash:'22'.repeat(32)}}),options=JSON.stringify({nonce:'51'.repeat(32),lifetime_seconds:'100'});
   const ready=w.sign_signet_local_ready(seed,f.nonces[party],c,watch,options,new Uint8Array(32).fill(45)),readyOuter=w.seal_signet_local_ready(seed,f.nonces[party],c,watch,ready,new Uint8Array(96).fill(46));
   const ignored=w.inspect_signet_peer_swap_control(other,f.nonces[peer],cp,readyOuter);
   const referenced=JSON.parse(w.verify_signet_swap_control_ack(seed,f.nonces[party],c,inner,reply.inner_event_json,false));
   results.push({party,prepared,inner,referenced,received:received.inner_event_json,reply,ack:JSON.parse(ack),rejects,ignored});seed.fill(0);other.fill(0);
  }return results;
 },{f});
 for(const r of out){expect(r.inner).toBe(expected[r.party]);expect(r.received).toBe(r.inner);expect(r.ack.payload.abort_id).toBe(JSON.parse(r.inner).event_id);expect(r.ack.payload.stopped_actions).toEqual([]);expect(r.reply.inner_event_id).toBe(r.ack.event_id);expect(r.reply.abort_reference_authenticated).toBe(false);expect(r.referenced.abort_reference_authenticated).toBe(true);expect(r.rejects).toBe(true);expect(r.ignored).toBe('null');for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized']){expect(r.prepared[k]).toBe(false);expect(r.reply[k]).toBe(false);}}
});

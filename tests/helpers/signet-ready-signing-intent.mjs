import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {signetControlFixture} from './signet-controls.mjs';
export const readyWasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function readyIntentFixture(side='SELL',initiator='maker',party='maker',demoWindow=false){
 return readyIntentFor(signetControlFixture(side,initiator,1800000000,demoWindow),party);
}
export function archivedReadyIntentFixture(cases,c){
 const peers=cases.filter(row=>row.side===c.side&&row.initiator===c.initiator);
 const seeds=Object.fromEntries(peers.map(row=>[row.party,Uint8Array.from(Buffer.from(row.seed_hex,'hex'))]));
 const nonces=Object.fromEntries(peers.map(row=>[row.party,row.session_nonce]));
 const contexts=Object.fromEntries(peers.map(row=>[row.party,JSON.parse(row.context_json)]));
 return readyIntentFor({seeds,nonces,contexts,now:contexts[c.party].now_utc},c.party);
}
function readyIntentFor(f,party){
 const seed=f.seeds[party],nonce=f.nonces[party],context_json=canonicalize(f.contexts[party]),ownership=JSON.parse(readyWasm.verify_signet_swap_ownership(seed,nonce,context_json));
 const watch={format:'purity-signet-swap-watch-v1',wallet_id:'71'.repeat(32),ownership,registered_at_utc:f.now,first:{height:'327030',block_hash:'11'.repeat(32)},second:{height:'327030',block_hash:'22'.repeat(32)},funds_authorized:false,signing_authorized:false,broadcast_authorized:false};
 const watch_json=canonicalize({registered_at_utc:watch.registered_at_utc,first:watch.first,second:watch.second}),options_json=canonicalize({nonce:'81'.repeat(32),lifetime_seconds:'120'});
 return {...f,seed,nonce,context_json,watch,watch_json,options_json,wallet:watch.wallet_id,source:'82'.repeat(32),deadline:String(Number(f.now)+30),now:String(Number(f.now)+1)};
}

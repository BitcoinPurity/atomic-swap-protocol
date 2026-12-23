import test from 'node:test';
import assert from 'node:assert/strict';
import {environment as funded} from '../helpers/browser-funding-runtime.mjs';
import {environment,fees,wasm} from '../helpers/initiator-reader.mjs';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {prepareInitiatorRedeem} from '../../web/dist/initiator-redeem.js';
const key=n=>n.toString(16).padStart(64,'0');
test('Initiator public-secret candidates are retained on the second chain without new IO or state changes',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const e=funded(side,party,'first'),w=e.watcher(),stop=new AbortController();await w.run(async()=>{await e.stage(w);stop.abort();},stop.signal);
  const p=environment(side,party),x=p.x,s=e.saved(),own=JSON.parse(x.context)[party==='maker'?'order':'take'];
  const outer=wasm.seal_event(JSON.stringify(x.notice),JSON.stringify(own),key(party==='maker'?2:1),JSON.stringify({nonce:key(91),entropy:key(92),aux:key(93)}),x.f.now),decoded=JSON.parse(wasm.open_browser_peer_funding_notice(x.context,x.actor,outer,key(party==='maker'?21:22),x.f.now));
  s.private_material.private_peer_funding_notice={...decoded,outer_event_json:outer,first_source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'s',cursor:'42:1'},received_at_utc:x.f.now};
  s.private_material.observed_mempool_preimage=x.knowledge;s.runtime.public_mempool_preimage_observed=true;
  const n=wasm.BrowserSwapState.recover(x.context,x.actor,JSON.stringify(s.runtime.control));try{n.record_mempool_preimage(x.raw,x.at,JSON.stringify(x.knowledge));s.runtime.control=JSON.parse(n.snapshot());s.state=s.runtime.control.state;}finally{n.free();}
  const candidate=(await prepareInitiatorRedeem(s,'20','1',wasm,{backend:p.backend,parameters_json:JSON.stringify(x.parameters),creation_height:'102',fee_policy:fees,clock:()=>x.f.now,approve:()=>true,signer:r=>x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json})},async()=>{})).candidate;
  s.private_material.initiator_redeems=[candidate];const writer={...e.writer,read:async()=>({revision:'21',snapshot:structuredClone(s)})},before=structuredClone(s),calls=e.calls.length,c=await new BrowserSwapWatcher(writer,x.context,x.actor,wasm,e.readers,{clock:()=>x.f.now}).getRecoveryCandidateCatalogue();
  assert.deepEqual(c.first.candidates.map(v=>v.kind),['BROADCAST_FUNDING']);assert.deepEqual(c.second.candidates.map(v=>v.kind),['BROADCAST_REDEEM']);assert.equal(c.second.candidates[0].raw_hex,candidate.record.signed_tx_hex);assert.equal(c.secret_exposure_authorized,false);assert.equal(e.calls.length,calls);assert.deepEqual(s,before);
  const repeated=(await prepareInitiatorRedeem(s,'21','1',wasm,{backend:p.backend,parameters_json:JSON.stringify(x.parameters),creation_height:'102',fee_policy:fees,clock:()=>x.f.now,approve:()=>true,signer:r=>x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json})},async()=>{})).candidate;
  assert.equal(repeated.record.signed_tx_hex,candidate.record.signed_tx_hex);s.private_material.initiator_redeems.push(repeated);
  const again={...writer,read:async()=>({revision:'22',snapshot:structuredClone(s)})},dedup=await new BrowserSwapWatcher(again,x.context,x.actor,wasm,e.readers,{clock:()=>x.f.now}).getRecoveryCandidateCatalogue();assert.equal(dedup.second.candidates.length,1);
  s.private_material.initiator_redeems[1].record.signed_tx_hex='00';await assert.rejects(new BrowserSwapWatcher(again,x.context,x.actor,wasm,e.readers,{clock:()=>x.f.now}).getRecoveryCandidateCatalogue());assert.equal(e.calls.length,calls);

 }
});

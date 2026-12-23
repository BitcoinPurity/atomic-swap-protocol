import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserMakerOrderJournal as M} from '../../web/dist/order-journal.js';
import {encodeNegotiationStorage} from '../../web/dist/negotiation-transport.js';
import {riskFixture} from '../helpers/reveal-risk.mjs';
import {half} from '../helpers/order-ledger.mjs';

const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),wallet='41'.repeat(32),parent='42'.repeat(32),enc=new TextEncoder(),hex=b=>Buffer.from(b).toString('hex');
async function fixture(side,party){
 const c=riskFixture(side,party).context,a=half(c),b=half(c,'93',3),id=c.order.event_id,empty=w.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc),accept=(s,v)=>JSON.parse(w.prepare_browser_order_accept(s,JSON.stringify(v.take),JSON.stringify(v.accept),c.now_utc)).ledger_json,ledger=accept(accept(empty,a),b),snapshot=v=>{const state=new w.BrowserSwapState(JSON.stringify(v),v.order.author_pubkey);try{const meta=JSON.parse(state.snapshot());return {trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:JSON.stringify(v),local_author_pubkey:v.order.author_pubkey},runtime:{},outbox:[]};}finally{state.free();}},first=snapshot(a),second=snapshot(b),key=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(19),'AES-GCM',false,['encrypt','decrypt']),iv=crypto.getRandomValues(new Uint8Array(12)),projection={format:'purity-browser-order-journal-v1',id,revision:'2',iv:hex(iv),ciphertext:hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(JSON.stringify(['Purity/BrowserWalletOrderProjection/v1',wallet,parent,id,'2']))},key,enc.encode(encodeNegotiationStorage({document_json:ledger,attempts:[]}))))};
 return {first,second,ledger:(before=first,after=first)=>M.inspectWalletLedgerPair(wallet,parent,id,ledger,before,after,w,{clock:()=>c.now_utc}),project:s=>M.inspectWalletProjectionPair(wallet,parent,id,key,projection,projection,s,w,{clock:()=>c.now_utc})};
}
for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
 test(`ledger pair ${side}/${party} binds both snapshot identifiers to the actual signed ACCEPT`,async()=>{
  const f=await fixture(side,party);assert.equal((await f.ledger()).swap_pair_matches,true);assert.equal((await f.ledger(f.second,f.second)).swap_pair_matches,true);
  for(const change of [{trade_id:'ff'.repeat(32)},{agreement_id:'ee'.repeat(32)},{trade_id:f.second.trade_id,agreement_id:f.second.agreement_id}]){const forged={...f.first,...change};await assert.rejects(f.ledger(forged,forged));}
 });
 test(`projection pair ${side}/${party} rejects relabelled valid fill contexts without granting authority`,async()=>{
  const f=await fixture(side,party);for(const snapshot of [f.first,f.second]){const r=await f.project(snapshot);assert.equal(r.swap_pair_matches,true);assert.equal(r.funds_authorized||r.signing_authorized||r.inventory_release_authorized||r.recovery_reactivated,false);}
  for(const change of [{trade_id:'ff'.repeat(32)},{agreement_id:'ee'.repeat(32)},{trade_id:f.second.trade_id,agreement_id:f.second.agreement_id}])await assert.rejects(f.project({...f.first,...change}));
 });
 test(`ledger continuation ${side}/${party} cannot switch to a different valid trade in the same partial-fill ledger`,async()=>{
  const f=await fixture(side,party);assert.notEqual(f.first.trade_id,f.second.trade_id);assert.notEqual(f.first.agreement_id,f.second.agreement_id);await assert.rejects(f.ledger(f.first,f.second));await assert.rejects(f.ledger(f.second,f.first));const equivalent=structuredClone(f.first);equivalent.private_material.signed_context_json=JSON.stringify(JSON.parse(equivalent.private_material.signed_context_json),null,2);assert.equal((await f.ledger(f.first,equivalent)).swap_pair_matches,true);
 });
}

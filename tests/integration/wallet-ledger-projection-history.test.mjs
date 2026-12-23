import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {BrowserMakerOrderJournal as M} from '../../web/dist/order-journal.js';
import {riskFixture} from '../helpers/reveal-risk.mjs';
import {half} from '../helpers/order-ledger.mjs';
import {encodeNegotiationStorage} from '../../web/dist/negotiation-transport.js';

const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const wallet='41'.repeat(32),parent='42'.repeat(32),enc=new TextEncoder();
async function fixture(side='SELL',party='maker'){
 assert.equal(typeof M.inspectWalletLedgerProjectionHistory,'function');
 const c=riskFixture(side,party).context,a=half(c),b=half(c,'93',3),empty=w.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc);
 const accept=(ledger,v)=>JSON.parse(w.prepare_browser_order_accept(ledger,JSON.stringify(v.take),JSON.stringify(v.accept),c.now_utc)).ledger_json;
 const one=accept(empty,a),two=accept(one,b),key=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(19),'AES-GCM',false,['encrypt','decrypt']);
 const seal=async(ledger=two,revision='2',attempts=[])=>{const iv=crypto.getRandomValues(new Uint8Array(12)),hex=v=>Buffer.from(v).toString('hex');return {format:'purity-browser-order-journal-v1',id:c.order.event_id,revision,iv:hex(iv),ciphertext:hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(JSON.stringify(['Purity/BrowserWalletOrderProjection/v1',wallet,parent,c.order.event_id,revision]))},key,enc.encode(encodeNegotiationStorage({document_json:ledger,attempts}))))};};
 return {c,a,one,two,empty,key,seal,invoke:(ledger,record,options={clock:()=>c.now_utc})=>M.inspectWalletLedgerProjectionHistory(wallet,parent,c.order.event_id,key,ledger,record,w,options)};
}
async function pure(action){
 const saved=new Map(['indexedDB','navigator'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 const deny=()=>{throw Error('history proof cannot use a store or lease');};
 Object.defineProperties(globalThis,{indexedDB:{value:{open:deny},configurable:true},navigator:{value:{locks:{request:deny}},configurable:true}});
 try{return await action();}finally{for(const [k,d]of saved)if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}
}
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`pure ${side}/${party} ledger to projection retains partial Accept prefix without creating storage`,async()=>{
 const f=await fixture(side,party),projection=await f.seal(),r=await pure(()=>f.invoke(f.one,projection));
 assert.equal(r.source_ledger_digest,createHash('sha256').update(canonicalize(['Purity/WalletRecoveryLedger/v1',wallet,parent,f.c.order.event_id,f.one])).digest('hex'));
 assert.equal(r.order_revision,'2');assert.equal(r.entries,2);assert.equal(r.ledger_history_retained,true);
 for(const field of ['source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])assert.equal(r[field],false);
 assert.ok(!/document_json|ledger_json|ciphertext|snapshot|key_hex/.test(JSON.stringify(r)));
 assert.equal((await f.invoke(f.two,projection)).entries,2);
});
test('pure ledger to projection rejects a valid missing Accept prefix, wrong route, bad ciphertext and oversized input',async()=>{
 const f=await fixture(),one=await f.seal(f.one),empty=await f.seal(f.empty),two=await f.seal();
 for(const [ledger,p]of [[f.two,one],[f.one,empty],[f.one,{...two,ciphertext:'00'.repeat(16)}],['{}',two],['x'.repeat(1048577),two]])await assert.rejects(pure(()=>f.invoke(ledger,p)));
 await assert.rejects(M.inspectWalletLedgerProjectionHistory(wallet,parent,'ff'.repeat(32),f.key,f.one,two,w,{clock:()=>f.c.now_utc}));
});
test('pure ledger proof captures projection clock and guard before await and rejects cancellation or UTC rewind',async()=>{
 const f=await fixture(),projection=await f.seal(),options={clock:()=>f.c.now_utc},pending=f.invoke(f.one,projection,options);
 projection.ciphertext='00'.repeat(16);options.clock=()=>{throw Error('replaced clock');};
 assert.equal((await pending).ledger_history_retained,true);
 const original=await f.seal();let checks=0;await assert.rejects(f.invoke(f.one,original,{clock:()=>f.c.now_utc,check:()=>{if(++checks===2)throw Error('cancelled');}}));
 let clocks=0;await assert.rejects(f.invoke(f.one,original,{clock:()=>String(BigInt(f.c.now_utc)-(clocks++?1n:0n))}));
});
test('standalone projection history retains Native ledger and transport history without a swap snapshot',async()=>{const f=await fixture(),one=await f.seal(f.one,'1'),two=await f.seal(f.two,'2');assert.equal(typeof M.inspectWalletProjectionHistory,'function');const r=await pure(()=>M.inspectWalletProjectionHistory(wallet,parent,f.c.order.event_id,f.key,one,two,w,{clock:()=>f.c.now_utc}));assert.equal(r.order_history_authenticated,true);assert.equal(r.order_revision,'2');assert.equal(r.entries,2);assert.equal(r.funds_authorized,false);await assert.rejects(M.inspectWalletProjectionHistory(wallet,parent,f.c.order.event_id,f.key,two,await f.seal(f.empty,'3'),w,{clock:()=>f.c.now_utc}));await assert.rejects(M.inspectWalletProjectionHistory(wallet,parent,f.c.order.event_id,f.key,two,one,w,{clock:()=>f.c.now_utc}));});

for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`projection obligation metadata ${side}/${party} distinguishes unknown delivery from positive and negative ACK`,async()=>{
 const f=await fixture(side,party),v=f.a,ctx=JSON.stringify({order_json:JSON.stringify(v.order),take_json:JSON.stringify(v.take),asset_limits_json:JSON.stringify(v.asset_limits),local_author_pubkey:v.order.author_pubkey}),attempts=[];
 for(const [i,kind]of ['not-delivered','unknown','accepted','rejected'].entries()){
  const token=(0xb1+i).toString(16),outer=w.seal_browser_order_message(ctx,JSON.stringify(v.accept),'01'.padStart(64,'0'),JSON.stringify({nonce:token.repeat(32),entropy:'ac'.repeat(32),aux:'ad'.repeat(32)}),f.c.now_utc),meta=JSON.parse(w.validate_browser_negotiation_attempt(ctx,JSON.stringify(v.accept),outer,f.c.now_utc));
  attempts.push({action_id:meta.action_id,request_id:meta.request_id,relay_url:'ws://127.0.0.1:18877/ws',outer_json:outer,started_at_utc:f.c.now_utc,delivery:kind==='not-delivered'?null:{ack_json:kind==='unknown'?null:JSON.stringify({type:'ACK',request_id:meta.request_id,event_id:meta.event_id,accepted:kind==='accepted',code:'Stored'}),observed_at_utc:f.c.now_utc}});
 }
 const record=await f.seal(f.two,'3',attempts),r=await pure(()=>f.invoke(f.one,record,{clock:()=>f.c.now_utc,include_obligations:true}));assert.equal(r.transport_attempts,4);assert.equal(r.unresolved_transport_attempts,2);const legacy=await pure(()=>f.invoke(f.one,record));assert.equal('transport_attempts'in legacy,false);assert.equal('unresolved_transport_attempts'in legacy,false);assert.equal(r.ledger_history_retained,true);assert.equal(r.funds_authorized,false);assert.equal(r.recovery_reactivated,false);assert.ok(!/document_json|outer_json|payload|ciphertext|key_hex/.test(JSON.stringify(r)));
});

test('projection obligation opt-in is captured before await and non-boolean flags are rejected',async()=>{
 const f=await fixture(),record=await f.seal(),options={clock:()=>f.c.now_utc,include_obligations:true},pending=f.invoke(f.one,record,options);options.include_obligations=false;assert.equal((await pending).transport_attempts,0);
 const legacyOptions={clock:()=>f.c.now_utc,include_obligations:false},legacy=f.invoke(f.one,record,legacyOptions);legacyOptions.include_obligations=true;assert.equal('transport_attempts'in await legacy,false);
 for(const value of ['true',1,null,{}])await assert.rejects(pure(()=>f.invoke(f.one,record,{clock:()=>f.c.now_utc,include_obligations:value})));
});

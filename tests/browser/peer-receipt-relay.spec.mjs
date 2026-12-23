import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {publish as publishNostr} from '../helpers/nostr.mjs';
import {peerReceiptFixture,receiptIntakeWasm} from '../helpers/peer-receipt-proposal.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
async function publish(url,raw){if(!await publishNostr(url,JSON.parse(raw)))throw Error('fixture relay rejected');}
let index=0;for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`Chrome explicit receipt mailbox ${side}/${party}/${leg} merges two actual relays without changing funds`,async({page})=>{
 const i=index++,d=peerReceiptFixture(side,party,leg,String(Math.floor(Date.now()/1000)-1)),outer=d.seal(JSON.parse(d.proposal),700+i*20),copy=d.seal(JSON.parse(d.proposal),710+i*20);
 await publish('ws://127.0.0.1:18877/ws',outer);await publish('ws://127.0.0.1:18878/ws',copy);await page.exposeFunction('receiptChainQuery',(q,n)=>recoveryIndex(receiptIntakeWasm,d.model.legs[n],d.now,[],q));await page.goto('/');
 const r=await page.evaluate(async data=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher:W}=await import('/dist/watcher.js'),native=new w.BrowserSwapState(data.context,data.actor),meta=JSON.parse(native.snapshot());native.free();
  const j=await J.create(data.namespace,new Uint8Array(32).fill(43),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:data.snapshot.private_material,runtime:{},outbox:[]},w);
  try{return await j.withWriter(async writer=>{const readers=Object.fromEntries(Object.entries(data.configs).map(([n,c])=>[n,new B(c,w,async(_url,o)=>new Response(JSON.stringify(await window.receiptChainQuery(JSON.parse(o.body),n)),{headers:{'content-type':'application/json'}}),()=>data.now)])),watch=new W(writer,data.context,data.actor,w,readers,{interval_ms:1,clock:()=>data.now}),stop=new AbortController();let a,b,disabled,before,after;
   await watch.run(async()=>{await watch.queueLocalReady(data.ready);before=await writer.read();disabled=await watch.pollPrivateControl(data.key,'ws://127.0.0.1:18877/ws',{timeout_ms:2000});if((await writer.read()).snapshot.private_material.peer_receipt_proposals!==undefined)throw Error('implicit receipt intake enabled');a=await watch.pollPrivateReceiptProposals(data.key,'ws://127.0.0.1:18877/ws',{timeout_ms:2000});b=await watch.pollPrivateReceiptProposals(data.key,'ws://127.0.0.1:18878/ws',{timeout_ms:2000});after=await writer.read();stop.abort();},stop.signal);
   return {a,b,disabled,before:before.snapshot,after:after.snapshot};
  });}finally{j.close();}
 },{context:d.context,actor:d.actor,ready:d.ready,now:d.now,key:d.private_key,snapshot:d.snapshot,namespace:(190+i).toString(16).repeat(32),configs:Object.fromEntries(['first','second'].map(n=>[n,readerConfig(d.model.legs[n])]))});
 expect(r.disabled.changed).toBe(0);expect(r.a.snapshot_complete).toBe(true);expect(r.a.changed).toBe(1);expect(r.b.changed).toBe(0);expect(r.after.private_material.peer_receipt_proposals).toHaveLength(1);expect(r.after.state).toEqual(r.before.state);expect(r.after.outbox).toEqual(r.before.outbox);expect(r.after.runtime.watch).toEqual(r.before.runtime.watch);expect(Object.keys(r.after.runtime.receipt_proposal_sources)).toHaveLength(2);
});

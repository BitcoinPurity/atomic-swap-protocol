import test from 'node:test';
import assert from 'node:assert/strict';
import {localReceiptTransport,w} from '../helpers/local-receipt-transport.mjs';
import {unwrap} from '../helpers/nostr.mjs';
const hex=n=>n.toString(16).padStart(64,'0');
async function environment(mode='accepted'){
 const d=await localReceiptTransport();let granted=true,sockets=0,frames=[],failAttempt=false,failDelivery=false,currentMode=mode;
 const writer={...d.e.writer,checkReceiptSendPermission:async(id,now)=>{const r=await d.e.writer.read();return w.validate_browser_receipt_send_permission(JSON.stringify(r.snapshot),r.revision,'1',id,now);},stageReceiptSendAttempt:async o=>{if(failAttempt)throw Error('attempt storage failed');const r=await d.e.writer.read();await d.e.writer.commit(r.revision,JSON.parse(w.prepare_browser_receipt_send_attempt(JSON.stringify(r.snapshot),r.revision,'1',JSON.stringify({action_id:o.action_id,relay_urls:o.relay_urls,outer_json:o.outer_json,started_at_utc:o.started_at_utc}),o.now_utc)));o.check?.();},stageReceiptSendDelivery:async o=>{if(failDelivery)throw Error('delivery storage failed');o.check?.();const r=await d.e.writer.read();await d.e.writer.commit(r.revision,JSON.parse(w.prepare_browser_receipt_send_delivery(JSON.stringify(r.snapshot),r.revision,'1',JSON.stringify({action_id:o.action_id,request_id:o.request_id,relay_url:o.relay_url,status:o.status,code:o.code,ack_json:o.ack_json}),o.now_utc)));}};
 class Socket{
  extensions='permessage-deflate; client_no_context_takeover';constructor(url){sockets++;this.url=url;queueMicrotask(()=>this.onopen?.());}
  send(raw){const [,event]=JSON.parse(raw);frames.push(unwrap(event));if(currentMode==='withdraw')granted=false;const ok=['OK',currentMode==='forged'?hex(42):event.id,currentMode!=='rejected',currentMode==='rejected'?'blocked: policy':''];queueMicrotask(()=>currentMode==='unknown'?this.onerror?.():this.onmessage?.({data:JSON.stringify(ok)}));}
  close(){}
 }
 return {d,writer,Socket,grant:()=>granted,withdraw:()=>granted=false,sockets:()=>sockets,frames,mode:v=>currentMode=v,failAttempt:()=>failAttempt=true,failDelivery:()=>failDelivery=true};
}
test('browser receipt publisher sends the exact latest event once per relay with one shared ciphertext and matching persisted ACKs',async()=>{
 const {BrowserReceiptProposalPublisher:P}=await import('../../web/dist/receipt-publisher.js'),e=await environment(),old=globalThis.WebSocket;globalThis.WebSocket=e.Socket;
 try{const p=new P(e.writer,w,{clock:()=>e.d.e.f.now}),urls=e.d.attempt.relay_urls,r=await p.publish(e.d.attempt.action_id,hex(e.d.number),urls,{send_receipt_proposals:e.grant});assert.deepEqual(r.map(x=>x.status),['accepted','accepted']);assert.deepEqual(e.frames[0],e.frames[1]);const s=(await e.writer.read()).snapshot;assert.equal(s.private_material.receipt_send_attempts.length,1);assert.equal(s.private_material.receipt_send_deliveries.length,2);assert.equal(s.outbox.at(-1).acknowledged,true);const count=e.sockets();await p.publish(e.d.attempt.action_id,hex(e.d.number),urls,{send_receipt_proposals:e.grant});assert.equal(e.sockets(),count);assert.deepEqual(s.private_material.local_receipt_proposals,e.d.saved.snapshot.private_material.local_receipt_proposals);}finally{globalThis.WebSocket=old;}
});
test('browser receipt send defaults off and handles rejection uncertainty forged ACK revocation and storage failures without renewing or activating',async()=>{
 const {BrowserReceiptProposalPublisher:P}=await import('../../web/dist/receipt-publisher.js');for(const mode of ['off','rejected','unknown','forged','withdraw','attempt','delivery']){
  const e=await environment(mode),old=globalThis.WebSocket;globalThis.WebSocket=e.Socket;try{const p=new P(e.writer,w,{clock:()=>e.d.e.f.now,timeout_ms:1000}),options=mode==='off'?{}:{send_receipt_proposals:e.grant};if(mode==='attempt')e.failAttempt();if(mode==='delivery')e.failDelivery();
   if(['off','attempt','delivery'].includes(mode))await assert.rejects(p.publish(e.d.attempt.action_id,hex(e.d.number),e.d.attempt.relay_urls,options));else{const result=await p.publish(e.d.attempt.action_id,hex(e.d.number),e.d.attempt.relay_urls,options);assert.equal(result[0].status,mode==='rejected'?'rejected':'unknown');}
   const s=(await e.writer.read()).snapshot;assert.equal(s.outbox.at(-1).acknowledged,false);assert.deepEqual(s.private_material.local_receipt_proposals,e.d.saved.snapshot.private_material.local_receipt_proposals);if(['off','attempt'].includes(mode))assert.equal(e.sockets(),0);
  }finally{globalThis.WebSocket=old;}
 }
});
test('receipt connection constructor failure records unknown transport while retaining the exact approved inner and durable attempt',async()=>{
 const {BrowserReceiptProposalPublisher:P}=await import('../../web/dist/receipt-publisher.js'),e=await environment(),old=globalThis.WebSocket;globalThis.WebSocket=class{constructor(){throw new DOMException('fixture connection blocked','SecurityError');}};
 try{const result=await new P(e.writer,w,{clock:()=>e.d.e.f.now}).publish(e.d.attempt.action_id,hex(e.d.number),e.d.attempt.relay_urls,{send_receipt_proposals:e.grant});assert.deepEqual(result.map(v=>v.status),['unknown','unknown']);const s=(await e.writer.read()).snapshot;assert.equal(s.private_material.receipt_send_attempts.length,1);assert.equal(s.private_material.receipt_send_deliveries.length,2);assert.equal(s.outbox.at(-1).acknowledged,false);assert.deepEqual(s.private_material.local_receipt_proposals,e.d.saved.snapshot.private_material.local_receipt_proposals);}finally{globalThis.WebSocket=old;}
});

test('receipt uncertain retries use fresh outer randomness and explicit grant while preserving the complete original signed event and history',async()=>{
 const {BrowserReceiptProposalPublisher:P}=await import('../../web/dist/receipt-publisher.js'),e=await environment('unknown'),old=globalThis.WebSocket;globalThis.WebSocket=e.Socket;
 try{const p=new P(e.writer,w,{clock:()=>e.d.e.f.now}),id=e.d.attempt.action_id,urls=e.d.attempt.relay_urls,first=await p.publish(id,hex(e.d.number),urls,{send_receipt_proposals:e.grant});assert.deepEqual(first.map(v=>v.status),['unknown','unknown']);e.mode('accepted');const again=await p.publish(id,hex(e.d.number),urls,{send_receipt_proposals:e.grant});assert.deepEqual(again.map(v=>v.status),['accepted','accepted']);assert.notEqual(first[0].event_id,again[0].event_id);assert.deepEqual(e.frames[0],e.frames[1]);assert.deepEqual(e.frames[2],e.frames[3]);const s=(await e.writer.read()).snapshot;assert.equal(s.private_material.receipt_send_attempts.length,2);assert.equal(s.private_material.receipt_send_deliveries.length,4);assert.deepEqual(s.private_material.local_receipt_proposals,e.d.saved.snapshot.private_material.local_receipt_proposals);assert.equal(s.outbox.at(-1).acknowledged,true);
 }finally{globalThis.WebSocket=old;}
});
test('private receipt publisher captures async wallet source guard and refuses PUBLISH after source revocation during handshake',async()=>{
 const {BrowserReceiptProposalPublisher:P}=await import('../../web/dist/receipt-publisher.js'),e=await environment(),old=globalThis.WebSocket;let revoked=false,checks=0;const options={send_receipt_proposals:e.grant,sourceGuard:async()=>{await Promise.resolve();checks++;if(revoked)throw Error('wallet source revoked');}};
 globalThis.WebSocket=class extends e.Socket{constructor(url){super(url);revoked=true;options.sourceGuard=async()=>{};}};
 try{const result=await new P(e.writer,w,{clock:()=>e.d.e.f.now}).publish(e.d.attempt.action_id,hex(e.d.number),e.d.attempt.relay_urls,options);assert.equal(e.frames.length,0);assert.equal(e.sockets(),1);assert(checks>=3);assert(result.every(r=>r.status==='unknown'));assert.equal((await e.writer.read()).snapshot.outbox.at(-1).acknowledged,false);}finally{globalThis.WebSocket=old;}
});

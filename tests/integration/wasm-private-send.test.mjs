import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {independentlyOpen} from '../helpers/private-envelope.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const events=JSON.parse(readFileSync('test-vectors/events.json')).map(v=>v.event),v=JSON.parse(readFileSync('test-vectors/private.json'));
const order=events.find(e=>e.message_type==='ORDER'),take=events.find(e=>e.message_type==='TAKE'),key=n=>n.toString(16).padStart(64,'0'),now='1800000001';
const seal=(inner=take,recipient=order,k=key(2),nonce=key(8),entropy=key(9),aux=key(10),at=now)=>JSON.parse(wasm.seal_event(JSON.stringify(inner),JSON.stringify(recipient),k,JSON.stringify({nonce,entropy,aux}),at));
const sign=(event,n,at=now)=>{const {event_id,signature,...body}=event;return JSON.parse(wasm.sign_event(JSON.stringify(body),key(n),key(0),at));};
const tagged=(domain,raw)=>{const t=createHash('sha256').update(domain).digest();return createHash('sha256').update(Buffer.concat([t,t,raw])).digest('hex');};
test('WASM seals signed TAKE and READY to authenticated contacts; independent RFC9180 TS and native decoders agree',async()=>{
 const inputs=[[take,order,2,v.test_recipient_private_key], [events.find(e=>e.message_type==='READY'&&e.author_pubkey===order.author_pubkey),take,1,key(22)]];
 for(const [inner,contact,n,recipientKey] of inputs){const outer=seal(inner,contact,key(n));assert.equal(outer.message_type,'PRIVATE');assert.equal(outer.author_pubkey,inner.author_pubkey);assert.equal(outer.network_context,inner.network_context);assert.equal(outer.created_at,inner.created_at);assert.equal(outer.expires_at,inner.expires_at);assert.equal(outer.nonce,key(8));assert.equal(outer.payload.recipient_mailbox,contact.payload.contact.recipient_mailbox);assert.equal(outer.payload.padding_mode,'bucket-1024');assert.deepEqual(JSON.parse(wasm.validate_event(JSON.stringify(outer),now)),outer);assert.deepEqual(await independentlyOpen(outer,recipientKey),inner);assert.deepEqual(JSON.parse(wasm.open_event(JSON.stringify(outer),recipientKey,outer.payload.recipient_mailbox,now)),inner);}
});
test('fresh HPKE entropy and nonce produce distinct valid outer copies preserving signed inner idempotence',async()=>{
 const a=seal(),b=seal(take,order,key(2),key(11),key(12));assert.notEqual(a.event_id,b.event_id);assert.notEqual(a.payload.enc,b.payload.enc);assert.notEqual(a.payload.ciphertext,b.payload.ciphertext);assert.deepEqual(await independentlyOpen(a,v.test_recipient_private_key),take);assert.deepEqual(await independentlyOpen(b,v.test_recipient_private_key),take);assert.deepEqual(seal(),a);
});
test('expired signed contact may authenticate an existing peer but expired inner, bad keys, nested PRIVATE and unsigned contact fail',()=>{
 const at='1800000401',fresh=sign({...take,created_at:'1800000400',expires_at:'1800000500'},2,at),outer=seal(fresh,order,key(2),key(8),key(9),key(10),at);
 assert.equal(outer.created_at,'1800000400');assert.throws(()=>seal(take,order,key(2),key(8),key(9),key(10),at));
 assert.throws(()=>seal(take,order.payload.contact));assert.throws(()=>seal(take,order,key(1)));assert.throws(()=>seal(seal()));
 for(const bad of ['00','GG'.repeat(32),'AA'.repeat(32),'00'.repeat(33)])for(const field of ['signing_key','nonce','entropy','aux']){const entropy={nonce:key(8),entropy:key(9),aux:key(10)};if(field!=='signing_key')entropy[field]=bad;assert.throws(()=>wasm.seal_event(JSON.stringify(take),JSON.stringify(order),field==='signing_key'?bad:key(2),JSON.stringify(entropy),now));}
 for(const randomness of ['{}','{"nonce":"00","nonce":"00"}',JSON.stringify({nonce:key(8),entropy:key(9),aux:key(10),extra:true})])assert.throws(()=>wasm.seal_event(JSON.stringify(take),JSON.stringify(order),key(2),randomness,now));
 const dup=JSON.stringify(order).replace('"message_type":"ORDER"','"message_type":"ORDER","message_type":"ORDER"');assert.throws(()=>wasm.seal_event(JSON.stringify(take),dup,key(2),JSON.stringify({nonce:key(8),entropy:key(9),aux:key(10)}),now));
});
test('wrong context, future recipient and forged or low-order contacts fail before transport can use an envelope',()=>{
 const context=sign({...take,network_context:'00'.repeat(32)},2);assert.throws(()=>seal(events.find(e=>e.message_type==='READY'),context,key(1)));
 const future=sign({...take,created_at:'1800000200',expires_at:'1800000300'},2,'1800000200');assert.throws(()=>seal(events.find(e=>e.message_type==='READY'),future,key(1)));
 const broken=structuredClone(order);broken.payload.contact.recipient_mailbox='00'.repeat(32);assert.throws(()=>seal(take,broken));
 const low=structuredClone(take),c=low.payload.contact;c.encryption_pubkey=key(0);c.recipient_key_id=tagged('Purity/EncryptionKey/v1',Buffer.alloc(32));c.recipient_mailbox=tagged('Purity/Mailbox/v1',Buffer.concat([Buffer.from(c.owner_pubkey,'hex'),Buffer.alloc(32),Buffer.from(c.mailbox_salt,'hex')]));const signed=sign(low,2);assert.throws(()=>seal(events.find(e=>e.message_type==='READY'),signed,key(1)));
 assert.throws(()=>seal(take,events.find(e=>e.message_type==='ACCEPT')));
});

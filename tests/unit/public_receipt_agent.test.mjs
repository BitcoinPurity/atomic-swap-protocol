import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {verifyNativePublicReceiptAgents} from '../regtest/verify_multi_taker.mjs';
async function example() {
 const p=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-public-receipt-2026-10-07/forward.json.gz')));
 p.public_receipt_agents=[];
 for(let trade_index=0;trade_index<2;trade_index++)for(const party of [0,1]) {
  const made=p.public_receipts.find(r=>r.trade_index===trade_index&&r.party===party&&r.kind==='created');
  const e=made.receipt.public_event,proof=p.live_receipts[trade_index*2+party].receipt;
  const cases=['default_disabled','private_grant_only','review_only','wrong_approval','created_not_sent',
   'creation_revoked','cached_not_renewed','restart_disabled','private_send_only'].map((kind,i)=>({kind,
    cycle:{public_receipts:[0,1,7,8].includes(i)?[]:[{trade_id:e.payload.receipt_body.trade_id,receipt_id:proof.receipt_id,receipt_body:proof.receipt_body,
     status:i===3?'approval_mismatch':i===4?'prepared':i===6?'already_prepared':'candidate',...([4,6].includes(i)?{event:e}:{})}]},
    before:{local_public_receipts:i<=4?null:made.local_public_receipts,outbox_after:'a'},
    snapshot:{local_public_receipts:i<4?null:made.local_public_receipts,outbox_after:'a',
     peer_receipt_proposals:made.peer_receipt_proposals,public_receipt_signing_or_publication:false},
    publications:[],receipt_config:{trade_id:e.payload.receipt_body.trade_id,
     ...(i===1?{receipt_proposal:{approve:{receipt_id:proof.receipt_id,lifetime_seconds:3600}}}:{}),
     ...(i===8?{send_receipt_proposals:true}:{}),
     ...([2,3,4,5,6].includes(i)?{public_receipt:{...([3,4,6].includes(i)?{approve:{receipt_id:i===3?'ab'.repeat(32):proof.receipt_id,lifetime_seconds:i===6?600:3600}}:{})}}:{})}}));
  const inner=p.local_receipt_proposals.find(r=>r.trade_index===trade_index&&r.party===party&&r.kind==='created').receipt.proposal_event;
  const {payload,event_id,signature,...header}=inner;
  const H={...header,protocol:'purity-wire',message_type:'PRIVATE',nonce:'ab'.repeat(32)};
  const contact=party===0?p.trades[trade_index].take.payload.contact:p.order.payload.contact;
  const M={encryption_version:'1',kem_id:'32',kdf_id:'1',aead_id:'3',padding_mode:'bucket-1024',
   recipient_mailbox:contact.recipient_mailbox,recipient_key_id:contact.recipient_key_id};
  const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
  const recipientPublicKey=await suite.kem.importKey('raw',Buffer.from(contact.encryption_pubkey,'hex'),true);
  const ctx=await suite.createSenderContext({recipientPublicKey,info:Buffer.from(canonicalize({domain:'Purity/Private/v1',network_context:H.network_context,...M}))});
  const enc=Buffer.from(ctx.enc).toString('hex'),bytes=Buffer.from(canonicalize(inner)),plain=Buffer.alloc(Math.ceil((bytes.length+4)/1024)*1024);
  plain.writeUInt32BE(bytes.length);bytes.copy(plain,4);
  const cipher=Buffer.from(await ctx.seal(plain,Buffer.from(canonicalize({header:H,encryption:M,enc}))));
  const body={...H,payload:{...M,enc,ciphertext:cipher.toString('base64url')}},sha=b=>createHash('sha256').update(b).digest();
  const tag=sha(Buffer.from('Purity/purity-wire/1/PRIVATE')),id=sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))]));
  const key=Buffer.alloc(32);key[31]=party===0?1:trade_index+2;
  const outer={...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key)).toString('hex')};
  cases[8].publications=[{outer},{outer}];
  p.public_receipt_agents.push({trade_index,party,cases,source_unchanged:true});
 }
 return p;
}
test('native public receipt grants bind exact bodies and preserve original signatures across revocation',async()=>{
 assert.deepEqual(verifyNativePublicReceiptAgents(await example()),{native_public_receipt_agents:4,native_public_receipt_agent_cases:36});
});
test('native public receipt verifier rejects implied consent, early history and cache changes',async()=>{
 for(const mutate of [r=>{r.cases[4].receipt_config.public_receipt.approve.receipt_id='ab'.repeat(32);},
  r=>{delete r.cases[4].receipt_config.public_receipt.approve;},
  r=>{r.cases[1].snapshot.local_public_receipts=r.cases[4].snapshot.local_public_receipts;},
  r=>{r.cases[6].cycle.public_receipts[0].event={...r.cases[6].cycle.public_receipts[0].event,expires_at:'1'};},
  r=>{r.cases[4].snapshot.outbox_after='changed';},r=>{r.source_unchanged=false;}]) {
  const p=await example();mutate(p.public_receipt_agents[0]);assert.throws(()=>verifyNativePublicReceiptAgents(p));
 }
});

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
import {verifyReceiptTransports,verifyReceiptTransportCiphertexts} from '../regtest/verify_multi_taker.mjs';

const hash=b=>createHash('sha256').update(b).digest();
const jcs=v=>Buffer.from(canonicalize(v));
function signed(body,key) {
 const h=hash(Buffer.from(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`));
 const id=hash(Buffer.concat([h,h,jcs(body)]));
 return {...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key)).toString('hex')};
}
async function fixture() {
 const p=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-local-receipt-2026-10-07/forward-final.json.gz')));
 p.local_receipt_transports=[];let nonce=0;
 for(const made of p.local_receipt_proposals.filter(r=>r.kind==='created')) {
  const {trade_index:index,party}=made,inner=made.receipt.proposal_event;
  const ownKey=Buffer.alloc(32);ownKey[31]=party===0?1:index+2;
  const contact=party===0?p.trades[index].take.payload.contact:p.order.payload.contact;
  async function encrypted() {
   const {payload,event_id,signature,...header}=inner;
   const H={...header,protocol:'purity-wire',message_type:'PRIVATE',nonce:(++nonce).toString(16).padStart(64,'0')};
   const M={encryption_version:'1',kem_id:'32',kdf_id:'1',aead_id:'3',padding_mode:'bucket-1024',
    recipient_mailbox:contact.recipient_mailbox,recipient_key_id:contact.recipient_key_id};
   const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
   const recipientPublicKey=await suite.kem.importKey('raw',Buffer.from(contact.encryption_pubkey,'hex'),true);
   const context=await suite.createSenderContext({recipientPublicKey,info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
   const enc=Buffer.from(context.enc).toString('hex'),bytes=jcs(inner),plain=Buffer.alloc(Math.ceil((4+bytes.length)/1024)*1024);
   plain.writeUInt32BE(bytes.length);bytes.copy(plain,4);
   const ciphertext=Buffer.from(await context.seal(plain,jcs({header:H,encryption:M,enc}))).toString('base64url');
   return {outer:signed({...H,payload:{...M,enc,ciphertext}},ownKey),inner};
  }
  for(const mode of ['single_accept','unknown_response','kill_before_ack']) {
   const first=await encrypted(),retry=mode==='single_accept'?null:await encrypted();
   const disposition={message_type:'RECEIPT_PROPOSE',attempts:2,status:mode==='single_accept'?'transport_accepted':'retryable',accepted_relays:mode==='single_accept'?1:0};
   const saved={state_before:'aa',state_after:'aa',outbox_before:'bb',outbox_after:'bb',
    signing_or_publication:false,public_receipt_signing_or_publication:false};
   const publications=(mode==='single_accept'?[first,first]:mode==='unknown_response'?[first,first,retry,retry]:[first,retry,retry])
    .map(message=>({event_id:message.outer.event_id,outer:message.outer}));
   const peer=p.local_receipt_proposals.find(r=>r.trade_index===index&&r.party===1-party&&r.kind==='created');
   p.local_receipt_transports.push({trade_index:index,party,mode,disabled:[],revoked:[],
    first:mode==='kill_before_ack'?null:[{status:disposition}],killed_exit:mode==='kill_before_ack'?-9:null,
    retry:mode==='single_accept'?[]:[{status:{...disposition,status:'transport_accepted',accepted_relays:2}}],
    pending:{latest_proposal_unacked:mode!=='single_accept',local_receipt_proposals:made.local_receipt_proposals},
    after:{...saved,receipt:{transport:{status:'no_pending',attempts:0}},latest_proposal_unacked:false,approval_calls:0,
     local_receipt_proposals:made.local_receipt_proposals},
    guards:[{...saved,receipt:{error:'Binding'},latest_proposal_unacked:true},
     {...saved,receipt:{error:'Binding'},latest_proposal_unacked:true},
     {...saved,recovery_only:true,receipt:{transport:{status:'isolated'}}}],publications,
    decoded:mode==='single_accept'?[[first],[]]:mode==='unknown_response'?[[first,retry],[first,retry]]:[[first,retry],[retry]],
    receptions:[1,0].map(changed=>({signing_or_publication:false,public_receipt_signing_or_publication:false,
     receipt:{inbox:{changed}},peer_receipt_proposals:[{event:inner}],local_receipt_proposals:peer.local_receipt_proposals,
     ordinary_outbox_before:'cc',ordinary_outbox_after:'cc'}))});
  }
 }
 return p;
}

test('receipt transport verifier rejects changed retry identity, ACK, recovery, dedup and grant evidence',async()=>{
 const p=await fixture();
 assert.deepEqual(verifyReceiptTransports(p),{receipt_transport_cases:12,receipt_transport_retries:8,receipt_transport_kills:4,receipt_transport_guards:36});
 for(const change of [r=>{r.after.latest_proposal_unacked=true;},r=>{r.disabled=[{status:{message_type:'RECEIPT_PROPOSE'}}];},
  r=>{r.guards[2].recovery_only=false;},r=>{r.receptions[1].receipt.inbox.changed=1;},
  r=>{r.decoded[0][0].inner.nonce='00'.repeat(32);},r=>{r.publications.pop();}]) {
  const copy=structuredClone(p);change(copy.local_receipt_transports[0]);assert.throws(()=>verifyReceiptTransports(copy));
 }
});

test('independent HPKE verification binds ciphertext, signed outer AAD and exact inner bytes',async()=>{
 const p=await fixture();await verifyReceiptTransportCiphertexts(p);
 for(const change of [m=>{m.outer.payload.ciphertext='AA'+m.outer.payload.ciphertext.slice(2);},
  m=>{m.inner.payload.receipt_body.quote_amount='1';},m=>{m.outer.nonce='ff'.repeat(32);}]) {
  const copy=structuredClone(p),row=copy.local_receipt_transports[0],message=row.decoded[0][0];change(message);
  const {event_id,signature,...body}=message.outer,key=Buffer.alloc(32);key[31]=row.party===0?1:row.trade_index+2;
  message.outer=signed(body,key);
  await assert.rejects(verifyReceiptTransportCiphertexts(copy));
 }
});

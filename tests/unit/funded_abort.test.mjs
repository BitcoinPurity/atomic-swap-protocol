import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {gunzipSync} from 'node:zlib';
import test from 'node:test';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {htlcScript} from '../regtest/verify_funding_preparation.mjs';
import {verifyFundedAbortHistory} from '../regtest/verify_funded_abort_history.mjs';

const sha=b=>createHash('sha256').update(b).digest(), jcs=v=>Buffer.from(canonicalize(v));
const historyFixture=party=>{
 const trade_id='11'.repeat(32),abort={event_id:'22'.repeat(32),message_type:'ABORT'},
  ack={event_id:'33'.repeat(32),message_type:'ABORT_ACK'};
 const state=party===0?{local_abort_event:abort,local_abort_event_id:abort.event_id,
  peer_abort_ack_event:ack,peer_abort_ack_event_id:ack.event_id}:
  {peer_abort_event:abort,peer_abort_event_id:abort.event_id,
   local_abort_ack_event:ack,local_abort_ack_event_id:ack.event_id};
 const event=party===0?abort:ack;
 return {claim:{abort,ack},trade_id,party,state,
  actions:[{trade:trade_id,id:event.event_id,sent:1,payload:{type:event.message_type,event:structuredClone(event)}}]};
};

test('funded ABORT history uses the acknowledged exact outbox action without invented state flags',()=>{
 for(const party of [0,1]) {
  const v=historyFixture(party);
  verifyFundedAbortHistory(v.claim,v.trade_id,v.party,v.state,v.actions);
 }
});

test('funded ABORT history rejects unacknowledged, misbound or missing controls',()=>{
 const mutations=[v=>{v.actions[0].sent=0;},v=>{v.actions=[];},
  v=>{v.actions[0].trade='44'.repeat(32);},v=>{v.actions[0].id='44'.repeat(32);},
  v=>{v.actions[0].payload.type='READY';},v=>{v.actions[0].payload.event.event_id='44'.repeat(32);},
  v=>{v.actions[0].payload.extra=true;},v=>{v.actions.push(structuredClone(v.actions[0]));},
  v=>{v.state[v.party===0?'peer_abort_ack_event_id':'local_abort_ack_event_id']='44'.repeat(32);},
  v=>{delete v.state[v.party===0?'peer_abort_ack_event':'local_abort_ack_event'];}];
 for(const party of [0,1])for(const mutate of mutations) {
  const v=structuredClone(historyFixture(party));mutate(v);
  assert.throws(()=>verifyFundedAbortHistory(v.claim,v.trade_id,v.party,v.state,v.actions));
 }
});
function signed(body,identity) {
 const tag=sha(Buffer.from('Purity/'+body.protocol+'/'+body.protocol_version+'/'+body.message_type));
 const id=sha(Buffer.concat([tag,tag,jcs(body)])),key=Buffer.alloc(32);key[31]=identity;
 return {...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key)).toString('hex')};
}
async function sealedControl(inner,contact,template,identity) {
 const {event_id,signature,payload,...old}=template;
 const {enc,ciphertext,...M}=payload;M.recipient_key_id=contact.recipient_key_id;M.recipient_mailbox=contact.recipient_mailbox;
 const H={...old,author_pubkey:inner.author_pubkey,created_at:inner.created_at,expires_at:inner.expires_at,
  nonce:(identity+11).toString(16).padStart(64,'0')};
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
 const context=await suite.createSenderContext({recipientPublicKey:await suite.kem.importKey('raw',Buffer.from(contact.encryption_pubkey,'hex'),true),
  info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
 const bytes=jcs(inner),frame=Buffer.alloc(Math.ceil((bytes.length+4)/1024)*1024);frame.writeUInt32BE(bytes.length);bytes.copy(frame,4);
 const encapsulation=Buffer.from(context.enc).toString('hex');
 const encrypted=Buffer.from(await context.seal(frame,jcs({header:H,encryption:M,enc:encapsulation})));
 return {inner,outer:signed({...H,payload:{...M,enc:encapsulation,ciphertext:encrypted.toString('base64url')}},identity)};
}

test('funded controls decode at distinct maker and taker mailboxes',async()=>{
 const candidate=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-funded-refund-2026-10-08/maker-final.json.gz')));
 const p=candidate.report,created=Number(p.order.created_at)+250;
 const {event_id,signature,...base}=p.ready[0];
 const abort=signed({...base,message_type:'ABORT',created_at:String(created),expires_at:String(created+300),nonce:'aa'.repeat(32),
  payload:{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,phase:'BOTH_FUNDED',reason_code:'USER_ABORT',
   known_transactions:['first','second'].map(leg=>({leg,txid:p[leg+'_funding'].frozen_funding.txid,kind:'funding'}))}},1);
 const ack=signed({...base,message_type:'ABORT_ACK',author_pubkey:p.take.author_pubkey,created_at:String(created+1),
  expires_at:String(created+301),nonce:'bb'.repeat(32),payload:{trade_id:p.trade_id,agreement_id:p.accept.payload.agreement_id,
   abort_id:abort.event_id,stopped_actions:[]}},2);
 const template=p.deliveries_after.flat()[0].outer;
 const maker=await sealedControl(ack,p.order.payload.contact,template,2),taker=await sealedControl(abort,p.take.payload.contact,template,1);
 const view={...structuredClone(p.before),pending_count:1};
 const unspent=Object.fromEntries(['first','second'].map(leg=>[leg,{confirmations:1,value:Number(p.accept.payload.settlement[leg].amount)/100000000,
  scriptPubKey:{hex:'0020'+sha(htlcScript(p.accept.payload.settlement[leg],p.accept.payload.settlement.secret_hash)).toString('hex')}}]));
 p.funded_abort={sender_party:0,abort,ack,window_utc:[created-1,created+2],inventory_after:p.before.inventory,
  view_before:view,view_after:structuredClone(view),unspent,deliveries:[[[maker],[taker]],[[maker],[taker]]],
  fee_quotes_unchanged:true,broadcasts_unchanged:true};
 p.stages.push({stage:'refund-funded-abort-and-ack',cycles:[[],[]]});
 candidate.verification.public_body_sha256=sha(Buffer.from(JSON.stringify(p))).toString('hex');
 const folder=mkdtempSync(join(tmpdir(),'purity-funded-control-mailboxes-'));
 try {
  const path=join(folder,'report.json');writeFileSync(path,JSON.stringify(candidate));
  const result=spawnSync(process.execPath,['tests/regtest/verify_native_refund_inventory.mjs','--public-report',path],{encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stderr);
 } finally {rmSync(folder,{recursive:true,force:true});}
});

test('refund reports cannot claim funded ABORT delivery without bound signed controls and evidence',()=>{
 const folder=mkdtempSync(join(tmpdir(),'purity-funded-abort-verifier-'));
 try {
  for(const party of ['maker','taker']) {
   const original=JSON.parse(gunzipSync(readFileSync(
    'tests/fixtures/protocol-history/phase6-funded-refund-2026-10-08/'+party+'-final.json.gz')));
   for(const claim of [{},{sender_party:0,abort:original.report.ready[0],ack:original.report.ready[1]}]) {
    const candidate=structuredClone(original);
    candidate.report.funded_abort=claim;
    candidate.verification.public_body_sha256=createHash('sha256').update(JSON.stringify(candidate.report)).digest('hex');
    const path=join(folder,party+'.json');writeFileSync(path,JSON.stringify(candidate));
    const result=spawnSync(process.execPath,['tests/regtest/verify_native_refund_inventory.mjs','--public-report',path],
     {encoding:'utf8',timeout:30000});
    assert.equal(result.status,1,'unproven funded ABORT accepted');
    assert.match(result.stderr,/native refund inventory verification rejected/);
    assert.equal(result.stdout,'');
   }
  }
 } finally {rmSync(folder,{recursive:true,force:true});}
});

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {x25519} from '@noble/curves/ed25519.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {verifyFunding,verifyRedeem,htlcScript} from './verify_funding_preparation.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';
import {verifyNativeReceiptLifecycles} from './verify_public_receipt_lifecycle.mjs';
import {verifyNativeReceiptRecoveries} from './verify_public_receipt_recovery.mjs';
import {verifyContinuousReceipts} from './verify_receipt_continuous.mjs';
import {verifyReceiptCheckpoints} from './verify_receipt_checkpoint.mjs';

const sha=b=>createHash('sha256').update(b).digest();
const hex=b=>Buffer.from(b).toString('hex');
const tagged=(tag,b)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,b]));};
const digest=(tag,v)=>hex(tagged(tag,Buffer.from(canonicalize(v))));
const scalar=n=>Buffer.from(n.toString(16).padStart(64,'0'),'hex');
const pub=n=>hex(secp256k1.getPublicKey(scalar(n),true));
const script=n=>'0014'+createHash('ripemd160').update(sha(Buffer.from(pub(n),'hex'))).digest('hex');

// Only public regtest signer keys; runtime creates all private swap preimages.
export function fixtureInputs(events) {
 const order=events[0].event,original=events[1].event.payload,originalTerms=events[2].event.payload.settlement;
 const proposals=[],terms=[];
 for(let i=0;i<2;i++) {
  const proposal=structuredClone(original),settlement=structuredClone(originalTerms);
  for(const field of ['order_id','base_amount','quote_amount','secret_hash'])delete proposal[field];
  proposal.fill_amount='50000000';
  const owner_pubkey=hex(schnorr.getPublicKey(scalar(i+2))),encryption_pubkey=hex(x25519.getPublicKey(scalar(i+22))),mailbox_salt=hex(scalar(i+122));
  proposal.contact={owner_pubkey,encryption_pubkey,mailbox_salt,
   recipient_key_id:hex(tagged('Purity/EncryptionKey/v1',Buffer.from(encryption_pubkey,'hex'))),
   recipient_mailbox:hex(tagged('Purity/Mailbox/v1',Buffer.from(owner_pubkey+encryption_pubkey+mailbox_salt,'hex'))),transport_hints:original.contact.transport_hints};
  const offset=i*40;
  for(let k=0;k<proposal.keysets.length;k++) {
   proposal.keysets[k].redeem_pubkey=pub(30+k*2+offset);proposal.keysets[k].refund_pubkey=pub(31+k*2+offset);
   proposal.destinations[k].payout_script=script(30+k*2+offset);proposal.destinations[k].refund_script=script(31+k*2+offset);
  }
  for(const leg of ['first','second']) {
   const t=settlement[leg],keys=proposal.keysets.find(k=>k.chain_profile===t.chain_profile),dest=proposal.destinations.find(k=>k.chain_profile===t.chain_profile);
   t.amount=String(BigInt(t.amount)/2n);t.min_net_amount=String(BigInt(t.amount)-1000n);
   const takerRedeems=(leg==='first')===(order.payload.initiator_party==='maker');
   t.redeem_pubkey=takerRedeems?keys.redeem_pubkey:pub(11+offset);
   t.refund_pubkey=takerRedeems?pub(12+offset):keys.refund_pubkey;
   t.payout_script=takerRedeems?dest.payout_script:script(11+offset);
   t.refund_script=takerRedeems?script(12+offset):dest.refund_script;
  }
  for(const fee of proposal.constraints.fees)fee.min_net_amount=['first','second'].map(k=>settlement[k]).find(t=>t.chain_profile===fee.chain_profile).min_net_amount;
  for(const field of ['trade_id','order_id','take_id','context','maker_pubkey','taker_pubkey','secret_hash'])delete settlement[field];
  proposals.push(proposal);terms.push(settlement);
 }
 return {order,proposals,terms,pubkeys:Object.fromEntries([10,20,50,60,11,12,51,52,30,31,32,33,70,71,72,73].map(n=>[n,pub(n)]))};
}
function event(e) {
 const {event_id,signature,...body}=e;
 assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));
}
export function verifyNegotiations(p) {
 const {order,trades}=p;event(order);assert.equal(trades.length,2);
 assert(['BUY','SELL'].includes(order.payload.side));assert(['maker','taker'].includes(order.payload.initiator_party));
 const identities=new Set(),hashes=new Set(),ids=new Set(),mailboxes=new Set(),keys=new Set();let total=0n;
 for(const {take,accept} of trades) {
  event(take);event(accept);const terms=accept.payload.settlement;
  assert.equal(take.message_type,'TAKE');assert.equal(accept.message_type,'ACCEPT');
  assert.equal(take.payload.order_id,order.event_id);assert.equal(accept.payload.order_id,order.event_id);
  assert.equal(accept.payload.take_id,take.event_id);assert.equal(accept.author_pubkey,order.author_pubkey);
  assert.equal(terms.maker_pubkey,order.author_pubkey);assert.equal(terms.taker_pubkey,take.author_pubkey);
  assert.equal(take.payload.contact.owner_pubkey,take.author_pubkey);
  assert.equal(terms.order_id,order.event_id);assert.equal(terms.take_id,take.event_id);
  assert.equal(terms.initiator_party,order.payload.initiator_party);
  const makerInitiates=order.payload.initiator_party==='maker',firstBase=(order.payload.side==='SELL')===makerInitiates;
  for(const [leg,base] of [['first',firstBase],['second',!firstBase]]) {
   const term=terms[leg];assert.equal(term.chain_profile,terms.context[base?'base_chain_profile':'quote_chain_profile']);
   assert.equal(term.asset_profile,terms.context[base?'base_asset_profile':'quote_asset_profile']);
   const key=take.payload.keysets.find(k=>k.chain_profile===term.chain_profile),dest=take.payload.destinations.find(d=>d.chain_profile===term.chain_profile);
   assert(key&&dest);const takerRedeems=(leg==='first')===makerInitiates;
   assert.equal(term[takerRedeems?'redeem_pubkey':'refund_pubkey'],key[takerRedeems?'redeem_pubkey':'refund_pubkey']);
   assert.equal(term[takerRedeems?'payout_script':'refund_script'],dest[takerRedeems?'payout_script':'refund_script']);
  }
  assert.equal(Object.hasOwn(take.payload,'secret_hash'),!makerInitiates);
  if(!makerInitiates)assert.equal(terms.secret_hash,take.payload.secret_hash);
  assert.equal(accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
  const id=hex(tagged('Purity/Trade/v1',Buffer.from(order.event_id+take.event_id+accept.nonce,'hex')));
  assert.equal(terms.trade_id,id);assert.equal(accept.payload.trade_id,id);
  assert.deepEqual(terms.context,order.payload.context);assert.deepEqual(accept.payload.price,order.payload.price);
  for(const e of [take,accept])assert.equal(e.network_context,order.network_context);
  const fill=BigInt(take.payload.fill_amount),den=BigInt(order.payload.price.D)*10n**8n;
  assert.equal(fill,50000000n);assert.equal(fill*BigInt(order.payload.price.N)%den,0n);
  assert.equal(take.payload.base_amount,fill.toString());assert.equal(take.payload.quote_amount,(fill*BigInt(order.payload.price.N)/den).toString());
  assert.equal(accept.payload.fill_amount,fill.toString());total+=fill;
  for(const leg of ['first','second']) {
   const t=terms[leg],base=t.chain_profile===terms.context.base_chain_profile;
   assert.equal(t.amount,base?take.payload.base_amount:take.payload.quote_amount);
   for(const k of [t.redeem_pubkey,t.refund_pubkey]){assert(!keys.has(k));keys.add(k);}
  }
  for(const [set,v] of [[identities,take.author_pubkey],[hashes,terms.secret_hash],[ids,id],[mailboxes,take.payload.contact.recipient_mailbox]]) {
   assert(!set.has(v),'each trade must have independent identity, mailbox and secret');set.add(v);
  }
  assert.notEqual(terms.secret_hash,hex(sha(Buffer.alloc(32,7))));
 }
 assert.equal(total,BigInt(order.payload.amount));
}
export function verifyReport(p) {
 verifyNegotiations(p);assert.equal(p.scope,'native-independent-multi-taker-v1');
 const paths={};for(const name of ['purity','bitcoin']) {
  const chain=p.chains[name];paths[name]=headers(chain);
  assert.equal(digest('Purity/ChainProfile/v1',chain.profile),p.order.payload.context[`${name==='purity'?'base':'quote'}_chain_profile`]);
  assert.equal(paths[name][0],chain.profile.identity.genesis_hash);
  assert.equal(paths[name][101],chain.profile.identity.anchor_hash);
 }
 const inputs=new Set(),txids=new Set();let signatures=0;
 for(const [tradeIndex,trade] of p.trades.entries()) {
  const terms=trade.accept.payload.settlement;let preimage;
  assert.equal(trade.ready.length,2);
  for(const [party,e] of trade.ready.entries()) {
   event(e);assert.equal(e.message_type,'READY');assert.equal(e.payload.trade_id,terms.trade_id);
   assert.equal(e.payload.agreement_id,trade.accept.payload.agreement_id);
   assert.equal(e.author_pubkey,party===0?p.order.author_pubkey:trade.take.author_pubkey);
   assert.equal(e.payload.sender_role,(party===0)===(terms.initiator_party==='maker')?'Initiator':'Participant');
  }
  const notice=trade.second.staged.peer_first_funding_notice;event(notice);
  assert.equal(notice.message_type,'FUNDING_NOTICE');assert.equal(notice.payload.trade_id,terms.trade_id);
  assert.equal(notice.payload.txid,trade.first.staged.frozen_funding.txid);
  assert.equal(notice.author_pubkey,terms.initiator_party==='maker'?p.order.author_pubkey:trade.take.author_pubkey);
  for(const leg of ['first','second']) {
   const record=trade[leg],chain=record.chain,saved=record.staged;
   verifyFunding(saved,BigInt(terms[leg].amount),htlcScript(terms[leg],terms.secret_hash));signatures++;
   assert.equal(digest('Purity/ChainProfile/v1',p.chains[chain].profile),terms[leg].chain_profile);
   const opposite=chain==='purity'?'bitcoin':'purity',height=tradeIndex+1;
   const root=block(p.chains[chain].roots[tradeIndex],paths[chain][height])[0];
   const other=block(p.chains[opposite].roots[tradeIndex],paths[opposite][height])[0];
   assert.notEqual(root.txid,other.txid);assert(p.chains[chain].tip.blocks-height+1>=100);
   assert(p.chains[opposite].tip.blocks-height+1>=100);
   assert.equal(saved.frozen_funding.prevouts.length,1);const prev=saved.frozen_funding.prevouts[0];
   assert.equal(prev.txid,root.txid);assert.equal(prev.vout,'0');
   assert.equal(prev.amount_sat,root.outputs[0].value.readBigUInt64LE().toString());
   assert.equal(prev.script_pubkey,root.outputs[0].script.toString('hex'));
   const secret=verifyRedeem(record.redeem,terms[leg],saved.frozen_funding.txid,terms.secret_hash);signatures++;
   if(preimage)assert.equal(secret,preimage);preimage=secret;
   for(const prev of saved.frozen_funding.prevouts){const id=`${chain}:${prev.txid}:${prev.vout}`;assert(!inputs.has(id));inputs.add(id);}
   for(const [tx,rawBlock] of [[record.funding,record.funding_block],[record.redeem,record.redeem_block]]) {
    assert(!txids.has(`${chain}:${tx.txid}`));txids.add(`${chain}:${tx.txid}`);
    const height=paths[chain].indexOf(tx.blockhash);assert(height>=101);assert.equal(tx.confirmations,p.chains[chain].tip.blocks-height+1);assert(tx.confirmations>=3);
    const included=block(rawBlock,tx.blockhash).find(t=>t.txid===tx.txid);assert(included);
    assert.equal(included.raw.toString('hex'),tx.hex);
   }
   assert.equal(record.funding.txid,saved.frozen_funding.txid);assert.equal(record.funding.hex,saved.frozen_funding.raw_hex);
   assert.equal(record.funding_utxo,null);assert(record.redeem_utxo.confirmations>=3);
   const resolution=trade.inventory.resolution;assert.equal(resolution.resolution,'Settled');
   assert.equal(resolution.trade_id,terms.trade_id);assert.equal(resolution.agreement_id,trade.accept.payload.agreement_id);
   assert.equal(hex(resolution.review[leg].spending_txid),record.redeem.txid);
   const review=resolution.review[leg],reviewHeight=paths[chain].indexOf(hex(review.tip));
   const spendHeight=paths[chain].indexOf(record.redeem.blockhash);
   assert(reviewHeight>=spendHeight+2);assert.equal(review.confirmations,reviewHeight-spendHeight+1);
   assert.equal(hex(review.funding_txid),record.funding.txid);assert.equal(review.funding_vout,0);
   assert.equal(hex(review.profile),terms[leg].chain_profile);assert.equal(review.refund,false);
   assert.equal(BigInt('0x'+hex(review.chainwork_delta)),BigInt(review.confirmations)*2n);
  }
 }
 const [a,b]=p.trades.map(t=>t.accept.payload.trade_id),before=p.inventory.before,first=p.inventory.after_first,final=p.inventory.final;
 assert.equal(before.remaining,100000000);assert.equal(before.reserved,100000000);
 assert.equal(first.remaining,50000000);assert.equal(first.reserved,50000000);
 assert.equal(first.trades[a].resolution,'Settled');assert.deepEqual(first.trades[b],before.trades[b]);
 assert.equal(final.remaining,0);assert.equal(final.reserved,0);
 assert.equal(final.trades[a].resolution,'Settled');assert.equal(final.trades[b].resolution,'Settled');
 assert.deepEqual(p.inventory.restart,first);assert.deepEqual(p.inventory.unapproved,before);
 assert.equal(p.broadcasts.purity,4);assert.equal(p.broadcasts.bitcoin,4);
 return {protocol_events:11,funding_signatures:signatures/2,redeem_signatures:signatures/2,independent_takers:2,settled_partial_fills:2,...verifyLocalProposals(p),...verifyReceiptTransports(p)};
}

export function verifyReceiptTransports(p) {
 const rows=p.local_receipt_transports??[];if(!rows.length)return {};
 assert.equal(rows.length,12);
 for(let index=0;index<2;index++)for(const party of [0,1]) {
  const group=rows.filter(r=>r.trade_index===index&&r.party===party);
  assert.equal(group.length,3);
  assert.deepEqual(group.map(r=>r.mode).sort(),['kill_before_ack','single_accept','unknown_response']);
  const made=p.local_receipt_proposals.find(r=>r.trade_index===index&&r.party===party&&r.kind==='created');
  const inner=made.receipt.proposal_event;event(inner);
  for(const row of group) {
   for(const entries of [row.disabled,row.revoked])assert(entries.every(e=>e.status.message_type!=='RECEIPT_PROPOSE'));
   assert.equal(row.guards.length,3);
   for(const [i,guard] of row.guards.entries()) {
    assert.equal(guard.state_before,guard.state_after);assert.equal(guard.outbox_before,guard.outbox_after);
    assert.equal(guard.signing_or_publication,false);assert.equal(guard.public_receipt_signing_or_publication,false);
    if(i<2){assert(guard.receipt.error);assert.equal(guard.latest_proposal_unacked,true);}
    else{assert.equal(guard.receipt.transport.status,'isolated');assert.equal(guard.recovery_only,true);}
   }
   if(row.mode==='kill_before_ack'){assert(row.killed_exit<0);assert.equal(row.first,null);}
   else {
    const first=row.first.find(r=>r.status.message_type==='RECEIPT_PROPOSE').status;
    assert.equal(first.attempts,2);assert.equal(first.accepted_relays,row.mode==='single_accept'?1:0);
    assert.equal(first.status,row.mode==='single_accept'?'transport_accepted':'retryable');
   }
   assert.equal(row.pending.latest_proposal_unacked,row.mode!=='single_accept');
   assert.deepEqual(row.pending.local_receipt_proposals,made.local_receipt_proposals);
   if(row.mode!=='single_accept') {
    const retry=row.retry.find(r=>r.status.message_type==='RECEIPT_PROPOSE').status;
    assert.equal(retry.status,'transport_accepted');assert.equal(retry.attempts,2);assert.equal(retry.accepted_relays,2);
   }
   const after=row.after;
   assert.equal(after.receipt.transport.status,'no_pending');assert.equal(after.receipt.transport.attempts,0);
   assert.equal(after.latest_proposal_unacked,false);assert.equal(after.approval_calls,0);
   assert.equal(after.signing_or_publication,false);assert.equal(after.public_receipt_signing_or_publication,false);
   assert.equal(after.state_before,after.state_after);assert.equal(after.outbox_before,after.outbox_after);
   assert.deepEqual(after.local_receipt_proposals,made.local_receipt_proposals);
   const count=row.mode==='single_accept'?2:row.mode==='unknown_response'?4:3;
   assert.equal(row.publications.length,count);
   const counts=[0,1].map(i=>row.decoded[i].length);
   assert.deepEqual(counts,row.mode==='single_accept'?[1,0]:row.mode==='unknown_response'?[2,2]:[2,1]);
   const ids=new Map();
   for(const r of row.publications) {
    event(r.outer);assert.equal(r.event_id,r.outer.event_id);assert.equal(r.outer.message_type,'PRIVATE');
    ids.set(r.event_id,(ids.get(r.event_id)??0)+1);
   }
   assert.deepEqual([...ids.values()].sort(),row.mode==='single_accept'?[2]:row.mode==='unknown_response'?[2,2]:[1,2]);
   for(const messages of row.decoded)for(const message of messages) {
    assert(ids.has(message.outer.event_id));assert.deepEqual(message.inner,inner);
   }
   assert.equal(row.receptions.length,2);
   assert.equal(row.receptions[0].receipt.inbox.changed,1);
   assert.equal(row.receptions[1].receipt.inbox.changed,0);
   for(const received of row.receptions) {
    assert.deepEqual(received.peer_receipt_proposals.map(r=>r.event),[inner]);
    assert.equal(received.signing_or_publication,false);assert.equal(received.public_receipt_signing_or_publication,false);
    assert.deepEqual(received.local_receipt_proposals,p.local_receipt_proposals.find(r=>r.trade_index===index&&r.party===1-party&&r.kind==='created').local_receipt_proposals);
    assert.equal(received.ordinary_outbox_before,received.ordinary_outbox_after);
   }
  }
 }
 return {receipt_transport_cases:12,receipt_transport_retries:8,receipt_transport_kills:4,receipt_transport_guards:36};
}

export async function verifyReceiptTransportCiphertexts(p) {
 for(const row of p.local_receipt_transports??[]) {
  const contact=row.party===0?p.trades[row.trade_index].take.payload.contact:p.order.payload.contact;
  const key=scalar(row.party===0?row.trade_index+22:21);
  const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
  const recipientKey=await suite.kem.importKey('raw',key,false);
  for(const message of row.decoded.flat()) {
   const {payload,event_id,signature,...header}=message.outer;event(message.outer);
   const {enc,ciphertext,...encryption}=payload;
   assert.equal(payload.recipient_mailbox,contact.recipient_mailbox);
   assert.equal(payload.recipient_key_id,contact.recipient_key_id);
   assert.equal(payload.padding_mode,'bucket-1024');
   const context=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),
    info:Buffer.from(canonicalize({domain:'Purity/Private/v1',network_context:header.network_context,...encryption}))});
   const plaintext=Buffer.from(await context.open(Buffer.from(ciphertext,'base64url'),
    Buffer.from(canonicalize({header,encryption,enc}))));
   const length=plaintext.readUInt32BE();assert(length<=16384&&length+4<=plaintext.length&&plaintext.length%1024===0);
   assert(plaintext.subarray(length+4).every(v=>v===0));
   assert.equal(plaintext.subarray(4,length+4).toString(),canonicalize(message.inner));
   for(const name of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(header[name],message.inner[name]);
  }
 }
}

export function verifyLocalProposals(p) {
 const rows=p.local_receipt_proposals??[];
 if(!rows.length)return {};
 assert.equal(rows.length,36);
 const paths=Object.fromEntries(['purity','bitcoin'].map(name=>[name,headers(p.chains[name])]));
 const negatives=['deny','wrong_id','wrong_identity','invalid_ttl','recovery','advance_first','advance_second'];
 for(let index=0;index<2;index++)for(const party of [0,1]) {
  const group=rows.filter(r=>r.trade_index===index&&r.party===party);
  assert.deepEqual(group.map(r=>r.kind).sort(),[...negatives,'created','restart_reuse'].sort());
  for(const row of group.filter(r=>negatives.includes(r.kind))) {
   assert.equal(typeof row.receipt.error,'string');assert.equal(row.outbox_before,row.outbox_after);
   assert.equal(row.public_receipt_signing_or_publication,false);
   assert(!row.local_receipt_proposals);assert.deepEqual(row.pending_proposals,[]);
   assert.equal(row.approval_calls,['wrong_identity','invalid_ttl','recovery'].includes(row.kind)?0:1);
   if(row.kind.startsWith('advance_')) {
    assert.equal(row.receipt.error,'State');assert.equal(row.approval_boundary_fired,true);
    assert.notEqual(row.tip_before,row.tip_after);assert(paths[row.advanced_chain].includes(row.tip_before));assert(paths[row.advanced_chain].includes(row.tip_after));
   }
  }
  const made=group.find(r=>r.kind==='created'),again=group.find(r=>r.kind==='restart_reuse');
  const e=made.receipt.proposal_event,body=e.payload.receipt_body,trade=p.trades[index],terms=trade.accept.payload.settlement;
  event(e);assert.equal(e.protocol,'purity-swap');assert.equal(e.protocol_version,'1');assert.equal(e.message_type,'RECEIPT_PROPOSE');
  assert.equal(e.author_pubkey,party===0?p.order.author_pubkey:trade.take.author_pubkey);
  assert.equal(e.network_context,p.order.network_context);
  assert.equal(e.payload.receipt_id,digest('Purity/Receipt/v1',body));
  assert.equal(body.trade_id,terms.trade_id);assert.equal(e.payload.trade_id,terms.trade_id);
  assert.equal(body.agreement_id,trade.accept.payload.agreement_id);assert.equal(e.payload.agreement_id,body.agreement_id);
  assert.equal(body.order_id,p.order.event_id);assert.equal(body.maker_pubkey,terms.maker_pubkey);assert.equal(body.taker_pubkey,terms.taker_pubkey);
  assert.deepEqual(body.context,terms.context);assert.deepEqual(body.price,p.order.payload.price);
  const baseFirst=terms.first.chain_profile===terms.context.base_chain_profile;
  assert.equal(body.base_amount,terms[baseFirst?'first':'second'].amount);assert.equal(body.quote_amount,terms[baseFirst?'second':'first'].amount);
  for(const leg of ['first','second']) {
   const actual=trade[leg],claim=body[leg],path=paths[actual.chain],height=path.indexOf(actual.redeem.blockhash);
   assert(height>=101);assert.equal(claim.funding_txid,actual.funding.txid);assert.equal(claim.funding_vout,'0');
   assert.equal(claim.redeem_txid,actual.redeem.txid);assert.equal(claim.block_hash,actual.redeem.blockhash);assert.equal(claim.block_height,String(height));
   const times=p.chains[actual.chain].headers.slice(Math.max(0,height-10),height+1).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
   assert.equal(claim.block_mtp,String(times[Math.floor(times.length/2)]));
   assert(path.indexOf(made.local_receipt_proposals[0][`${leg}_tip`])>=height);
  }
  assert.equal(body.settled_time_mtp,String(Math.max(Number(body.first.block_mtp),Number(body.second.block_mtp))));
  assert.equal(made.approval_calls,1);assert.equal(made.signing_or_publication,true);assert.equal(made.public_receipt_signing_or_publication,false);
  assert.equal(made.local_receipt_proposals.length,1);assert.deepEqual(made.local_receipt_proposals[0].event,e);
  assert.equal(made.local_receipt_proposals[0].approved_at_utc,e.created_at);
  assert.deepEqual(made.pending_proposals,[{id:e.event_id,payload:{type:'RECEIPT_PROPOSE',event:e}}]);
  assert.equal(made.state_without_local_proposals_before,made.state_without_local_proposals_after);
  assert.equal(made.ordinary_outbox_before,made.ordinary_outbox_after);
  assert.equal(made.revision_after,made.revision_before+1);
  assert.deepEqual(again.receipt.proposal_event,e);assert.equal(again.approval_calls,0);
  assert.equal(again.state_before,again.state_after);assert.equal(again.outbox_before,again.outbox_after);
 }
 return {local_proposals:4,proposal_rejections:28,proposal_restart_reuse:4};
}

export function verifyNativeReceiptAgents(p) {
 const rows=p.native_receipt_agents??[];
 if(!rows.length)return {};
 assert.equal(rows.length,4);
 const seen=new Set();
 for(const row of rows) {
  const {trade_index,party,cases}=row;
  assert([0,1].includes(trade_index)&&[0,1].includes(party));
  const key=`${trade_index}:${party}`;assert(!seen.has(key));seen.add(key);
  assert.equal(row.source_unchanged,true);
  assert.deepEqual(cases.map(r=>r.kind),['default_disabled','review_only','wrong_approval','created_not_sent',
   'creation_revoked','cached_not_renewed','send_only','restart_revoked']);
  const proof=p.live_receipts.find(r=>r.trade_index===trade_index&&r.party===(party===0?'maker':'taker')).receipt;
  const made=cases[3],e=made.cycle.receipt_proposals[0].event;
  event(e);assert.equal(e.protocol,'purity-swap');assert.equal(e.message_type,'RECEIPT_PROPOSE');
  assert.equal(e.network_context,p.order.network_context);
  assert.equal(e.author_pubkey,party===0?p.order.author_pubkey:p.trades[trade_index].take.author_pubkey);
  assert.equal(e.payload.trade_id,p.trades[trade_index].accept.payload.trade_id);
  assert.equal(e.payload.agreement_id,p.trades[trade_index].accept.payload.agreement_id);
  assert.equal(e.payload.receipt_id,digest('Purity/Receipt/v1',e.payload.receipt_body));
  assert.equal(e.payload.receipt_id,proof.receipt_id);assert.deepEqual(e.payload.receipt_body,proof.receipt_body);
  for(const leg of ['first','second']) {
   const actual=p.trades[trade_index][leg],claim=e.payload.receipt_body[leg],path=headers(p.chains[actual.chain]);
   const height=path.indexOf(actual.redeem.blockhash);assert(height>=101);
   assert.equal(claim.funding_txid,actual.funding.txid);assert.equal(claim.funding_vout,'0');
   assert.equal(claim.redeem_txid,actual.redeem.txid);assert.equal(claim.block_hash,actual.redeem.blockhash);
   assert.equal(claim.block_height,String(height));
   const times=p.chains[actual.chain].headers.slice(Math.max(0,height-10),height+1).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
   assert.equal(claim.block_mtp,String(times[Math.floor(times.length/2)]));
  }
  assert.equal(BigInt(e.expires_at)-BigInt(e.created_at),3600n);
  assert.equal(made.snapshot.local_receipt_proposals.length,1);
  assert.deepEqual(made.snapshot.local_receipt_proposals[0].event,e);
  assert.equal(made.snapshot.local_receipt_proposals[0].approved_at_utc,e.created_at);
  const statuses=[null,'candidate','approval_mismatch','prepared','candidate','already_prepared','candidate','candidate'];
  for(const [i,r] of cases.entries()) {
   assert.equal(r.snapshot.public_receipt_signing_or_publication,false);
   const config=r.receipt_config;
   assert.equal(config.trade_id,e.payload.trade_id);
   assert.equal(config.send_receipt_proposals??false,[3,6].includes(i));
   if([2,3,5].includes(i)) {
    assert.equal(config.receipt_proposal.approve.receipt_id,i===2?'ab'.repeat(32):proof.receipt_id);
    assert.equal(config.receipt_proposal.approve.lifetime_seconds,i===5?600:3600);
   } else assert.equal(config.receipt_proposal?.approve,undefined);
   if(i===0)assert.deepEqual(r.cycle.receipt_proposals,[]);
   else {
    assert.equal(r.cycle.receipt_proposals.length,1);const review=r.cycle.receipt_proposals[0];
    assert.equal(review.status,statuses[i]);assert.equal(review.trade_id,e.payload.trade_id);
    assert.equal(review.receipt_id,proof.receipt_id);assert.deepEqual(review.receipt_body,proof.receipt_body);
    if([3,5].includes(i))assert.deepEqual(review.event,e);else assert.equal(review.event,undefined);
   }
   if(i<3){assert(!r.snapshot.local_receipt_proposals);assert.deepEqual(r.snapshot.pending_proposals,[]);}
   else assert.deepEqual(r.snapshot.local_receipt_proposals,made.snapshot.local_receipt_proposals);
   assert.equal(r.snapshot.latest_proposal_unacked,i<3?null:i<6);
   if(i>=3&&i<6)assert.deepEqual(r.snapshot.pending_proposals,[{id:e.event_id,payload:{type:'RECEIPT_PROPOSE',event:e}}]);
   if(i<6)assert.deepEqual(r.decoded,[[],[]]);
   else {
    assert.deepEqual(r.decoded.map(messages=>messages.length),[1,1]);
    for(const messages of r.decoded)for(const message of messages) {
     event(message.outer);assert.equal(message.outer.message_type,'PRIVATE');assert.deepEqual(message.inner,e);
    }
   }
   if(i!==6)assert(r.cycle.relay_outbox.every(item=>item.status.message_type!=='RECEIPT_PROPOSE'));
  }
  const sent=cases[6].cycle.relay_outbox.find(item=>item.status.message_type==='RECEIPT_PROPOSE').status;
  assert.equal(sent.status,'transport_accepted');assert.equal(sent.attempts,2);assert.equal(sent.accepted_relays,2);
  assert.deepEqual(cases[7].decoded,cases[6].decoded);
 }
 return {native_receipt_agents:4,native_receipt_agent_cases:32};
}

export function verifyPublicReceiptPublications(p) {
 const rows=p.public_receipt_publications??[];if(!rows.length)return {};
 assert.equal(rows.length,4);const seen=new Set(),pairs=new Map();
 for(const row of rows) {
  const {trade_index:index,party,cases}=row,key=`${index}:${party}`;
  assert([0,1].includes(index)&&[0,1].includes(party));assert(!seen.has(key));seen.add(key);
  assert.equal(row.source_bytes_unchanged,true);assert.equal(cases.length,28);
  const chains=['first','second'].map(leg=>p.trades[index][leg].chain);
  assert.deepEqual(cases.map(r=>r.kind),['missing_signature','signature','deny','wrong_event','wrong_body',
   'wrong_outpoint','risk_limit','recovery','pause_first','pause_second','advance_first','advance_second',
   'queued','queue_reuse','generic','retry',...chains.map(c=>`final_tip_${c}`),'dispatch_wrong_outpoint',
   'dispatch_risk_limit','dispatch_pause_first','dispatch_pause_second','dispatch_recovery','queue_recovery',
   'callback_exit','restart_accept','acked','acked_queue_reuse']);
  const by=Object.fromEntries(cases.map(r=>[r.kind,r]));assert.equal(Object.keys(by).length,28);
  const seed=by.signature.result,e=seed.receipt.public_event,body=e.payload.receipt_body;
  event(e);assert.equal(e.protocol,'purity-order');assert.equal(e.message_type,'TRADE_RECEIPT');
  assert.equal(e.author_pubkey,party===0?p.order.author_pubkey:p.trades[index].take.author_pubkey);
  assert.equal(e.network_context,p.order.network_context);assert.equal(e.payload.receipt_id,digest('Purity/Receipt/v1',body));
  assert.deepEqual(body,p.live_receipts[index*2+party].receipt.receipt_body);
  assert.equal(BigInt(e.expires_at)-BigInt(e.created_at),3600n);
  assert.equal(seed.approval_calls,1);assert(!seed.public_receipt_publications);assert.deepEqual(seed.publication_callback_events,[]);
  const signed=seed.local_public_receipts;assert.equal(signed.length,1);assert.deepEqual(signed[0].event,e);
  assert.equal(signed[0].consented_at_utc,e.created_at);
  const peer=seed.peer_receipt_proposals.find(r=>r.event.event_id===signed[0].peer_proposal_id).event;
  event(peer);assert.equal(peer.message_type,'RECEIPT_PROPOSE');
  assert.equal(peer.author_pubkey,party===0?p.trades[index].take.author_pubkey:p.order.author_pubkey);
  assert.deepEqual(peer.payload.receipt_body,body);assert(BigInt(peer.created_at)<=BigInt(e.created_at)&&BigInt(e.created_at)<BigInt(peer.expires_at));
  const queued=by.queued.result,records=queued.public_receipt_publications;assert.equal(records.length,1);
  const record=records[0];assert.deepEqual(Object.keys(record).sort(),['authorized_at_utc','event_id','first_tip','second_tip']);
  assert.equal(record.event_id,e.event_id);assert(BigInt(e.created_at)<=BigInt(record.authorized_at_utc)&&BigInt(record.authorized_at_utc)<BigInt(e.expires_at));
  assert.equal(queued.approval_calls,1);assert.deepEqual(queued.receipt.queued_public_event,e);
  assert.equal(queued.state_without_publications_before,queued.state_without_publications_after);
  assert.equal(queued.non_public_outbox_before,queued.non_public_outbox_after);
  assert.deepEqual(queued.pending_public_receipts,[{id:e.event_id,payload:{type:'TRADE_RECEIPT',event:e}}]);
  assert.deepEqual(by.queued.request.publication,{operation:'queue',approve:true,expected_receipt_id:e.payload.receipt_id,expected_event_id:e.event_id});
  for(const leg of ['first','second']) {
   const actual=p.trades[index][leg],claim=body[leg],path=headers(p.chains[actual.chain]),height=path.indexOf(actual.redeem.blockhash);
   assert(height>=101);assert(path.indexOf(record[`${leg}_tip`])>=height+2);
   assert.equal(claim.funding_txid,actual.funding.txid);assert.equal(claim.funding_vout,'0');
   assert.equal(claim.redeem_txid,actual.redeem.txid);assert.equal(claim.block_hash,actual.redeem.blockhash);
   assert.equal(claim.block_height,String(height));
   const times=p.chains[actual.chain].headers.slice(Math.max(0,height-10),height+1).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
   assert.equal(claim.block_mtp,String(times[Math.floor(times.length/2)]));
  }
  for(const r of cases) {
   if(r.kind==='callback_exit') {
    assert.equal(r.exit_code,79);assert.deepEqual(r.result,{publication_callback_event:e,exit_before_ack:true});continue;
   }
   assert.equal(r.exit_code,0);const s=r.result;
   assert.equal(s.public_signature_requested,r.kind==='signature');
   assert.equal(s.public_publication_requested,r.kind!=='signature');
   if(r.kind==='missing_signature') {
    assert.equal(s.receipt.error,'State');assert(!s.public_receipt_publications);assert(!s.local_public_receipts);continue;
   }
   assert.deepEqual(s.local_public_receipts,signed);
   if(['deny','wrong_event','wrong_body','wrong_outpoint','risk_limit','recovery','pause_first','pause_second','advance_first','advance_second'].includes(r.kind)) {
    assert.equal(typeof s.receipt.error,'string');assert(!s.public_receipt_publications);assert.deepEqual(s.publication_callback_events,[]);
   } else if(r.kind!=='signature') {
    assert.deepEqual(s.public_receipt_publications,records);
    if(['queue_reuse','acked_queue_reuse'].includes(r.kind)) {
     assert.deepEqual(s.receipt.queued_public_event,e);assert.equal(s.approval_calls,0);
     assert.equal(s.state_before,s.state_after);assert.equal(s.outbox_before,s.outbox_after);
    } else if(r.kind==='generic') {
     assert.equal(s.receipt.generic_result,null);assert.deepEqual(s.publication_callback_events,[]);
    } else if(['retry','restart_accept'].includes(r.kind)) {
     assert.equal(s.receipt.publication_status,r.kind==='retry'?'Retryable':'TransportAccepted');
     assert.deepEqual(s.publication_callback_events,[e]);assert.equal(s.latest_public_receipt_unacked,r.kind==='retry');
     assert.equal(s.non_public_outbox_before,s.non_public_outbox_after);
    } else if(r.kind==='acked') {
     assert.equal(s.receipt.publication_status,'NoPending');assert.deepEqual(s.publication_callback_events,[]);
    } else if(r.kind.startsWith('final_tip_')||r.kind.startsWith('dispatch_')||r.kind==='queue_recovery') {
     assert.deepEqual(s.publication_callback_events,[]);
     assert(s.receipt.error||['RiskPaused','NoPending'].includes(s.receipt.publication_status));
    }
   }
   if(['acked','acked_queue_reuse'].includes(r.kind)){assert.equal(s.latest_public_receipt_unacked,false);assert.deepEqual(s.pending_public_receipts,[]);}
   if(r.kind.startsWith('advance_')||r.kind.startsWith('final_tip_')) {
    const b=r.tip_boundary,path=headers(p.chains[b.chain]);assert.notEqual(b.before_tip,b.after_tip);
    assert(path.indexOf(b.before_tip)>=101);assert.equal(path.indexOf(b.after_tip),path.indexOf(b.before_tip)+1);
    if(r.kind.startsWith('final_tip_')){assert(b.final_read_ordinal>0);assert.equal(s.receipt.error,'Backend');assert.equal(s.latest_public_receipt_unacked,true);}
   }
  }
  const pair=pairs.get(index);if(pair){assert.notEqual(pair.author_pubkey,e.author_pubkey);assert.deepEqual(pair.payload,e.payload);}else pairs.set(index,e);
 }
 return {public_publication_queues:4,public_publication_callback_scenes:112,public_publication_callback_exits:4,public_publication_tip_boundaries:16};
}

export function verifyPublicReceiptRelays(p) {
 const rows=p.public_receipt_relays??[];if(!rows.length)return {};
 assert.equal(rows.length,4);const seen=new Set();let steps=0,published=0;
 for(const row of rows) {
  const {trade_index:index,party,cases,scenes}=row,key=`${index}:${party}`;
  assert([0,1].includes(index)&&[0,1].includes(party));assert(!seen.has(key));seen.add(key);
  assert.equal(row.source_bytes_unchanged,true);assert.equal(cases.length,38);
  const e=row.event;event(e);assert.equal(e.protocol,'purity-order');assert.equal(e.message_type,'TRADE_RECEIPT');
  assert.equal(e.author_pubkey,party===0?p.order.author_pubkey:p.trades[index].take.author_pubkey);
  assert.equal(e.network_context,p.order.network_context);
  assert.equal(e.payload.receipt_id,digest('Purity/Receipt/v1',e.payload.receipt_body));
  assert.deepEqual(e.payload.receipt_body,p.live_receipts[index*2+party].receipt.receipt_body);
  const by=Object.fromEntries(cases.map(r=>[r.kind,r]));assert.equal(Object.keys(by).length,cases.length);
  const signed=by.signature.result.local_public_receipts;
  assert.equal(signed.length,1);assert.deepEqual(signed[0].event,e);
  const queued=by.queued.result,grants=queued.public_receipt_publications;
  assert.equal(grants.length,1);assert.equal(grants[0].event_id,e.event_id);
  assert.deepEqual(Object.keys(grants[0]).sort(),['authorized_at_utc','event_id','first_tip','second_tip']);
  assert(BigInt(e.created_at)<=BigInt(grants[0].authorized_at_utc)&&BigInt(grants[0].authorized_at_utc)<BigInt(e.expires_at));
  assert.equal(queued.approval_calls,1);assert.equal(queued.latest_public_receipt_unacked,true);
  assert.deepEqual(queued.receipt.queued_public_event,e);
  assert.deepEqual(queued.pending_public_receipts,[{id:e.event_id,payload:{type:'TRADE_RECEIPT',event:e}}]);
  for(const leg of ['first','second']) {
   const actual=p.trades[index][leg],path=headers(p.chains[actual.chain]);
   assert(path.indexOf(grants[0][`${leg}_tip`])>=path.indexOf(actual.redeem.blockhash)+2);
  }
  assert.deepEqual(by.no_grant.result.receipt.relay_transport,{status:'no_pending',attempts:0,accepted_relays:0});
  for(const name of ['empty_urls','duplicate_urls','remote_plain','too_many_urls'])assert.equal(by[name].result.receipt.error,'LocalPolicy');
  for(const name of ['wrong_outpoint','risk_limit'])assert.equal(typeof by[name].result.receipt.error,'string');
  for(const name of ['pause_first','pause_second','recovery'])assert.deepEqual(by[name].result.receipt.relay_transport,
   {status:name==='recovery'?'no_pending':'risk_paused',attempts:0,accepted_relays:0});
  assert.deepEqual(scenes.map(r=>r.mode),['single_accept','unknown_response','supervised_kill','welcome_first','welcome_second','fanout_first','fanout_second']);
  for(const scene of scenes) {
   const {mode,records,initial_records,stored,stored_initial,steps:actions}=scene;
   assert.equal(records.length,2);assert.equal(initial_records.length,2);
   for(const set of records)for(const r of set) {
    if(r.event==='publish'){event(r.outer);assert.deepEqual(r.outer,e);assert.equal(r.event_id,e.event_id);published++;}
    if(r.event==='upstream_ack')assert.equal(r.event_id,e.event_id);
   }
   const pubs=initial_records.map(set=>set.filter(r=>r.event==='publish').length);
   const expected=mode==='single_accept'||mode==='unknown_response'?[1,1]:mode==='supervised_kill'||mode.startsWith('fanout_')?[1,0]:[0,0];
   assert.deepEqual(pubs,expected);
   if(mode.startsWith('welcome_'))assert.deepEqual(initial_records[1],[{event:'listening',url:actions.find(r=>r.kind===mode+'_initial').request.publication.relay_urls[1]}]);
   const initialStored=mode==='unknown_response'?[[e],[e]]:mode==='single_accept'||mode==='supervised_kill'||mode.startsWith('fanout_')?[[e],[]]:[[],[]];
   assert.deepEqual(stored_initial,initialStored);assert.deepEqual(stored,mode==='single_accept'?[[e],[]]:[[e],[e]]);
   const initial=actions.find(r=>r.kind===mode+'_initial')?.result;
   if(mode==='supervised_kill') {
    assert.deepEqual(scene.killed,{exit_code:-9,after_real_acceptance:true,stdout_empty:true});
    assert(initial_records[0].some(r=>r.event==='upstream_ack'&&r.accepted===true&&r.disposition==='held'));
   } else if(mode.startsWith('welcome_')||mode.startsWith('fanout_')) {
    assert.equal(initial.receipt.error,'Backend');assert.equal(initial.latest_public_receipt_unacked,true);
    const b=scene.tip_boundary,leg=mode.endsWith('first')?'first':'second';
    assert.equal(b.chain,p.trades[index][leg].chain);
    const path=headers(p.chains[b.chain]);assert(path.indexOf(b.before_tip)>=101);
    assert.equal(path.indexOf(b.after_tip),path.indexOf(b.before_tip)+1);
    assert(initial_records[mode.startsWith('welcome_')?0:1].some(r=>r.event==='welcome'&&r.disposition==='held'));
   } else {
    assert.deepEqual(initial.receipt.relay_transport,{status:mode==='single_accept'?'transport_accepted':'retryable',attempts:2,accepted_relays:mode==='single_accept'?1:0});
    assert.equal(initial.latest_public_receipt_unacked,mode==='unknown_response');
    if(mode==='unknown_response')assert(initial_records.every(set=>set.some(r=>r.event==='upstream_ack'&&r.accepted===true&&r.disposition==='dropped')));
   }
   if(mode!=='single_accept') {
    const retry=actions.find(r=>r.kind===mode+'_retry').result;
    assert.deepEqual(retry.receipt.relay_transport,{status:'transport_accepted',attempts:2,accepted_relays:2});
    assert.equal(retry.latest_public_receipt_unacked,false);
   }
   const done=actions.find(r=>r.kind===mode+'_done').result,reuse=actions.find(r=>r.kind===mode+'_reuse').result;
   assert.deepEqual(done.receipt.relay_transport,{status:'no_pending',attempts:0,accepted_relays:0});
   assert.deepEqual(done.pending_public_receipts,[]);assert.equal(done.latest_public_receipt_unacked,false);
   assert.deepEqual(reuse.receipt.queued_public_event,e);assert.equal(reuse.approval_calls,0);
   assert.equal(reuse.latest_public_receipt_unacked,false);assert.equal(reuse.state_before,reuse.state_after);
   for(const action of actions)assert.deepEqual(action,by[action.kind]);
  }
  for(const r of cases) {
   const result=r.result;assert.deepEqual(result.publication_callback_events,[]);
   assert.equal(result.non_public_outbox_before,result.non_public_outbox_after);
   if(r.kind!=='signature')assert.deepEqual(result.local_public_receipts,signed);
   if(!['signature','queued'].includes(r.kind))assert.equal(result.state_before,result.state_after);
   if(r.kind!=='signature'&&r.kind!=='no_grant')assert.deepEqual(result.public_receipt_publications,grants);
  }
  steps+=cases.length;
 }
 return {public_relay_queues:4,public_relay_scenes:28,public_relay_steps:steps,public_relay_publishes:published,public_relay_kills:4,public_relay_tip_boundaries:16};
}

export function verifyNativePublicReceiptPublicationAgents(p) {
 const rows=p.public_receipt_publication_agents??[];if(!rows.length)return {};
 assert.equal(rows.length,4);const seen=new Set(),pair=new Map();
 const kinds=['default_disabled','private_grant_only','signature_grant_only','review_only','send_without_queue',
  'wrong_approval','queue_and_send_same_cycle','queue_revoked','restart_disabled','pending_wrong_approval',
  'exact_rejected_retry','exact_accepted_retry','acknowledged_not_reactivated','restart_revoked'];
 for(const row of rows) {
  const {trade_index:index,party,cases,event:e,seeded}=row;
  assert([0,1].includes(index)&&[0,1].includes(party));const key=`${index}:${party}`;
  assert(!seen.has(key));seen.add(key);assert.equal(row.source_unchanged,true);
  assert.deepEqual(cases.map(r=>r.kind),kinds);event(e);
  assert.equal(e.protocol,'purity-order');assert.equal(e.message_type,'TRADE_RECEIPT');
  assert.equal(e.author_pubkey,party===0?p.order.author_pubkey:p.trades[index].take.author_pubkey);
  assert.equal(e.network_context,p.order.network_context);
  const proof=p.live_receipts[index*2+party].receipt,body=e.payload.receipt_body;
  assert.deepEqual(body,proof.receipt_body);assert.equal(e.payload.receipt_id,proof.receipt_id);
  assert.equal(e.payload.receipt_id,digest('Purity/Receipt/v1',body));
  assert.equal(BigInt(e.expires_at)-BigInt(e.created_at),3600n);
  assert.deepEqual(seeded.receipt.public_event,e);assert.equal(seeded.local_public_receipts.length,1);
  const signature=seeded.local_public_receipts[0];assert.deepEqual(signature.event,e);
  assert.equal(signature.consented_at_utc,e.created_at);
  const peer=seeded.peer_receipt_proposals.find(r=>r.event.event_id===signature.peer_proposal_id).event;
  event(peer);assert.equal(peer.message_type,'RECEIPT_PROPOSE');
  assert.equal(peer.author_pubkey,party===0?p.trades[index].take.author_pubkey:p.order.author_pubkey);
  assert.deepEqual(peer.payload.receipt_body,body);assert.equal(peer.payload.receipt_id,e.payload.receipt_id);
  assert(BigInt(peer.created_at)<=BigInt(e.created_at)&&BigInt(e.created_at)<BigInt(peer.expires_at));
  const grants=cases[6].snapshot.public_receipt_publications;assert.equal(grants.length,1);
  const grant=grants[0];assert.equal(Object.keys(grant).length,4);assert.equal(grant.event_id,e.event_id);
  assert(BigInt(e.created_at)<=BigInt(grant.authorized_at_utc)&&BigInt(grant.authorized_at_utc)<BigInt(e.expires_at));
  for(const leg of ['first','second']) {
   const actual=p.trades[index][leg],claim=body[leg],path=headers(p.chains[actual.chain]),height=path.indexOf(actual.redeem.blockhash);
   assert(height>=101);assert(path.indexOf(grant[`${leg}_tip`])>=height+2);
   assert.equal(claim.funding_txid,actual.funding.txid);assert.equal(claim.redeem_txid,actual.redeem.txid);
   assert.equal(claim.block_hash,actual.redeem.blockhash);assert.equal(claim.block_height,String(height));
  }
  for(const [i,r] of cases.entries()) {
   const cfg=r.receipt_config.public_receipt_publication;
   assert.equal(r.receipt_config.trade_id,body.trade_id);
   assert.deepEqual(r.snapshot.local_public_receipts,seeded.local_public_receipts);
   assert.equal(r.before.non_public_outbox_after,r.snapshot.non_public_outbox_after);
   if(i<6)assert(!r.snapshot.public_receipt_publications);else assert.deepEqual(r.snapshot.public_receipt_publications,grants);
   assert.equal(r.snapshot.latest_public_receipt_unacked,i>=6&&i<=10);
   const publicAttempts=r.publications.filter(r=>r.outer.message_type==='TRADE_RECEIPT');
   const privateAttempts=r.publications.filter(r=>r.outer.message_type==='PRIVATE');
   assert.equal(r.publications.length,publicAttempts.length+privateAttempts.length);
   assert.equal(publicAttempts.length,i>=11?4:i===10?2:0);
   for(const publication of publicAttempts){event(publication.outer);assert.deepEqual(publication.outer,e);}
   assert.equal(privateAttempts.length,i>=1?2:0);
   assert.equal(cases[1].receipt_config.send_receipt_proposals,true);
   const contact=party===0?p.trades[index].take.payload.contact:p.order.payload.contact;
   for(const publication of privateAttempts) {
    const outer=publication.outer;event(outer);assert.equal(outer.protocol,'purity-wire');
    assert.equal(outer.author_pubkey,e.author_pubkey);assert.equal(outer.network_context,e.network_context);
    assert.equal(outer.payload.recipient_mailbox,contact.recipient_mailbox);
    assert.equal(outer.payload.recipient_key_id,contact.recipient_key_id);
   }
   if(i>1)assert.deepEqual(privateAttempts,cases[1].publications);
   if([0,1,2,8,13].includes(i)){assert(!cfg);assert.deepEqual(r.cycle.public_receipt_publications,[]);continue;}
   assert(cfg);assert.equal(r.cycle.public_receipt_publications.length,1);
   const result=r.cycle.public_receipt_publications[0];
   assert.equal(result.receipt_id,e.payload.receipt_id);assert.deepEqual(result.receipt_body,body);assert.equal(result.event_id,e.event_id);
   assert.equal(result.status,[5,9].includes(i)?'approval_mismatch':i===6?'queued':i===12?'already_authorized':'candidate');
   if([5,6,9,12].includes(i))assert.deepEqual(cfg.approve,{event_id:[5,9].includes(i)?'ab'.repeat(32):e.event_id});
   else assert(!cfg.approve);
   if([4,6,10,11,12].includes(i)) {
    assert.equal(cfg.send,true);
    assert.deepEqual(result.transport,{status:i===10?'retryable':i===11?'transport_accepted':'no_pending',
     attempts:[10,11].includes(i)?2:0,accepted_relays:i===11?2:0});
   }else assert(!result.transport);
   if([6,12].includes(i))assert.deepEqual(result.event,e);
  }
  assert(!cases[6].before.public_receipt_publications);assert.equal(cases[6].before.latest_public_receipt_unacked,false);
  assert.equal(cases[11].before.latest_public_receipt_unacked,true);
  assert.deepEqual(row.stored,[[e],[e]]);
  assert.deepEqual(row.configuration_rejections.map(r=>r.kind),['uppercase_approval','non_boolean_send','unknown_approval_field','invalid_policy']);
  for(const denial of row.configuration_rejections) {
   assert.equal(denial.exit_code,1);assert.equal(denial.stdout_empty,true);
   assert.deepEqual(Object.keys(denial.hashes_before).sort(),['checkpoint_path','journal_path']);
   for(const hash of Object.values(denial.hashes_before))assert.match(hash,/^[0-9a-f]{64}$/);
   assert.deepEqual(denial.hashes_before,denial.hashes_after);
  }
  const other=pair.get(index);if(other){assert.notEqual(other.author_pubkey,e.author_pubkey);assert.deepEqual(other.payload,e.payload);}else pair.set(index,e);
 }
 return {native_public_receipt_publication_agents:4,native_public_receipt_publication_cases:56,
  native_public_receipt_configuration_rejections:16};
}

export function verifyNativePublicReceiptInboxes(p) {
 const rows=p.public_receipt_inbox_agents??[];if(!rows.length)return {};
 assert.equal(rows.length,2);const seen=new Set();
 const kinds=['default_disabled_0','queue_0','publish_0','default_disabled_1','queue_1',
  'await_peer_0','receive_pair_1','publish_1','receive_pair_0',
  'restart_pair_0','risk_rejected_0','risk_restored_0','revoked_0',
  'restart_pair_1','risk_rejected_1','risk_restored_1','revoked_1'];
 for(const row of rows) {
  const index=row.trade_index;assert([0,1].includes(index)&&!seen.has(index));seen.add(index);
  assert.equal(row.source_unchanged,true);assert.equal(row.events.length,2);
  const [maker,taker]=row.events;event(maker);event(taker);
  assert.equal(maker.author_pubkey,p.order.author_pubkey);assert.equal(taker.author_pubkey,p.trades[index].take.author_pubkey);
  assert.notEqual(maker.author_pubkey,taker.author_pubkey);assert.deepEqual(maker.payload,taker.payload);
  for(const e of row.events){assert.equal(e.protocol,'purity-order');assert.equal(e.message_type,'TRADE_RECEIPT');}
  const body=maker.payload.receipt_body,terms=p.trades[index].accept.payload.settlement;
  assert.equal(body.trade_id,terms.trade_id);assert.equal(body.agreement_id,p.trades[index].accept.payload.agreement_id);
  assert.equal(body.order_id,p.order.event_id);assert.deepEqual(body.context,terms.context);
  assert.deepEqual(body.price,p.order.payload.price);assert.equal(body.base_amount,p.trades[index].take.payload.fill_amount);
  assert.equal(body.receipt_version,'1');assert.equal(body.maker_pubkey,maker.author_pubkey);assert.equal(body.taker_pubkey,taker.author_pubkey);
  const quote=terms.first.chain_profile===terms.context.quote_chain_profile?terms.first:terms.second;
  assert.equal(body.quote_amount,quote.amount);assert.equal(body.settled_time_mtp,String(Math.max(Number(body.first.block_mtp),Number(body.second.block_mtp))));
  for(const e of row.events){assert.equal(e.protocol_version,'1');assert.equal(e.network_context,p.trades[index].accept.network_context);}
  assert.equal(maker.payload.receipt_id,digest('Purity/Receipt/v1',body));
  for(const leg of ['first','second']) {
   const actual=p.trades[index][leg],claim=body[leg];
   assert.equal(claim.funding_txid,actual.funding.txid);assert.equal(claim.funding_vout,'0');
   assert.equal(claim.redeem_txid,actual.redeem.txid);assert.equal(claim.block_hash,actual.redeem.blockhash);
   assert.equal(claim.block_height,String(p.chains[actual.chain].headers.findIndex(h=>hex(Buffer.from(sha(sha(Buffer.from(h,'hex')))).reverse())===actual.redeem.blockhash)));
   const height=Number(claim.block_height),times=p.chains[actual.chain].headers.slice(Math.max(0,height-10),height+1)
    .map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
   assert.equal(claim.block_mtp,String(times[Math.floor(times.length/2)]));
  }
  assert.deepEqual(row.cases.map(r=>r.kind),kinds);
  for(const [i,r] of row.cases.entries()) {
   const party=Number(r.kind.at(-1));assert.equal(r.party,party);
   assert.deepEqual(r.snapshot.local_public_receipts,row.seeded[party].local_public_receipts);
   assert.equal(r.before.non_public_outbox_after,r.snapshot.non_public_outbox_after);
   assert.deepEqual(r.cycle.public_receipts,[]);assert.deepEqual(r.cycle.receipt_proposals,[]);
   const received=party===0?i>=8:i>=6;
   if(!received)assert(!r.snapshot.peer_public_receipts);
   else {
    assert.equal(r.snapshot.peer_public_receipts.length,1);const claim=r.snapshot.peer_public_receipts[0];
    assert.deepEqual(Object.keys(claim).sort(),['event','received_at_utc']);
    assert.deepEqual(claim.event,row.events[1-party]);
    assert(BigInt(claim.received_at_utc)>=BigInt(claim.event.created_at)&&BigInt(claim.received_at_utc)<BigInt(claim.event.expires_at));
   }
   const expected=i<2?[[],[]]:i<7?[[maker],[maker]]:[[maker,taker],[maker,taker]];
   assert.equal(r.stored.length,2);
   for(let relay=0;relay<2;relay++)assert.deepEqual(r.stored[relay].map(e=>e.event_id).sort(),expected[relay].map(e=>e.event_id).sort());
   const enabled=i>=5&&!r.kind.startsWith('revoked');
   const configs=r.configuration.public_receipt_inbox;
   if(!enabled){assert(!configs);assert.deepEqual(r.cycle.public_receipt_inbox,[]);continue;}
   assert.equal(configs.length,1);const cfg=configs[0];assert.equal(cfg.trade_id,body.trade_id);assert(!cfg.key_path);
   assert.equal(r.cycle.public_receipt_inbox.length,1);const result=r.cycle.public_receipt_inbox[0];
   assert.equal(result.polls.length,2);
   for(const poll of result.polls) {
    assert([0,1].includes(poll.relay_index));
    for(const key of ['received','changed','duplicates','rejected'])assert(Number.isSafeInteger(poll.status[key])&&poll.status[key]>=0);
    assert.equal(poll.status.received,poll.status.changed+poll.status.duplicates+poll.status.rejected);
   }
   const rejected=r.kind.startsWith('risk_rejected');
   assert.equal(result.status,rejected?'review_rejected':r.kind==='await_peer_0'?'waiting_for_signatures':'verified_pair');
   if(rejected){assert.equal(cfg.policy.settlement.first.min_confirmations,10000);continue;}
   if(result.status==='waiting_for_signatures'){assert(!received);continue;}
   assert.equal(result.receipt_id,maker.payload.receipt_id);assert.deepEqual(result.receipt_body,body);
   assert.deepEqual(result.event_ids,[row.events[party].event_id,row.events[1-party].event_id]);
   for(const leg of ['first','second']) {
    const chain=p.chains[p.trades[index][leg].chain].headers;
    const height=chain.findIndex(h=>hex(Buffer.from(sha(sha(Buffer.from(h,'hex')))).reverse())===result[leg+'_tip']);
    assert(height>=Number(body[leg].block_height)+cfg.policy.settlement[leg].min_confirmations-1);
   }
  }
 }
 return {native_public_receipt_inbox_trades:2,native_public_receipt_inbox_cases:34};
}

export function verifyNativePublicReceiptAgents(p) {
 const rows=p.public_receipt_agents??[];if(!rows.length)return {};
 assert.equal(rows.length,4);const seen=new Set(),pair=new Map();
 for(const row of rows) {
  const {trade_index:index,party,cases}=row;assert([0,1].includes(index)&&[0,1].includes(party));
  const key=`${index}:${party}`;assert(!seen.has(key));seen.add(key);assert.equal(row.source_unchanged,true);
  assert.deepEqual(cases.map(r=>r.kind),['default_disabled','private_grant_only','review_only','wrong_approval',
   'created_not_sent','creation_revoked','cached_not_renewed','restart_disabled','private_send_only']);
  const made=cases[4],cached=cases[6],e=made.cycle.public_receipts[0].event;
  event(e);assert.equal(e.protocol,'purity-order');assert.equal(e.message_type,'TRADE_RECEIPT');
  const proof=p.live_receipts[index*2+party].receipt,body=e.payload.receipt_body;
  assert.equal(e.author_pubkey,party===0?p.order.author_pubkey:p.trades[index].take.author_pubkey);
  assert.equal(e.network_context,p.order.network_context);assert.equal(e.payload.receipt_id,digest('Purity/Receipt/v1',body));
  assert.equal(e.payload.receipt_id,proof.receipt_id);assert.deepEqual(body,proof.receipt_body);
  assert.equal(BigInt(e.expires_at)-BigInt(e.created_at),3600n);
  assert.deepEqual(made.receipt_config.public_receipt.approve,{receipt_id:proof.receipt_id,lifetime_seconds:3600});
  assert.equal(made.cycle.public_receipts[0].status,'prepared');
  assert.deepEqual(cached.receipt_config.public_receipt.approve,{receipt_id:proof.receipt_id,lifetime_seconds:600});
  assert.equal(cached.cycle.public_receipts[0].status,'already_prepared');assert.deepEqual(cached.cycle.public_receipts[0].event,e);
  assert(!made.before.local_public_receipts);assert.equal(made.before.outbox_after,made.snapshot.outbox_after);
  const history=made.snapshot.local_public_receipts;assert.equal(history.length,1);const record=history[0];
  assert.equal(Object.keys(record).length,5);assert.deepEqual(record.event,e);assert.equal(record.consented_at_utc,e.created_at);
  const peer=made.snapshot.peer_receipt_proposals.find(r=>r.event.event_id===record.peer_proposal_id).event;
  event(peer);assert.equal(peer.message_type,'RECEIPT_PROPOSE');assert.equal(peer.author_pubkey,party===0?p.trades[index].take.author_pubkey:p.order.author_pubkey);
  assert.deepEqual(peer.payload.receipt_body,body);assert.equal(peer.payload.receipt_id,e.payload.receipt_id);
  assert(BigInt(peer.created_at)<=BigInt(e.created_at)&&BigInt(e.created_at)<BigInt(peer.expires_at));
  for(const leg of ['first','second']) {
   const actual=p.trades[index][leg],claim=body[leg],path=headers(p.chains[actual.chain]),height=path.indexOf(actual.redeem.blockhash);
   assert(height>=101);assert(path.indexOf(record[`${leg}_tip`])>=height+2);
   assert.equal(claim.funding_txid,actual.funding.txid);assert.equal(claim.redeem_txid,actual.redeem.txid);
   assert.equal(claim.block_hash,actual.redeem.blockhash);assert.equal(claim.block_height,String(height));
   const times=p.chains[actual.chain].headers.slice(Math.max(0,height-10),height+1).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
   assert.equal(claim.block_mtp,String(times[Math.floor(times.length/2)]));
  }
  for(const [i,r] of cases.entries()) {
   assert.equal(r.snapshot.public_receipt_signing_or_publication,false);
   if(i<4)assert(!r.snapshot.local_public_receipts);else assert.deepEqual(r.snapshot.local_public_receipts,history);
   if(i<8)assert.deepEqual(r.publications,[]);
   if([0,1,7,8].includes(i)){assert(!r.receipt_config.public_receipt);assert.deepEqual(r.cycle.public_receipts,[]);}
   if([2,3,5].includes(i)) {
    const result=r.cycle.public_receipts[0];assert.equal(result.status,i===3?'approval_mismatch':'candidate');
    assert.equal(result.receipt_id,proof.receipt_id);assert.deepEqual(result.receipt_body,proof.receipt_body);
    if(i===3)assert.equal(r.receipt_config.public_receipt.approve.receipt_id,'ab'.repeat(32));
    else assert(!r.receipt_config.public_receipt.approve);
   }
  }
  const sent=cases[8];assert.equal(sent.receipt_config.send_receipt_proposals,true);assert.equal(sent.publications.length,2);
  for(const publication of sent.publications){event(publication.outer);assert.equal(publication.outer.message_type,'PRIVATE');
   assert.equal(publication.outer.author_pubkey,e.author_pubkey);assert.equal(publication.outer.network_context,e.network_context);}
  const other=pair.get(index);if(other){assert.notEqual(other.author_pubkey,e.author_pubkey);assert.deepEqual(other.payload,e.payload);}else pair.set(index,e);
 }
 return {native_public_receipt_agents:4,native_public_receipt_agent_cases:36};
}

export function verifyPublicReceipts(p) {
 const rows=p.public_receipts??[];if(!rows.length)return {};
 assert.equal(rows.length,40);
 for(let index=0;index<2;index++) {
  const pair=[];
  for(const party of [0,1]) {
   const group=rows.filter(r=>r.trade_index===index&&r.party===party);
   const negative=['deny','wrong_id','wrong_identity','invalid_ttl','recovery','wrong_peer_body','advance_first','advance_second'];
   assert.deepEqual(group.map(r=>r.kind).sort(),[...negative,'created','restart_reuse'].sort());
   for(const r of group) {assert.equal(r.public_signature_requested,true);assert.equal(r.public_publication_requested,false);
    assert.equal(r.outbox_before,r.outbox_after);}
   for(const r of group.filter(r=>negative.includes(r.kind))) {
    assert.equal(typeof r.receipt.error,'string');assert(!r.local_public_receipts);assert.equal(r.state_before,r.state_after);
    assert.equal(r.approval_calls,['wrong_identity','invalid_ttl','recovery','wrong_peer_body'].includes(r.kind)?0:1);
    if(r.kind.startsWith('advance_'))assert.equal(r.approval_boundary_fired,true);
   }
   const made=group.find(r=>r.kind==='created'),again=group.find(r=>r.kind==='restart_reuse');
   const e=made.receipt.public_event,candidate=p.live_receipts.find(r=>r.trade_index===index&&r.party===(party===0?'maker':'taker')).receipt;
   event(e);assert.equal(e.protocol,'purity-order');assert.equal(e.protocol_version,'1');assert.equal(e.message_type,'TRADE_RECEIPT');
   assert.equal(e.author_pubkey,party===0?p.order.author_pubkey:p.trades[index].take.author_pubkey);
   assert.equal(e.network_context,p.order.network_context);assert.equal(e.payload.receipt_id,digest('Purity/Receipt/v1',e.payload.receipt_body));
   assert.equal(e.payload.receipt_id,candidate.receipt_id);assert.deepEqual(e.payload.receipt_body,candidate.receipt_body);
   assert.equal(BigInt(e.expires_at)-BigInt(e.created_at),3600n);
   assert.deepEqual(made.privacy_grant,{identity_scalar:party===0?1:index+2,lifetime_seconds:3600,approve:true,expected_receipt_id:e.payload.receipt_id});
   assert.equal(made.approval_calls,1);assert.equal(made.revision_after,made.revision_before+1);
   assert.equal(made.state_without_public_receipts_before,made.state_without_public_receipts_after);
   assert.equal(made.local_public_receipts.length,1);const record=made.local_public_receipts[0];
   assert.deepEqual(record.event,e);assert.equal(record.consented_at_utc,e.created_at);
   const peer=made.peer_receipt_proposals.find(r=>r.event.event_id===record.peer_proposal_id).event;
   event(peer);assert.equal(peer.message_type,'RECEIPT_PROPOSE');assert.equal(peer.author_pubkey,party===0?p.trades[index].take.author_pubkey:p.order.author_pubkey);
   assert.deepEqual(peer.payload.receipt_body,e.payload.receipt_body);assert.equal(peer.payload.receipt_id,e.payload.receipt_id);
   assert(BigInt(peer.created_at)<=BigInt(e.created_at)&&BigInt(e.created_at)<BigInt(peer.expires_at));
   for(const leg of ['first','second']) {
    const actual=p.trades[index][leg],claim=e.payload.receipt_body[leg],path=headers(p.chains[actual.chain]);
    const height=path.indexOf(actual.redeem.blockhash);assert(height>=101);assert(path.indexOf(record[`${leg}_tip`])>=height+2);
    assert.equal(claim.funding_txid,actual.funding.txid);assert.equal(claim.redeem_txid,actual.redeem.txid);
    assert.equal(claim.block_hash,actual.redeem.blockhash);assert.equal(claim.block_height,String(height));
    const times=p.chains[actual.chain].headers.slice(Math.max(0,height-10),height+1).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
    assert.equal(claim.block_mtp,String(times[Math.floor(times.length/2)]));
   }
   assert.equal(again.approval_calls,0);assert.equal(again.state_before,again.state_after);
   assert.deepEqual(again.receipt.public_event,e);assert.deepEqual(again.local_public_receipts,made.local_public_receipts);
   pair.push(e);
  }
  assert.notEqual(pair[0].author_pubkey,pair[1].author_pubkey);assert.deepEqual(pair[0].payload,pair[1].payload);
 }
 return {public_receipt_signatures:4,public_receipt_rejections:32,public_receipt_reuse:4};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
 const mode=process.argv[2],input=JSON.parse(mode==='--inputs'?readFileSync(0,'utf8'):readFileSync(process.argv[3],'utf8'));
 if(mode==='--inputs')process.stdout.write(JSON.stringify(fixtureInputs(input)));
 else {
  assert.equal(mode,'--verify');const checked=verifyReport(input);
  await verifyReceiptTransportCiphertexts(input);
  Object.assign(checked,verifyNativeReceiptAgents(input));
  Object.assign(checked,verifyNativePublicReceiptPublicationAgents(input));
  Object.assign(checked,verifyNativePublicReceiptInboxes(input));
  Object.assign(checked,verifyNativeReceiptLifecycles(input));
  Object.assign(checked,verifyNativeReceiptRecoveries(input));
  Object.assign(checked,verifyReceiptCheckpoints(input));
  Object.assign(checked,verifyContinuousReceipts(input));
  if(input.continuous_receipts) {
   const decoded=input.continuous_receipts.phases[3].decoded;
   await verifyReceiptTransportCiphertexts({...input,local_receipt_transports:input.continuous_receipts.participants.map(v=>({
    trade_index:v.trade_index,party:v.party,decoded:decoded.map(byClient=>byClient[v.party===0?v.trade_index+1:0]
     .filter(m=>m.inner.payload.trade_id===v.trade_id))}))});
  }
  Object.assign(checked,verifyPublicReceipts(input));
  Object.assign(checked,verifyNativePublicReceiptAgents(input));
  Object.assign(checked,verifyPublicReceiptPublications(input));
  Object.assign(checked,verifyPublicReceiptRelays(input));
  await verifyReceiptTransportCiphertexts({...input,local_receipt_transports:(input.public_receipt_agents??[]).map(r=>({
   trade_index:r.trade_index,party:r.party,decoded:r.cases[8].decoded}))});
  await verifyReceiptTransportCiphertexts({...input,local_receipt_transports:(input.native_receipt_agents??[]).map(r=>({
   trade_index:r.trade_index,party:r.party,decoded:r.cases[6].decoded}))});
  const changes=[
   p=>{p.trades[1].take=p.trades[0].take;},
   p=>{p.trades[1].first.staged.frozen_funding.prevouts=p.trades[0].first.staged.frozen_funding.prevouts;},
   p=>{p.trades[1].first.redeem=p.trades[0].first.redeem;},
   p=>{p.trades[0].first.funding.hex=p.trades[1].first.funding.hex;},
   p=>{p.inventory.after_first.remaining=0;},
   p=>{p.inventory.after_first.trades[p.trades[1].accept.payload.trade_id].resolution='Settled';},
   p=>{p.inventory.final.reserved=1;},
   p=>{p.inventory.restart.remaining++;},
   p=>{p.trades[0].inventory.resolution.agreement_id='00'.repeat(32);},
   p=>{p.trades[1].first.redeem.confirmations=1;},
   p=>{p.chains.bitcoin.headers[101]=p.chains.bitcoin.headers[100];},
   p=>{p.broadcasts.purity++;},
  ];
  for(const change of changes){const copy=structuredClone(input);change(copy);assert.throws(()=>verifyReport(copy));}
  const relayChanges=input.public_receipt_relays?.length?[
   p=>{p.public_receipt_relays[0].source_bytes_unchanged=false;},
   p=>{p.public_receipt_relays[0].scenes[0].stored[0]=[];},
   p=>{p.public_receipt_relays[0].scenes[1].initial_records[0].find(r=>r.event==='upstream_ack').accepted=false;},
   p=>{p.public_receipt_relays[0].scenes[2].killed.exit_code=0;},
   p=>{p.public_receipt_relays[0].scenes[3].tip_boundary.after_tip=p.public_receipt_relays[0].scenes[3].tip_boundary.before_tip;},
   p=>{p.public_receipt_relays[0].scenes[5].stored_initial[1]=[p.public_receipt_relays[0].event];},
   p=>{p.public_receipt_relays[0].cases.find(r=>r.kind==='single_accept_done').result.latest_public_receipt_unacked=true;},
   p=>{p.public_receipt_relays[0].scenes[1].records[0].find(r=>r.event==='publish').outer.signature='00'.repeat(64);},
   p=>{p.public_receipt_relays[0].scenes[1].steps.find(r=>r.kind.endsWith('_retry')).result.receipt.relay_transport.accepted_relays=0;},
   p=>{p.public_receipt_relays[0].cases.find(r=>r.kind==='queued').result.pending_public_receipts=[];},
  ]:[];
  for(const change of relayChanges){const copy=structuredClone(input);change(copy);assert.throws(()=>verifyPublicReceiptRelays(copy));}
  const publicationChanges=input.public_receipt_publication_agents?.length?[
   p=>{delete p.public_receipt_publication_agents[0].cases[6].receipt_config.public_receipt_publication.approve;},
   p=>{p.public_receipt_publication_agents[0].cases[6].publications=[{outer:p.public_receipt_publication_agents[0].event}];},
   p=>{p.public_receipt_publication_agents[0].cases[11].receipt_config.public_receipt_publication.send=false;},
   p=>{p.public_receipt_publication_agents[0].cases[12].snapshot.latest_public_receipt_unacked=true;},
   p=>{p.public_receipt_publication_agents[0].stored[0]=[];},
   p=>{p.public_receipt_publication_agents[0].configuration_rejections[0].hashes_after.journal_path='cc'.repeat(32);},
   p=>{p.public_receipt_publication_agents[0].cases[7].snapshot.local_public_receipts=[];},
   p=>{p.public_receipt_publication_agents[0].source_unchanged=false;},
   p=>{p.public_receipt_publication_agents[0].cases[1].publications.push({outer:p.public_receipt_publication_agents[0].event});},
   p=>{p.public_receipt_publication_agents[0].cases[1].receipt_config.send_receipt_proposals=false;},
  ]:[];
  for(const change of publicationChanges){const copy=structuredClone(input);change(copy);assert.throws(()=>verifyNativePublicReceiptPublicationAgents(copy));}
  const inboxChanges=input.public_receipt_inbox_agents?.length?[
   p=>{p.public_receipt_inbox_agents[0].source_unchanged=false;},
   p=>{p.public_receipt_inbox_agents[0].cases[6].snapshot.peer_public_receipts=[];},
   p=>{p.public_receipt_inbox_agents[0].cases[8].cycle.public_receipt_inbox[0].event_ids.reverse();},
   p=>{p.public_receipt_inbox_agents[0].cases[8].cycle.public_receipt_inbox[0].receipt_body.first.redeem_txid='ab'.repeat(32);},
   p=>{p.public_receipt_inbox_agents[0].cases[10].cycle.public_receipt_inbox[0].status='verified_pair';},
   p=>{p.public_receipt_inbox_agents[0].cases[12].cycle.public_receipt_inbox=p.public_receipt_inbox_agents[0].cases[8].cycle.public_receipt_inbox;},
   p=>{p.public_receipt_inbox_agents[0].events[0].signature='00'.repeat(64);},
   p=>{p.public_receipt_inbox_agents[0].cases[8].snapshot.non_public_outbox_after='ab'.repeat(32);},
  ]:[];
  for(const change of inboxChanges){const copy=structuredClone(input);change(copy);assert.throws(()=>verifyNativePublicReceiptInboxes(copy));}
  const lifecycleChanges=input.public_receipt_lifecycles?.length?[
   row=>{row.cases[0].cycle.backend_errors=1;},
   row=>{delete row.cases[8].cycle.backend_errors;},
   row=>{row.source_unchanged=false;},
   row=>{row.cases[5].window_utc=[Number(row.event.expires_at)-1,Number(row.event.expires_at)-1];},
   row=>{row.cases[5].cycle.public_receipts[0].event={...row.event,expires_at:String(BigInt(row.event.expires_at)+60n)};},
   row=>{row.cases[6].cycle.public_receipt_publications[0].transport.attempts=1;},
   row=>{row.cases[3].cycle.public_receipts[0].status='prepared';},
   row=>{row.cases[2].snapshot.pending_public_receipts=[{id:row.event.event_id}];},
   row=>{row.cases[8].snapshot.public_receipt_publications=[];},
   row=>{row.cases[5].snapshot.local_public_receipts=[];},
   row=>{row.imported.pending_count=1;},
   row=>{row.exported_before_expiry_utc=Number(row.event.expires_at);},
   row=>{row.cases[4].publications=[{outer:row.event}];},
   row=>{row.stored=[[row.event],[]];},
  ]:[];
  for(const change of lifecycleChanges){const copy=structuredClone(input);change(copy.public_receipt_lifecycles[0]);assert.throws(()=>verifyNativeReceiptLifecycles(copy));}
  const recoveryChanges=input.public_receipt_recoveries?.length?[
   r=>{r.branches[0].source_unchanged=false;},
   r=>{r.branches[0].runtime_calls_after.bitcoin.broadcasts++;},
   r=>{r.branches[0].authorized.result.record.context='00'.repeat(32);},
   r=>{r.branches[0].authorized.result.record.key_proof.first_signature=r.branches[0].authorized.result.record.key_proof.second_signature;},
   r=>{r.branches[0].authorized_disk.sealed_rows[1][0][2]='00';},
   r=>{r.branches[0].cases[4].receipt_config.public_receipt.approve.receipt_id='00'.repeat(32);},
   r=>{delete r.branches[0].cases[6].receipt_config.public_receipt_publication.approve;},
   r=>{r.branches[0].cases[3].publications=[{outer:r.branches[0].event}];},
   r=>{r.branches[0].cases[8].cycle.public_receipt_publications[0].transport.accepted_relays=0;},
   r=>{r.branches[1].cases[4].snapshot.pending_public_receipts=[{id:r.branches[1].event.event_id}];},
   r=>{r.branches[0].stored[0]=[];},
   r=>{r.branches[0].cases[10].cycle.public_receipts[0].event.expires_at='1';},
  ]:[];
  for(const change of recoveryChanges){const copy=structuredClone(input);change(copy.public_receipt_recoveries[0]);assert.throws(()=>verifyNativeReceiptRecoveries(copy));}
  const continuousChanges=input.continuous_receipts?[
   r=>{delete r.measurement_version;},r=>{r.phases[8].processes[0].gate_cycles=3;},
   r=>{r.phases[8].processes[0].gate_elapsed_ms=300001;},
   r=>{r.source_unchanged=false;},r=>{r.runtime_calls_after.bitcoin.broadcasts++;},
   r=>{r.phases[2].processes[0].continuous=false;},r=>{r.phases[2].processes[0].exit_code=1;},
   r=>{r.phases[2].processes[0].cycles=[r.phases[2].processes[0].cycles[0]];},
   r=>{r.phases[3].processes[0].cycles[1].backend_errors=1;},
   r=>{delete r.phases[4].processes[0].cycles[1].backend_errors;},
   r=>{r.phases[4].snapshots[0].snapshot.local_public_receipts[0].event.signature='00'.repeat(64);},
   r=>{r.phases[8].snapshots[0].snapshot.local_public_receipts[0].event.expires_at='1';},
   r=>{r.phases[3].snapshots[0].snapshot.peer_receipt_proposals=[];},
   r=>{r.phases[4].publications=r.phases[6].publications;},
   r=>{r.phases[6].publications.push(r.phases[6].publications[0]);},
   r=>{r.phases[6].processes[0].cycles[1].public_receipt_publications[0].transport.attempts=2;},
   r=>{r.phases[8].snapshots[0].snapshot.pending_public_receipts=r.phases[5].snapshots[0].snapshot.pending_public_receipts;},
   r=>{r.phases[7].processes[0].cycles[0].public_receipt_inbox[0].receipt_body={};},
   r=>{r.phases[5].configurations[0].relay_outbox[0].public_receipt_publication.send=true;},
   r=>{r.phases[9].configurations[0].relay_outbox=[];},
   r=>{r.phases[8].snapshots[0].funds.secret_exposure_possible=!r.phases[8].snapshots[0].funds.secret_exposure_possible;},
  ]:[];
  for(const change of continuousChanges){const copy=structuredClone(input);change(copy.continuous_receipts);assert.throws(()=>verifyContinuousReceipts(copy));}
  const checkpointChanges=input.public_receipt_checkpoints?.length?[
   r=>{r.source_unchanged=false;},r=>{r.template_unchanged=false;},
   r=>{r.rows[0].relay_offsets.publish[0]++;},
   r=>{r.rows[0].exit_code=99;},r=>{r.rows[0].crashed_disk.writer_epoch++;},
   r=>{r.rows[0].default_reopen.cycle.backend_errors=1;},
   r=>{r.rows[0].default_reopen.config.public_receipt={approve:{receipt_id:'00'.repeat(32)}};},
   r=>{r.rows[1].default_reopen.exit_code=0;},r=>{r.rows[2].crashed_disk.pending=null;},
   r=>{r.rows[2].event.signature='00'.repeat(64);},
   r=>{r.rows[4].runtime_calls_after.bitcoin.broadcasts++;},
   r=>{r.rows[12].fault_upstream_acks[0].accepted=false;},
   r=>{r.rows[12].explicit_resume.cycle.public_receipt_publications[0].transport.accepted_relays=0;},
   r=>{r.rows[14].same_config_retry.publications=[];},
   r=>{r.rows[14].stored_after=[[],[]];},
   r=>{r.rows[14].crashed_disk.sealed_rows[1][0][2]='00';},
  ]:[];
  for(const change of checkpointChanges){const copy=structuredClone(input);change(copy.public_receipt_checkpoints[0]);assert.throws(()=>verifyReceiptCheckpoints(copy));}
  process.stdout.write(JSON.stringify({...checked,continuous_receipt_mutations_rejected:continuousChanges.length,receipt_checkpoint_mutations_rejected:checkpointChanges.length,native_receipt_recovery_mutations_rejected:recoveryChanges.length,native_receipt_lifecycle_mutations_rejected:lifecycleChanges.length,native_public_receipt_inbox_mutations_rejected:inboxChanges.length,report_mutations_rejected:changes.length,public_relay_mutations_rejected:relayChanges.length,
   native_public_receipt_publication_mutations_rejected:publicationChanges.length}));
 }
}

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {verifyRefundInventoryCheckpoints} from './verify_refund_inventory_checkpoint.mjs';
import {verifyNativeInventoryCheckpoints,nativeInventoryNegatives} from './verify_native_inventory_checkpoints.mjs';
import {verifyFunding,htlcScript} from './verify_funding_preparation.mjs';
import {verifyFundedAbortHistory} from './verify_funded_abort_history.mjs';
const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex'),double=b=>sha(sha(b)),jcs=v=>Buffer.from(canonicalize(v));
const rawTagged=(tag,b)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,b]));};
const tagged=(tag,v)=>rawTagged(tag,jcs(v));
const names=['before_second_funding','before_decision','before_approval','committed_after_kill','after_supervision',
 'after_withdrawal','after_replay_checks','after_reorg','final'];
const events=new Set(),secrets=new Set();let snapshots=0,hpke=0,fundingChecks=0,refundChecks=0,headerChecks=0;
function walk(v) {
 if(v===null||typeof v!=='object')return;
 if(v.event_id!==undefined&&v.signature!==undefined) {
  const {event_id,signature,...body}=v;
  assert.equal(event_id,tagged('Purity/'+body.protocol+'/'+body.protocol_version+'/'+body.message_type,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events.add(event_id);
 }
 if(v.secret_hex!==undefined) {
  assert.match(v.secret_hex,/^[0-9a-f]{64}$/);assert.equal(hash(Buffer.from(v.secret_hex,'hex')),v.secret_hash);secrets.add(v.secret_hex);
 }
 for(const x of Object.values(v))walk(x);
}
function project(v) {
 if(Array.isArray(v))return v.map(project);
 if(v!==null&&typeof v==='object') {
  assert(!Object.hasOwn(v,'secret_hex'));
  return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='sealed_rows').map(([k,x])=>[k,project(x)]));
 }
 return v;
}
async function transport(entry,contact,party=1) {
 walk(entry);const {payload:p,event_id,signature,...H}=entry.outer;
 assert.equal(H.message_type,'PRIVATE');assert.equal(p.recipient_mailbox,contact.recipient_mailbox);assert.equal(p.recipient_key_id,contact.recipient_key_id);
 for(const f of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[f],entry.inner[f]);
 assert.equal(p.padding_mode,'bucket-1024');const {enc,ciphertext,...M}=p,key=Buffer.alloc(32);key[31]=21+party;
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
 const recipientKey=await suite.kem.importKey('raw',key,false);
 const context=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),
  info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
 const plain=Buffer.from(await context.open(Buffer.from(ciphertext,'base64url'),jcs({header:H,encryption:M,enc})));
 const size=plain.readUInt32BE();assert(size<=16384&&size+4<=plain.length);assert.equal(plain.length%1024,0);
 assert(plain.subarray(size+4).every(b=>b===0));assert(jcs(entry.inner).equals(plain.subarray(4,size+4)));hpke++;
}
function refund(raw,term,fundingTxid,secretHash) {
 const bytes=Buffer.from(raw.hex,'hex');let offset=0;
 const take=n=>{assert(offset+n<=bytes.length);const b=bytes.subarray(offset,offset+n);offset+=n;return b;};
 const count=()=>{const n=take(1)[0];assert(n<253);return n;};
 const version=take(4);assert.equal(version.readUInt32LE(),2);
 assert.equal(count(),0);assert.equal(count(),1);assert.equal(count(),1);
 const outpoint=take(36);assert.equal(Buffer.from(outpoint.subarray(0,32)).reverse().toString('hex'),fundingTxid);
 assert.equal(outpoint.readUInt32LE(32),0);assert.equal(count(),0);
 const sequence=take(4);assert.equal(sequence.readUInt32LE(),0xfffffffd);
 assert.equal(count(),1);const amount=take(8),destination=take(count());assert.equal(destination.toString('hex'),term.refund_script);
 assert.equal(count(),3);const signature=take(count());assert.equal(count(),0);const script=take(count());
 assert.equal(script.toString('hex'),htlcScript(term,secretHash).toString('hex'));
 const lock=take(4);assert.equal(lock.readUInt32LE(),Number(term.refund_locktime));assert.equal(offset,bytes.length);
 const field=b=>Buffer.concat([Buffer.from([b.length]),b]),u32=v=>{const b=Buffer.alloc(4);b.writeUInt32LE(v);return b;};
 const value=Buffer.alloc(8);value.writeBigUInt64LE(BigInt(term.amount));
 const output=Buffer.concat([amount,field(destination)]);
 const base=Buffer.concat([version,Buffer.from([1]),outpoint,Buffer.from([0]),sequence,Buffer.from([1]),output,lock]);
 assert.equal(Buffer.from(double(base)).reverse().toString('hex'),raw.txid);
 const sighash=double(Buffer.concat([version,double(outpoint),double(sequence),outpoint,field(script),
  value,sequence,double(output),lock,u32(1)]));
 assert.equal(signature.at(-1),1);
 assert(secp256k1.verify(signature.subarray(0,-1),sighash,Buffer.from(term.refund_pubkey,'hex'),
  {prehash:false,lowS:true,format:'der'}),'BIP143 refund signature');
 const fee=BigInt(term.amount)-amount.readBigUInt64LE();assert(fee>0n&&fee<=BigInt(term.fee_cap));
 assert(amount.readBigUInt64LE()>=BigInt(term.min_net_amount));
 assert(fee>=BigInt(Math.ceil((base.length*3+bytes.length)/4)*2));refundChecks++;
}
function headers(evidence,profile,term) {
 const chain=evidence.headers.map(hex=>Buffer.from(hex,'hex'));assert(chain.length>101);
 let previous='00'.repeat(32),work=0n;const ids=[];
 for(const header of chain) {
  assert.equal(header.length,80);assert.equal(Buffer.from(header.subarray(4,36)).reverse().toString('hex'),previous);
  const compact=header.readUInt32LE(72);assert.equal(compact,0x207fffff);
  const target=BigInt(compact&0xffffff)<<(8n*(BigInt(compact>>>24)-3n));
  const id=Buffer.from(double(header)).reverse().toString('hex');assert(BigInt('0x'+id)<=target);
  work+=(1n<<256n)/(target+1n);ids.push(id);previous=id;headerChecks++;
 }
 assert.equal(ids[0],profile.identity.genesis_hash);
 assert.equal(ids[Number(profile.identity.anchor_height)],profile.identity.anchor_hash);
 assert.equal(ids.at(-1),evidence.tip.bestblockhash);assert.equal(chain.length-1,evidence.tip.blocks);
 assert.equal(work,BigInt('0x'+evidence.tip.chainwork));
 const height=ids.indexOf(evidence.confirmed.blockhash);assert(height>=101);
 assert.equal(chain[height].toString('hex'),evidence.block_header);
 assert.equal(chain.length-height,evidence.confirmed.confirmations);assert(evidence.confirmed.confirmations>=3);
 let level=evidence.block_txids.map(id=>Buffer.from(id,'hex').reverse());assert(level.length>=2);
 assert(evidence.block_txids.includes(evidence.raw.txid));
 while(level.length>1) {
  if(level.length%2)level.push(level.at(-1));
  const next=[];for(let i=0;i<level.length;i+=2)next.push(double(Buffer.concat([level[i],level[i+1]])));level=next;
 }
 assert(chain[height].subarray(36,68).equals(level[0]));
 const recent=chain.slice(Math.max(0,chain.length-11)).map(h=>h.readUInt32LE(68)).sort((a,b)=>a-b);
 assert.equal(evidence.tip.mediantime,recent[Math.floor(recent.length/2)]);
 assert(evidence.tip.mediantime>Number(term.refund_locktime));
 return {delta:BigInt(chain.length-height)*2n,tip:ids.at(-1)};
}
async function basic(p) {
 verifyRefundInventoryCheckpoints(p,walk);
 verifyNativeInventoryCheckpoints(p,walk);
 assert.equal(p.scope,'native-refund-inventory-v1');assert.equal(typeof p.reverse,'boolean');
 assert(['first','second'].includes(p.risk_leg));assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
 walk(p);
 assert.equal(p.order.message_type,'ORDER');assert.equal(p.order.protocol,'purity-order');assert.equal(p.order.protocol_version,'1');
 assert.equal(p.order.payload.amount,'100000000');assert.equal(p.take.payload.fill_amount,'50000000');
 assert.equal(p.other_take.payload.fill_amount,'50000000');assert.notEqual(p.trade_id,p.other_trade_id);
 for(const [take,accept,trade] of [[p.take,p.accept,p.trade_id],[p.other_take,p.other_accept,p.other_trade_id]]) {
  assert.equal(take.message_type,'TAKE');assert.equal(accept.message_type,'ACCEPT');
  for(const event of [take,accept]) {assert.equal(event.protocol,'purity-order');assert.equal(event.protocol_version,'1');}
  const terms=accept.payload.settlement;assert.equal(take.payload.order_id,p.order.event_id);assert.equal(accept.payload.take_id,take.event_id);
  assert.equal(terms.trade_id,trade);assert.equal(accept.payload.trade_id,trade);assert.equal(terms.taker_pubkey,take.author_pubkey);
  assert.equal(terms.order_id,p.order.event_id);assert.equal(terms.initiator_party,p.reverse?'taker':'maker');
  assert.equal(terms.initiator_party,p.order.payload.initiator_party);assert.equal(terms.take_id,take.event_id);
  assert.equal(trade,rawTagged('Purity/Trade/v1',Buffer.concat([Buffer.from(p.order.event_id,'hex'),
   Buffer.from(take.event_id,'hex'),Buffer.from(accept.nonce,'hex')])));
  assert.equal(accept.author_pubkey,p.order.author_pubkey);assert.equal(accept.payload.agreement_id,tagged('Purity/Settlement/v1',terms));
  assert.equal(p.order.network_context,tagged('Purity/NetworkContext/v1',terms.context));
  for(const event of [take,accept])assert.equal(event.network_context,p.order.network_context);
  assert.deepEqual(terms.context,p.order.payload.context);assert.deepEqual([terms.first.amount,terms.second.amount].sort(),['50000','50000000']);
  assert.equal(take.payload.base_amount,'50000000');assert.equal(take.payload.quote_amount,'50000');
  assert.deepEqual(accept.payload.price,p.order.payload.price);assert.equal(accept.payload.fill_amount,take.payload.fill_amount);
  const numerator=BigInt(take.payload.fill_amount)*BigInt(p.order.payload.price.N),denominator=BigInt(p.order.payload.price.D)*100000000n;
  assert.equal(numerator%denominator,0n);assert.equal(numerator/denominator,BigInt(take.payload.quote_amount));
  if(p.reverse)assert.equal(take.payload.secret_hash,terms.secret_hash);else assert.equal(take.payload.secret_hash,undefined);
  assert.notEqual(terms.secret_hash,hash(Buffer.alloc(32,7)));
 }
 const terms=p.accept.payload.settlement;assert.notEqual(terms.secret_hash,p.other_accept.payload.settlement.secret_hash);
 if(p.funded_abort!==undefined) {
  const claim=p.funded_abort,{abort,ack}=claim;
  assert.equal(claim.sender_party,0);
  assert.equal(abort.message_type,'ABORT');assert.equal(ack.message_type,'ABORT_ACK');
  for(const [event,author] of [[abort,p.order.author_pubkey],[ack,p.take.author_pubkey]]) {
   assert.equal(event.protocol,'purity-swap');assert.equal(event.protocol_version,'1');
   assert.equal(event.author_pubkey,author);assert.equal(event.network_context,p.order.network_context);
   assert.equal(event.payload.trade_id,p.trade_id);assert.equal(event.payload.agreement_id,p.accept.payload.agreement_id);
  }
  assert.equal(abort.payload.phase,'BOTH_FUNDED');assert.equal(abort.payload.reason_code,'USER_ABORT');
  assert.equal(ack.payload.abort_id,abort.event_id);assert.deepEqual(ack.payload.stopped_actions,[]);
  assert.deepEqual(abort.payload.known_transactions,['first','second'].map(leg=>({leg,
   txid:p[leg+'_funding'].frozen_funding.txid,kind:'funding'})));
  const [start,end]=claim.window_utc;assert(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start<=end);
  for(const event of [abort,ack])assert(start<=Number(event.created_at)&&Number(event.created_at)<=end&&end<Number(event.expires_at));
  assert.deepEqual(claim.inventory_after,p.before.inventory);
  assert.deepEqual(claim.view_before,claim.view_after);
  assert.deepEqual(claim.view_before.inventory,p.before.inventory);
  assert.deepEqual(claim.view_before.accepted,p.before.accepted);
  assert.equal(claim.view_before.pending_count,1);
  assert(claim.fee_quotes_unchanged&&claim.broadcasts_unchanged);
  for(const leg of ['first','second']) {
   const utxo=claim.unspent[leg];assert(utxo&&utxo.confirmations>=1);
   assert.equal(utxo.value,Number(terms[leg].amount)/100000000);
   assert.equal(utxo.scriptPubKey.hex,'0020'+hash(htlcScript(terms[leg],terms.secret_hash)));
  }
  assert.equal(claim.deliveries.length,2);
  for(const page of claim.deliveries) {
   assert.equal(page.length,2);
   for(const [party,kind,event] of [[0,'ABORT_ACK',ack],[1,'ABORT',abort]]) {
    const controls=page[party].filter(entry=>entry.inner.message_type===kind);
    assert.equal(controls.length,1);assert.deepEqual(controls[0].inner,event);
    await transport(controls[0],party===0?p.order.payload.contact:p.take.payload.contact,party);
   }
  }
  assert(p.stages.some(stage=>stage.stage==='refund-funded-abort-and-ack'));
 }
 assert.equal(p.ready.length,2);
 p.ready.forEach((event,party)=>{
  assert.equal(event.message_type,'READY');assert.equal(event.protocol,'purity-swap');assert.equal(event.protocol_version,'1');
  assert.equal(event.payload.trade_id,p.trade_id);assert.equal(event.payload.agreement_id,p.accept.payload.agreement_id);
  assert.equal(event.author_pubkey,party===0?p.order.author_pubkey:p.take.author_pubkey);
  assert.equal(event.payload.sender_role,(party===0)!==p.reverse?'Initiator':'Participant');
 });
 const expected=(take,resolution)=>({take:take.event_id,amount:50000000,resolution});
 assert.deepEqual(p.before.inventory.trades,{[p.trade_id]:expected(p.take,null),[p.other_trade_id]:expected(p.other_take,null)});
 assert.equal(p.before.inventory.reserved,100000000);assert.equal(p.before.inventory.remaining,100000000);
 assert.deepEqual(p.approved.inventory,{...p.before.inventory,reserved:50000000,
  trades:{[p.trade_id]:expected(p.take,'RefundConfirmed'),[p.other_trade_id]:expected(p.other_take,null)}});
 assert.deepEqual(p.closed.inventory,{...p.approved.inventory,closed:true});
 assert.deepEqual(p.approved.accepted,p.before.accepted);assert.deepEqual(p.closed.accepted,p.before.accepted);
 for(const chain of ['bitcoin','purity']) {
  const profile=p.chain_profiles[chain];assert.equal(profile.chain,chain);assert.equal(profile.network,'regtest');assert.equal(profile.runtime_enabled,true);
  assert.equal(tagged('Purity/ChainProfile/v1',profile),terms.context[chain==='purity'?'base_chain_profile':'quote_chain_profile']);
 }
 for(const leg of ['first','second']) {
  const saved=p[leg+'_funding'],term=terms[leg],evidence=p.refunds[leg];
  verifyFunding(saved,BigInt(term.amount),htlcScript(term,terms.secret_hash));fundingChecks++;
  assert.equal(evidence.funding_txid,saved.frozen_funding.txid);assert.equal(evidence.confirmed.txid,evidence.raw.txid);
  assert.equal(evidence.confirmed.hex,evidence.raw.hex);refund(evidence.raw,term,evidence.funding_txid,terms.secret_hash);
  headers(evidence,p.chain_profiles[(leg==='first')!==p.reverse?'purity':'bitcoin'],term);
 }
 assert.deepEqual(Object.keys(p.snapshots),names);
 for(const pair of Object.values(p.snapshots)) {
  const old=pair[0].outbox.find(row=>row.trade===p.order.event_id&&row.id===p.accept.event_id);
  assert(old);assert.equal(old.sent,0);
 }
 const supervisor=p.supervised_records.filter(r=>r.event);
 assert.deepEqual(supervisor.map(r=>r.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 assert.equal(supervisor[1].exit_code,-9);assert.equal(supervisor[1].pid,supervisor[0].pid);
 assert.notEqual(supervisor[0].pid,supervisor[3].pid);assert.equal(supervisor[3].restarts,1);
 assert.equal(supervisor[4].pid,supervisor[3].pid);assert.equal(p.child_reaped,true);
 assert.equal(p.supervised_cycles.length,2);
 p.supervised_cycles.forEach((row,i)=>assert.deepEqual(row.maker_inventory,
  [{trade_id:p.trade_id,status:{resolution:'RefundConfirmed',already_recorded:Boolean(i)}}]));
 for(const name of ['refund-before-spend-inventory-rejected','refund-insufficient-depth-rejected']) {
  const stage=p.stages.find(s=>s.stage===name);assert(stage);
  for(const row of stage.cycles[0])assert.deepEqual(row.maker_inventory,[{trade_id:p.trade_id,status:'resolution_rejected'}]);
 }
 const waiting=p.stages.find(s=>s.stage==='refund-lock-not-mature');assert(waiting);
 for(const rows of waiting.cycles)for(const row of rows)assert.deepEqual(row.refund_preparations,[{trade_id:p.trade_id,status:'waiting_for_lock'}]);
 assert.deepEqual(Object.keys(p.commands).sort(),['old_recreate','old_requeue','other_recreate','other_requeue']);
 for(const [name,result] of Object.entries(p.commands)) {
  const old=name.startsWith('old_'),event=old?p.accept:p.other_accept,take=old?p.take:p.other_take;
  assert.equal(result.exit_code,old?1:0);const [start,end]=result.window_utc;assert(start<=end);
  assert(end<Math.min(Number(p.order.expires_at),Number(take.expires_at),Number(event.expires_at),Number(event.payload.reservation_deadline)));
  if(old)assert(result.stdout_empty&&result.local_rejected);
 }
 assert.deepEqual(p.commands.other_recreate.result.event,p.other_accept);assert.equal(p.commands.other_requeue.result.changed,true);
 assert.equal(p.sent.events_acked,1);
 for(const [before,after] of p.deliveries_before.map((v,i)=>[v,p.deliveries_after[i]])) {
  assert.deepEqual(before.filter(r=>r.inner.event_id===p.accept.event_id),after.filter(r=>r.inner.event_id===p.accept.event_id));
  for(const entry of [...before,...after])await transport(entry,p.take.payload.contact);
 }
 assert(p.deliveries_after.flat().length>p.deliveries_before.flat().length);
 for(const name of ['refund-post-inventory-reorg','refund-reconfirmed-order-stays-closed']) {
  const stage=p.stages.find(s=>s.stage===name);assert(stage);
  for(const row of stage.cycles[0])assert(row.safety_paused_trades>=1);
 }
 assert.equal(p.no_extra_quotes_or_broadcasts,true);assert.deepEqual(p.broadcasts_before,{bitcoin:2,purity:2});
 assert.equal(p.mempools_empty,true);assert(p.before_refund.every(s=>!s.secret_exposure_possible&&!s.observed_secret));
 const groups=[...p.negotiation_stages,...p.stages];
 for(const stage of groups)for(const rows of stage.cycles)for(const row of rows) {
  assert.equal(row.backend_errors,0);
  for(const field of ['first_redeem_preparations','second_redeem_preparations','first_redeem_dispatches','second_redeem_dispatches'])assert.deepEqual(row[field],[]);
 }
}
function open(disk,party,p) {
 snapshots++;assert.equal(disk.pending,null);assert.equal(disk.current_digest,disk.actual_digest);
 assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
 const [epoch,rows,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);
 assert.deepEqual(disk.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(disk.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const key=Buffer.alloc(32,41+party),decode=(aad,sealed)=>JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(rows.map(([id,rev,sealed])=>[id,decode(['state',id,rev],sealed)]));
 for(const [id,state] of states) {
  walk(state);assert.notEqual(state.secret_exposure_possible,true);assert.equal(state.observed_secret,undefined);
  for(const field of ['queued_first_redeem','queued_second_redeem','recovery_only'])assert.notEqual(state[field],true);
  assert.equal(state.queued_first_redeem,undefined);assert.equal(state.queued_second_redeem,undefined);
  if(id!==p.trade_id)assert.notEqual(state.funding_released,true);
 }
 const actions=outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,payload:decode(['action',trade,id],sealed)}));actions.forEach(a=>walk(a.payload));
 return {states,actions};
}
async function check(p) {
 const initial=snapshots;await basic(p);
 const views=Object.fromEntries(Object.entries(p.snapshots).map(([name,pair])=>[name,pair.map((d,i)=>open(d,i,p))]));
 const baseline=views.before_approval[0].states.get(p.order.event_id);
 const revision=p.snapshots.before_approval[0].trades.find(r=>r.id===p.order.event_id).revision;
 const original=views.before_second_funding;
 for(const [name,pair] of Object.entries(views)) {
  const resolved=names.indexOf(name)>=3,closed=names.indexOf(name)>=7,order=pair[0].states.get(p.order.event_id);
  assert.deepEqual(order.inventory,closed?p.closed.inventory:resolved?p.approved.inventory:p.before.inventory);
  assert.equal(p.snapshots[name][0].trades.find(r=>r.id===p.order.event_id).revision,revision+Number(resolved)+Number(closed));
  if(resolved) {
   const record=order.maker_inventory_resolutions[p.trade_id];assert.equal(record.resolution,'RefundConfirmed');
   assert.equal(record.kind,'regtest-maker-inventory-resolution-v1');assert.equal(record.order_id,p.order.event_id);
   assert.equal(record.trade_id,p.trade_id);assert.equal(record.take_id,p.take.event_id);assert.equal(record.accept_event_id,p.accept.event_id);
   assert.equal(record.agreement_id,p.accept.payload.agreement_id);assert.equal(record.review.outcome,'Refunded');
   const policy={min_confirmations:3,min_chainwork_delta:6,max_recent_reorg_depth:0,max_age:30};
   assert.deepEqual(record.review.policy,{first:policy,second:policy,max_clock_uncertainty:0});
   assert.equal(record.review.utc_lower,record.review.utc_upper);
   for(const leg of ['first','second']) {
    const evidence=record.review[leg],refund=p.refunds[leg],term=p.accept.payload.settlement[leg];
    for(const [field,expected] of [['profile',term.chain_profile],['tip',refund.tip.bestblockhash],
     ['funding_txid',refund.funding_txid],['spending_txid',refund.raw.txid],['spending_block',refund.confirmed.blockhash]])
     assert.equal(Buffer.from(evidence[field]).toString('hex'),expected);
    assert.equal(evidence.funding_vout,0);assert.equal(evidence.refund,true);
    assert.equal(evidence.confirmations,refund.confirmed.confirmations);assert.equal(evidence.recent_reorg_depth,0);
    assert.equal(BigInt('0x'+Buffer.from(evidence.chainwork_delta).toString('hex')),BigInt(evidence.confirmations)*2n);
    assert(evidence.observed_utc<=record.review.utc_upper&&record.review.utc_upper-evidence.observed_utc<=30);
   }
   assert.deepEqual(record,views.committed_after_kill[0].states.get(p.order.event_id).maker_inventory_resolutions[p.trade_id]);
   const normalized=structuredClone(order);normalized.inventory=baseline.inventory;delete normalized.maker_inventory_resolutions;
   assert.deepEqual(normalized,baseline);
  } else assert.deepEqual(order,baseline);
  for(const party of [0,1])for(const [id,state] of pair[party].states) {
   if(id===p.order.event_id)continue;
   const base=original[party].states.get(id);assert(base);
   if(id!==p.trade_id) {assert.deepEqual(state,base);continue;}
   assert.deepEqual(state.signed_agreement_transcript,base.signed_agreement_transcript);
   assert.deepEqual(state.ready_event,p.ready[party]);assert.equal(state.ready_sent,true);assert.equal(state.watch_installed,true);
   assert.deepEqual(state.watch_plan,base.watch_plan);
   assert.deepEqual(state.frozen_funding,base.frozen_funding);
   assert.deepEqual(state.initiator_secret,base.initiator_secret);
   if(p.funded_abort&&names.indexOf(name)>=1) {
    verifyFundedAbortHistory(p.funded_abort,p.trade_id,party,state,pair[party].actions);
   }
   if(names.indexOf(name)>=3)assert.deepEqual(state.refund_attempts,views.before_approval[party].states.get(id).refund_attempts);
   if(names.indexOf(name)>=1)assert.equal(state.funding_released,true);
   if(!closed)assert.deepEqual(state.watch_reorg_pending,{first:false,second:false});
   else assert.equal(state.watch_reorg_pending[p.risk_leg],true);
  }
  for(const party of [0,1]) {
   const originalActions=views.before_approval[party].actions;
   if(names.indexOf(name)>=3&&names.indexOf(name)<=5)assert.deepEqual(pair[party].actions,originalActions);
  }
 }
 assert.equal(snapshots-initial,18);assert.equal(secrets.size,2);
 snapshots+=verifyRefundInventoryCheckpoints(p,walk,true);
 snapshots+=verifyNativeInventoryCheckpoints(p,walk,true);
 assert.deepEqual([...secrets].map(s=>hash(Buffer.from(s,'hex'))).sort(),
  [p.accept.payload.settlement.secret_hash,p.other_accept.payload.settlement.secret_hash].sort());
}
function rewriteState(disk,party,id,mutate) {
 const row=disk.sealed_rows[1].find(([storage])=>storage===id),key=Buffer.alloc(32,41+party);
 const aad=Buffer.from(JSON.stringify(['state',id,row[1]])),old=Buffer.from(row[2],'hex');
 const state=JSON.parse(decryptXChaCha(key,aad,old));mutate(state);
 const cipher=createCipheriv('chacha20-poly1305',hchacha20(key,old.subarray(0,16)),Buffer.concat([Buffer.alloc(4),old.subarray(16,24)]),{authTagLength:16});cipher.setAAD(aad);
 row[2]=Buffer.concat([old.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 disk.trades.find(r=>r.id===id).sealed_digest=hash(Buffer.from(row[2]));disk.current_digest=disk.actual_digest=hash(Buffer.from(JSON.stringify(disk.sealed_rows)));
}
async function publicCheck(v) {
 assert.deepEqual(project(v),v);assert.equal(hash(Buffer.from(JSON.stringify(v.report))),v.verification.public_body_sha256);
 await basic(v.report);assert.equal(v.verification.snapshots_decrypted,v.report.native_inventory_checkpoints?69:v.report.inventory_checkpoints?49:18);assert.equal(v.verification.native_secret_count,2);
 assert(v.verification.private_rows_removed&&v.verification.public_preimages_absent);
}
function reset(){events.clear();secrets.clear();snapshots=hpke=fundingChecks=refundChecks=headerChecks=0;}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),p=JSON.parse(raw);await check(p);
  const negatives=[['signature',v=>{v.accept.signature='00'.repeat(64);}],
   ['refund-signature',v=>{const r=v.refunds.first.raw,b=Buffer.from(r.hex,'hex');assert.equal(b[80],3);assert.equal(b[82],0x30);b[86]^=1;r.hex=b.toString('hex');v.refunds.first.confirmed.hex=r.hex;}],
   ['headers',v=>{v.refunds.first.headers[2]='00'.repeat(80);}],
   ['other-reservation',v=>{v.approved.inventory.trades[v.other_trade_id].resolution='RefundConfirmed';}],
   ['supervisor',v=>{v.supervised_records.find(r=>r.event==='agent_exited').exit_code=0;}],
   ['pending-accept',v=>{v.snapshots.final[0].outbox.find(r=>r.id===v.accept.event_id).sent=1;}],
   ['authenticated-exposure',v=>rewriteState(v.snapshots.final[0],0,v.trade_id,s=>{s.secret_exposure_possible=true;})],
   ['authenticated-other',v=>rewriteState(v.snapshots.final[0],0,v.other_trade_id,s=>{s.watch_installed=true;})],
   ['authenticated-watch',v=>rewriteState(v.snapshots.final[0],0,v.trade_id,s=>{s.watch_plan.first.from_height=(BigInt(s.watch_plan.first.from_height)+1n).toString();})],
   ['authenticated-inventory',v=>rewriteState(v.snapshots.final[0],0,v.order.event_id,s=>{s.inventory.reserved=0;})],
   ['authenticated-record',v=>rewriteState(v.snapshots.final[0],0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].resolution='Settled';})]];
  if(p.funded_abort)negatives.push(
   ['funded-abort-view',v=>{v.funded_abort.view_after.pending_count=0;}],
   ['funded-abort-inventory',v=>{v.funded_abort.inventory_after.reserved=0;}],
   ['funded-abort-unspent',v=>{v.funded_abort.unspent.second=null;}],
   ['funded-abort-delivery',v=>{v.funded_abort.deliveries[0][1]=[];}],
   ['authenticated-funded-abort',v=>rewriteState(v.snapshots.final[0],0,v.trade_id,s=>{s.local_abort_event_id='00'.repeat(32);})],
   ['authenticated-funded-ack',v=>rewriteState(v.snapshots.final[1],1,v.trade_id,s=>{s.local_abort_ack_event_id='00'.repeat(32);})],
   ...[0,1].map(party=>['funded-control-outbox-unsent-'+party,v=>{
    const disk=v.snapshots.final[party],id=(party===0?v.funded_abort.abort:v.funded_abort.ack).event_id;
    disk.outbox.find(a=>a.trade===v.trade_id&&a.id===id).sent=0;
    disk.sealed_rows[2].find(a=>a[0]===v.trade_id&&a[1]===id)[3]=0;
    disk.current_digest=disk.actual_digest=hash(Buffer.from(JSON.stringify(disk.sealed_rows)));
   }]));
  if(p.inventory_checkpoints)negatives.push(
   ['checkpoint-phase',v=>{v.inventory_checkpoints.rows[0].phase='after_finish';}],
   ['checkpoint-revision',v=>{v.inventory_checkpoints.rows[3].final_disk.trades.find(r=>r.id===v.order.event_id).revision++;}],
   ['checkpoint-approval',v=>{v.inventory_checkpoints.rows[4].denied.approval_calls=0;}],
   ['checkpoint-chain-evidence',v=>{v.inventory_checkpoints.rows[0].denied.review.second.spending_block.fill(0);}],
   ['authenticated-checkpoint-other',v=>rewriteState(v.inventory_checkpoints.rows[0].final_disk,0,v.other_trade_id,s=>{s.watch_installed=true;})],
   ['authenticated-checkpoint-record',v=>rewriteState(v.inventory_checkpoints.rows[0].final_disk,0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].review.first.refund=false;})],
   ['authenticated-checkpoint-exposure',v=>rewriteState(v.inventory_checkpoints.rows[0].final_disk,0,v.trade_id,s=>{s.secret_exposure_possible=true;})]);
  if(p.native_inventory_checkpoints)negatives.push(...nativeInventoryNegatives(v=>v,rewriteState));
  for(const [name,mutate] of negatives){const v=structuredClone(p);mutate(v);let rejected=false;try{await check(v);}catch{rejected=true;}assert(rejected,'negative case accepted: '+name);}
  reset();await check(p);const published=project(p),encoded=JSON.stringify(published);for(const secret of secrets)assert(!encoded.includes(secret));
  console.log(JSON.stringify({report:published,verification:{private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),
   snapshots_decrypted:snapshots,unique_signed_events:events.size,native_secret_count:secrets.size,
   hpke_decode_checks:hpke,funding_signature_checks:fundingChecks,refund_signature_checks:refundChecks,
   header_pow_checks:headerChecks,negative_cases_rejected:negatives.map(([name])=>name),private_rows_removed:true,public_preimages_absent:true}}));
 } else if(process.argv[2]==='--public-report') {
  const v=JSON.parse(readFileSync(process.argv[3]));await publicCheck(v);
  const negatives=[['signature',p=>{p.accept.signature='00'.repeat(64);}],['headers',p=>{p.refunds.second.headers[3]='00'.repeat(80);}],
   ['other-reservation',p=>{p.approved.inventory.trades[p.other_trade_id].resolution='RefundConfirmed';}],
   ['pending-accept',p=>{p.snapshots.final[0].outbox.find(r=>r.id===p.accept.event_id).sent=1;}],
   ['supervisor',p=>{p.supervised_records.find(r=>r.event==='agent_exited').exit_code=0;}],
   ['reorg-protection',p=>{p.closed.inventory.closed=false;}]];
  if(v.report.funded_abort)negatives.push(
   ['funded-abort-view',p=>{p.funded_abort.view_after.pending_count=0;}],
   ['funded-abort-inventory',p=>{p.funded_abort.inventory_after.reserved=0;}],
   ['funded-abort-unspent',p=>{p.funded_abort.unspent.second=null;}],
   ['funded-abort-delivery',p=>{p.funded_abort.deliveries[0][1]=[];}]);
  if(v.report.inventory_checkpoints)negatives.push(
   ['checkpoint-phase',p=>{p.inventory_checkpoints.rows[0].phase='after_finish';}],
   ['checkpoint-approval',p=>{p.inventory_checkpoints.rows[4].denied.approval_calls=0;}],
   ['checkpoint-refusal',p=>{p.inventory_checkpoints.rows[1].refusal.disk_unchanged=false;}],
   ['checkpoint-chain-evidence',p=>{p.inventory_checkpoints.rows[0].denied.review.second.spending_block.fill(0);}]);
  if(v.report.native_inventory_checkpoints)negatives.push(...nativeInventoryNegatives(p=>p));
  for(const [,mutate] of negatives){const bad=structuredClone(v);mutate(bad.report);bad.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(bad.report)));let rejected=false;try{await publicCheck(bad);}catch{rejected=true;}assert(rejected);}
  reset();await publicCheck(v);
  console.log(JSON.stringify({status:'passed',reverse:v.report.reverse,risk_leg:v.report.risk_leg,
   public_negative_cases_rejected:negatives.map(([name])=>name),funding_signature_checks:fundingChecks,
   refund_signature_checks:refundChecks,header_pow_checks:headerChecks,hpke_decode_checks:hpke,private_proof:'requires local regtest rerun'}));
 } else throw Error('mode required');
} catch(error) {
 console.error('native refund inventory verification rejected');
 if(error.message?.startsWith('negative case accepted: '))console.error(error.message);
 const frame=error.stack?.split('\n').find(line=>line.trim().startsWith('at '));if(frame)console.error(frame.trim());process.exitCode=1;
}

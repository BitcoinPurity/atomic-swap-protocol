import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {verifyFunding,htlcScript} from './verify_funding_preparation.mjs';
import {parse,verifySignatures} from './verify_emergency_funding_cancel.mjs';
import {verifyCancelInventoryCheckpoints} from './verify_cancel_inventory_checkpoint.mjs';
import {verifyNativeInventoryCheckpoints,nativeInventoryNegatives} from './verify_native_inventory_checkpoints.mjs';
import {verifyRefund} from './verify_emergency_refund.mjs';
const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex'),double=b=>sha(sha(b)),jcs=v=>Buffer.from(canonicalize(v));
const rawTagged=(tag,b)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,b]));};
const tagged=(tag,v)=>rawTagged(tag,jcs(v));
const names=['before_cancel','before_decision','before_approval','committed_after_kill','after_supervision',
 'after_withdrawal','after_replay_checks','after_reorg','final'];
const events=new Set(),secrets=new Set();let snapshots=0,hpke=0,fundingChecks=0,refundChecks=0,headerChecks=0,lateRefundChecks=0,counterpartyRefundFee;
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
async function transport(entry,contact) {
 walk(entry);const {payload:p,event_id,signature,...H}=entry.outer;
 assert.equal(H.message_type,'PRIVATE');assert.equal(p.recipient_mailbox,contact.recipient_mailbox);assert.equal(p.recipient_key_id,contact.recipient_key_id);
 for(const f of ['author_pubkey','network_context','created_at','expires_at'])assert.equal(H[f],entry.inner[f]);
 assert.equal(p.padding_mode,'bucket-1024');const {enc,ciphertext,...M}=p,key=Buffer.alloc(32);key[31]=22;
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
 const recipientKey=await suite.kem.importKey('raw',key,false);
 const context=await suite.createRecipientContext({recipientKey,enc:Buffer.from(enc,'hex'),
  info:jcs({domain:'Purity/Private/v1',network_context:H.network_context,...M})});
 const plain=Buffer.from(await context.open(Buffer.from(ciphertext,'base64url'),jcs({header:H,encryption:M,enc})));
 const size=plain.readUInt32BE();assert(size<=16384&&size+4<=plain.length);assert.equal(plain.length%1024,0);
 assert(plain.subarray(size+4).every(b=>b===0));assert(jcs(entry.inner).equals(plain.subarray(4,size+4)));hpke++;
}
function cancellation(p) {
 const e=p.cancellation,saved=p[e.leg+'_funding'],original=parse(saved.frozen_funding.raw_hex,2),tx=parse(e.raw.hex,1);
 assert.equal(e.chain,p.buy?'bitcoin':'purity');assert.equal(e.leg,p.reverse?'second':'first');
 assert.equal(e.funding.txid,saved.frozen_funding.txid);assert.equal(e.funding.hex,saved.frozen_funding.raw_hex);
 assert.equal(e.confirmed.hex,e.raw.hex);assert.equal(e.confirmed.txid,e.raw.txid);
 assert.equal(Buffer.from(double(tx.base)).reverse().toString('hex'),e.raw.txid);
 assert.deepEqual(tx.inputs.map(i=>i.outpoint),original.inputs.map(i=>i.outpoint));assert.equal(tx.inputs.length,1);
 assert.equal(e.input_transaction.txid,saved.frozen_funding.prevouts[0].txid);
 assert.equal(e.funding.vin[0].txid,e.input_transaction.txid);assert.equal(e.funding.vin[0].vout,0);
 const prev=saved.frozen_funding.prevouts[0];assert.equal(prev.script_pubkey,e.input_transaction.vout[0].scriptPubKey.hex);
 assert.equal(prev.amount_sat,'5000000000');assert.equal(e.input_transaction.vout[0].value,50);
 assert.equal(tx.outputs[0].script.toString('hex'),e.return_script);
 assert(tx.outputs[0].script.equals(original.outputs[1].script));
 assert(tx.outputs[0].value.readBigUInt64LE()>=BigInt(e.quote_policy.min_net_amount_sat));
 const fee=verifySignatures(tx,saved.frozen_funding.prevouts,'cancellation');
 const originalFee=verifySignatures(original,saved.frozen_funding.prevouts,'original funding');
 assert(fee>=originalFee+BigInt(e.quote_policy.min_fee_increment_sat));assert(fee<=BigInt(e.quote_policy.max_fee_sat));
 assert.deepEqual(e.quote_policy,{target_blocks:2,max_fee_sat:10000,min_fee_increment_sat:1000,min_net_amount_sat:546,max_quote_age_seconds:30});
 const size=Buffer.from(e.raw.hex,'hex').length;assert(fee>=BigInt(Math.ceil((tx.base.length*3+size)/4)*2));refundChecks++;
}
function lateRefund(raw,term,fundingTxid,secretHash) {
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
 assert(fee>=BigInt(Math.ceil((base.length*3+bytes.length)/4)*2));lateRefundChecks++;
 return fee;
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
 return {delta:BigInt(chain.length-height)*2n,tip:ids.at(-1)};
}
async function basic(p) {
 verifyCancelInventoryCheckpoints(p,walk);
 if(p.native_inventory_checkpoints)assert.equal(p.native_inventory_checkpoints.resolution,'CancelConfirmed');
 verifyNativeInventoryCheckpoints(p,walk);
 lateBasic(p);
 counterpartyBasic(p);
 assert.equal(p.scope,'native-cancel-inventory-v1');assert.equal(typeof p.reverse,'boolean');assert.equal(typeof p.buy,'boolean');
 assert.equal(p.risk_leg,p.reverse?'second':'first');assert.equal(p.order.payload.side,p.buy?'BUY':'SELL');assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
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
  trades:{[p.trade_id]:expected(p.take,'CancelConfirmed'),[p.other_trade_id]:expected(p.other_take,null)}});
 assert.deepEqual(p.closed.inventory,{...p.approved.inventory,closed:true});
 assert.deepEqual(p.approved.accepted,p.before.accepted);assert.deepEqual(p.closed.accepted,p.before.accepted);
 for(const chain of ['bitcoin','purity']) {
  const profile=p.chain_profiles[chain];assert.equal(profile.chain,chain);assert.equal(profile.network,'regtest');assert.equal(profile.runtime_enabled,true);
  assert.equal(tagged('Purity/ChainProfile/v1',profile),terms.context[chain==='purity'?'base_chain_profile':'quote_chain_profile']);
 }
 for(const leg of ['first','second']) {
  const saved=p[leg+'_funding'];if(saved===null){assert.equal(leg,'second');assert.equal(p.reverse,false);continue;}
  const term=terms[leg];verifyFunding(saved,BigInt(term.amount),htlcScript(term,terms.secret_hash));fundingChecks++;
 }
 cancellation(p);headers(p.cancellation,p.chain_profiles[p.cancellation.chain],terms[p.risk_leg]);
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
 p.supervised_cycles.forEach((row,i)=>assert.deepEqual(row.maker_cancel_inventory,
  [{trade_id:p.trade_id,status:{resolution:'CancelConfirmed',already_recorded:Boolean(i)}}]));
 for(const name of ['cancel-before-candidate-inventory-rejected','cancel-mempool-inventory-rejected','cancel-insufficient-depth-rejected']) {
  const stage=p.stages.find(s=>s.stage===name);assert(stage);
  for(const row of stage.cycles[0])assert.deepEqual(row.maker_cancel_inventory,[{trade_id:p.trade_id,status:'resolution_rejected'}]);
 }
 const nonmaker=p.stages.find(s=>s.stage==='cancel-non-maker-inventory-rejected');assert(nonmaker);
 for(const row of nonmaker.cycles[1])assert.deepEqual(row.maker_cancel_inventory,[{trade_id:p.trade_id,status:'resolution_rejected'}]);
 const prepared=p.stages.find(s=>s.stage==='cancel-native-request-prepared-and-broadcast');assert(prepared);
 assert(prepared.cycles[0].some(r=>r.cancel_preparations.some(v=>v.status==='cancel_requested')));
 assert(prepared.cycles[0].some(r=>r.cancel_preparations.some(v=>v.status?.queued===p.cancellation.raw.txid)));
 assert(prepared.cycles[0].some(r=>r.cancel_dispatches.some(v=>v.status==='cancel_in_mempool')));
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
 for(const name of ['cancel-post-inventory-reorg','cancel-reconfirmed-order-stays-closed']) {
  const stage=p.stages.find(s=>s.stage===name);assert(stage);
  for(const row of stage.cycles[0])assert(row.safety_paused_trades>=1);
 }
 assert.equal(p.no_extra_quotes_or_broadcasts,true);assert.deepEqual(p.broadcasts_before,p.reverse?{bitcoin:p.buy?2:1,purity:p.buy?1:2}:{bitcoin:p.buy?2:0,purity:p.buy?0:2});
 assert.equal(p.mempools_empty,true);
 const groups=[...p.negotiation_stages,...p.stages];
 for(const stage of groups)for(const rows of stage.cycles)for(const row of rows) {
  assert.equal(row.backend_errors,0);
  for(const field of ['first_redeem_preparations','second_redeem_preparations','first_redeem_dispatches','second_redeem_dispatches'])assert.deepEqual(row[field],[]);
 }
}
function lateBasic(p) {
 const late=p.late;if(!late)return;
 assert.equal(late.scope,'native-cancel-late-refund-v1');
 const term=p.accept.payload.settlement[p.risk_leg],profile=p.chain_profiles[p.cancellation.chain];
 assert.equal(late.original.raw.txid,p.cancellation.funding.txid);
 assert.equal(late.original.raw.hex,p.cancellation.funding.hex);
 for(const evidence of [late.original,late.refund]) {
  assert.equal(evidence.raw.hex,evidence.confirmed.hex);assert.equal(evidence.raw.txid,evidence.confirmed.txid);
  headers(evidence,profile,term);
 }
 lateRefund(late.refund.raw,term,p.cancellation.funding.txid,p.accept.payload.settlement.secret_hash);
 assert(late.immature_tip.mediantime<=Number(term.refund_locktime));
 assert(late.mature_tip.mediantime>Number(term.refund_locktime));
 assert.deepEqual(late.quote_policy,{target_blocks:2,max_fee_sat:1000,min_fee_increment_sat:1,min_net_amount_sat:546,max_quote_age_seconds:30});
 const maturityHeader=late.refund.headers[late.mature_tip.blocks];assert(maturityHeader);
 assert.equal(Buffer.from(double(Buffer.from(maturityHeader,'hex'))).reverse().toString('hex'),late.mature_tip.bestblockhash);
 const recent=late.refund.headers.slice(late.mature_tip.blocks-10,late.mature_tip.blocks+1)
  .map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
 assert.equal(recent[5],late.mature_tip.mediantime);
 assert.deepEqual(Object.keys(late.snapshots),['original_confirmed','waiting_for_lock','ordinary_rejected','refund_in_mempool','refund_confirmed','final']);
 assert.deepEqual(late.quotes_after,p.fee_quotes_before);
 assert.deepEqual(late.broadcasts_after,{...p.broadcasts_before,[p.cancellation.chain]:p.broadcasts_before[p.cancellation.chain]+1});
 assert(late.permission_withdrawn&&late.no_rebroadcast_after_restart);
 const original=late.stages.find(s=>s.stage==='cancel-late-original-confirmed');assert(original);
 for(const row of original.cycles[0])assert.deepEqual(row.cancel_dispatches,[{trade_id:p.trade_id,status:'original_confirmed_needs_refund'}]);
 const waiting=late.stages.find(s=>s.stage==='cancel-late-refund-before-maturity');assert(waiting);
 for(const row of waiting.cycles[0])assert.deepEqual(row.refund_preparations,[{trade_id:p.trade_id,status:'waiting_for_lock'}]);
 const rejected=late.stages.find(s=>s.stage==='cancel-late-ordinary-refund-risk-rejected');assert(rejected);
 for(const row of rejected.cycles[0])assert.deepEqual(row.refund_preparations,[{trade_id:p.trade_id,status:'local_policy_rejected'}]);
 const cli=late.cli;assert(cli.imported.recovery_only&&cli.imported.pending_count===0);
 assert.equal(cli.denied_prepare.result.status,'not_approved');assert.equal(cli.denied_dispatch.result.dispatch.state,'not_approved');
 assert.equal(cli.prepared.result.status,'staged');assert.equal(cli.prepared.result.txid,late.refund.raw.txid);
 assert.equal(cli.sent.result.dispatch.state,'broadcast');assert.equal(cli.sent.result.dispatch.outcome.state,'accepted');
 assert.equal(cli.sent.result.dispatch.outcome.txid,late.refund.raw.txid);
 for(const name of ['confirmed','restarted']) {
  assert(cli[name].recovery_only&&cli[name].pending_count===0&&cli[name].emergency_refund_count===1);
  assert.equal(cli[name].dispatch.state,'observed');assert.equal(cli[name].dispatch.status.state,'confirmed_spend');
  assert.equal(cli[name].dispatch.status.txid,late.refund.raw.txid);assert.equal(cli[name].dispatch.status.refund,true);
 }
 assert.deepEqual(late.refund.headers.slice(0,late.original.headers.length),late.original.headers);
 const record={body:cli.prepared.review.review,context:cli.prepared.review.context,raw_hex:late.refund.raw.hex,txid:late.refund.raw.txid};
 assert.equal(record.body.chain.tip.hash,late.mature_tip.bestblockhash);
 assert.equal(record.body.chain.tip.mtp,String(late.mature_tip.mediantime));
 assert.equal(record.body.chain.tip.height,String(late.mature_tip.blocks));
 assert.equal(record.body.chain.tip.chainwork,late.mature_tip.chainwork);
 assert.equal(record.body.chain.funding_block,late.original.confirmed.blockhash);
 assert.equal(record.body.chain.funding_confirmations,String(late.mature_tip.blocks-late.original.tip.blocks+late.original.confirmed.confirmations));
 verifyRefund(record,term,p.accept.payload.settlement.secret_hash);
 assert.equal(record.body.trade_id,p.trade_id);assert.equal(record.body.agreement_id,p.accept.payload.agreement_id);
 assert.equal(record.body.leg,p.risk_leg);
 for(const name of ['denied_dispatch','sent']) {
  const approval=cli[name].review;assert.equal(approval.status,'awaiting_approval');
  assert.equal(approval.review.operation,'emergency_refund_dispatch');
  assert.match(approval.review.approval_nonce,/^[0-9a-f]{64}$/);
  assert.equal(approval.context,tagged('Purity/LocalEmergencyDispatch/v1',approval.review));
  assert.equal(approval.review.candidate.txid,record.txid);assert.equal(approval.review.max_fee_sat,'1000');
 }
 assert.notEqual(cli.denied_dispatch.review.review.approval_nonce,cli.sent.review.review.approval_nonce);
 assert.deepEqual(Object.keys(late.recovery_snapshots),['imported','staged','broadcast','confirmed','final']);
 for(const stage of late.stages)for(const rows of stage.cycles)for(const row of rows) {
  assert.equal(row.backend_errors,0);
  for(const field of ['first_redeem_preparations','second_redeem_preparations','first_redeem_dispatches','second_redeem_dispatches'])assert.deepEqual(row[field],[]);
 }
}
function counterpartyBasic(p) {
 const c=p.counterparty;if(!c)return;
 assert(p.reverse&&p.late);assert.equal(c.scope,'native-cancel-counterparty-refund-v1');
 assert.equal(c.leg,'first');assert.equal(c.chain,p.buy?'purity':'bitcoin');
 const terms=p.accept.payload.settlement,term=terms.first;
 assert.equal(c.original.raw.hex,p.first_funding.frozen_funding.raw_hex);
 assert.equal(c.original.raw.txid,p.first_funding.frozen_funding.txid);
 for(const evidence of [c.original,c.refund]) {
  assert.equal(evidence.raw.hex,evidence.confirmed.hex);assert.equal(evidence.raw.txid,evidence.confirmed.txid);
  headers(evidence,p.chain_profiles[c.chain],term);
 }
 counterpartyRefundFee=lateRefund(c.refund.raw,term,c.original.raw.txid,terms.secret_hash);
 assert.deepEqual(c.refund.headers.slice(0,c.original.headers.length),c.original.headers);
 assert(c.immature_tip.mediantime<=Number(term.refund_locktime));
 assert(c.mature_tip.mediantime>Number(term.refund_locktime));
 const rawHeaders=c.refund.headers.slice(0,c.mature_tip.blocks+1),last=Buffer.from(rawHeaders.at(-1),'hex');
 assert.equal(Buffer.from(double(last)).reverse().toString('hex'),c.mature_tip.bestblockhash);
 const recent=rawHeaders.slice(-11).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
 assert.equal(recent[5],c.mature_tip.mediantime);
 assert.deepEqual(c.quote_policy,p.late.quote_policy);
 assert.deepEqual(c.quotes_after,{...p.late.quotes_after,[c.chain]:p.late.quotes_after[c.chain]+1});
 assert.deepEqual(c.broadcasts_after,{...p.late.broadcasts_after,[c.chain]:p.late.broadcasts_after[c.chain]+1});
 assert(c.permission_withdrawn&&c.no_rebroadcast_after_restart);
 assert.deepEqual(Object.keys(c.snapshots),['before_permission','waiting_for_lock','refund_in_mempool','refund_confirmed','final']);
 assert.deepEqual(c.stages.map(s=>s.stage),['cancel-counterparty-refund-before-maturity',
  'cancel-counterparty-refund-prepared-and-broadcast','cancel-counterparty-refund-confirmed-permission-withdrawn',
  'cancel-counterparty-refund-restart-no-new-authority']);
 for(const row of c.stages[0].cycles[1])assert.deepEqual(row.refund_preparations,[{trade_id:p.trade_id,status:'waiting_for_lock'}]);
 const prepared=c.stages[1].cycles[1].flatMap(row=>row.refund_preparations);
 assert.deepEqual(prepared,[{trade_id:p.trade_id,status:{queued:c.refund.raw.txid}}]);
 const dispatches=c.stages[1].cycles[1].flatMap(row=>row.refund_dispatches);
 assert.deepEqual(dispatches,[{trade_id:p.trade_id,status:'broadcast_accepted'},
  ...Array(c.stages[1].cycles[1].length-2).fill({trade_id:p.trade_id,status:'in_mempool'})]);
 for(const stage of c.stages.slice(2))for(const row of stage.cycles[1])assert.deepEqual(row.refund_dispatches,[{trade_id:p.trade_id,status:'confirmed'}]);
 for(const stage of c.stages)for(const rows of stage.cycles)for(const row of rows) {
  assert.equal(row.backend_errors,0);
  for(const field of ['first_redeem_preparations','second_redeem_preparations','first_redeem_dispatches','second_redeem_dispatches'])assert.deepEqual(row[field],[]);
 }
 for(const stage of c.stages.slice(2))for(const rows of stage.cycles)for(const row of rows)assert.deepEqual(row.refund_preparations,[]);
}
function open(disk,party,p,isolated=false) {
 snapshots++;assert.equal(disk.pending,null);assert.equal(disk.current_digest,disk.actual_digest);
 assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
 const [epoch,rows,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);
 assert.deepEqual(disk.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(disk.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const key=Buffer.alloc(32,41+party),decode=(aad,sealed)=>JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(rows.map(([id,rev,sealed])=>[id,decode(['state',id,rev],sealed)]));
 for(const [id,state] of states) {
  walk(state);assert.notEqual(state.secret_exposure_possible,true);assert.equal(state.observed_secret,undefined);
  for(const field of ['queued_first_redeem','queued_second_redeem'])assert.notEqual(state[field],true);
  if(isolated)assert.equal(state.recovery_only,true);else assert.notEqual(state.recovery_only,true);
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
 const original=views.before_cancel;
 const makerSource=views.before_approval[0].states.get(p.trade_id),takerSource=views.before_approval[1].states.get(p.trade_id);
 const abort=makerSource.local_abort_event,ack=takerSource.local_abort_ack_event;
 assert.equal(abort.message_type,'ABORT');assert.equal(abort.author_pubkey,p.order.author_pubkey);
 assert.equal(abort.payload.trade_id,p.trade_id);assert.equal(abort.payload.agreement_id,p.accept.payload.agreement_id);
 assert.equal(abort.payload.phase,p.reverse?'WAIT_PARTICIPANT_CONFIRMATIONS':'WAIT_INITIATOR_CONFIRMATIONS');
 assert.deepEqual(takerSource.peer_abort_event,abort);assert.deepEqual(makerSource.peer_abort_ack_event,ack);
 assert.equal(ack.message_type,'ABORT_ACK');assert.equal(ack.author_pubkey,p.take.author_pubkey);assert.equal(ack.payload.abort_id,abort.event_id);
 assert.equal(ack.payload.trade_id,p.trade_id);assert.equal(ack.payload.agreement_id,p.accept.payload.agreement_id);
 assert.equal(makerSource.funding_cancel_requested,true);
 assert.equal(makerSource.funding_cancel_record.funding_txid,p.cancellation.funding.txid);
 assert.equal(makerSource.funding_cancel_record.agreement_id,p.accept.payload.agreement_id);
 assert.equal(makerSource.funding_cancel.raw_hex,p.cancellation.raw.hex);assert.equal(makerSource.funding_cancel.txid,p.cancellation.raw.txid);
 for(const [name,pair] of Object.entries(views)) {
  const resolved=names.indexOf(name)>=3,closed=names.indexOf(name)>=7,order=pair[0].states.get(p.order.event_id);
  assert.deepEqual(order.inventory,closed?p.closed.inventory:resolved?p.approved.inventory:p.before.inventory);
  assert.equal(p.snapshots[name][0].trades.find(r=>r.id===p.order.event_id).revision,revision+Number(resolved)+Number(closed));
  if(resolved) {
   const record=order.maker_inventory_resolutions[p.trade_id];assert.equal(record.resolution,'CancelConfirmed');
   assert.equal(record.kind,'regtest-maker-cancellation-resolution-v1');assert.equal(record.order_id,p.order.event_id);
   assert.equal(record.trade_id,p.trade_id);assert.equal(record.take_id,p.take.event_id);assert.equal(record.accept_event_id,p.accept.event_id);
   assert.equal(record.agreement_id,p.accept.payload.agreement_id);
   const sourceRevision=BigInt(record.swap_revision);
   assert(sourceRevision>=BigInt(p.snapshots.before_approval[0].trades.find(r=>r.id===p.trade_id).revision));
   assert(sourceRevision<=BigInt(p.snapshots.committed_after_kill[0].trades.find(r=>r.id===p.trade_id).revision));
   const policy={min_confirmations:3,min_chainwork_delta:6,max_recent_reorg_depth:0,max_age:30};
   assert.deepEqual(record.review.policy,{chain:policy,max_clock_uncertainty:0});
   assert.equal(record.review.utc_lower,record.review.utc_upper);
   const evidence=record.review.evidence,cancel=p.cancellation,term=p.accept.payload.settlement[p.risk_leg];
   for(const [field,expected] of [['profile',term.chain_profile],['tip',cancel.tip.bestblockhash],
    ['original_txid',cancel.funding.txid],['cancel_txid',cancel.raw.txid],['cancel_block',cancel.confirmed.blockhash]])
    assert.equal(Buffer.from(evidence[field]).toString('hex'),expected);
   assert.deepEqual(evidence.conflicting_inputs,[cancel.funding.txid===p.first_funding.frozen_funding.txid
    ?`${p.first_funding.frozen_funding.prevouts[0].txid}:0`:`${p.second_funding.frozen_funding.prevouts[0].txid}:0`]);
   assert.equal(evidence.confirmations,cancel.confirmed.confirmations);assert.equal(evidence.recent_reorg_depth,0);
   assert.equal(BigInt('0x'+Buffer.from(evidence.chainwork_delta).toString('hex')),BigInt(evidence.confirmations)*2n);
   assert(evidence.observed_utc<=record.review.utc_upper&&record.review.utc_upper-evidence.observed_utc<=30);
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
   if(names.indexOf(name)>=3) {
    const approvedState=views.before_approval[party].states.get(id);
    for(const field of ['funding_cancel','funding_cancel_record','funding_cancel_confirmed_blocks','local_abort_event','peer_abort_event','local_abort_ack_event','peer_abort_ack_event'])assert.deepEqual(state[field],approvedState[field]);
   }
   assert.equal(state.funding_released,base.funding_released);
   assert.equal(state.refund_attempts,undefined);assert.equal(state.funding_cancel_original_confirmed,undefined);
   if(!closed)assert.deepEqual(state.watch_reorg_pending,{first:false,second:false});
   else if(party===0)assert.equal(state.watch_reorg_pending[p.risk_leg],true);
  }
  for(const party of [0,1]) {
   const originalActions=views.before_approval[party].actions;
   if(names.indexOf(name)>=3&&names.indexOf(name)<=5)assert.deepEqual(pair[party].actions,originalActions);
  }
 }
 assert.equal(snapshots-initial,18);assert.equal(secrets.size,2);
 if(p.late) {
  const initialLate=snapshots,base=views.final;
  const lateViews=Object.fromEntries(Object.entries(p.late.snapshots).map(([name,pair])=>[name,pair.map((d,i)=>open(d,i,p))]));
  for(const [name,pair] of Object.entries(lateViews))for(const party of [0,1]) {
   assert.equal(p.late.snapshots[name][party].trades.length,p.snapshots.final[party].trades.length);
   if(party===0) {const old=pair[party].actions.find(a=>a.id===p.accept.event_id);assert(old);assert.equal(old.sent,0);}
   for(const [id,state] of pair[party].states) {
    const before=base[party].states.get(id);assert(before);
    if(id!==p.trade_id) {assert.deepEqual(state,before);continue;}
    for(const field of ['signed_agreement_transcript','ready_event','peer_ready_event','watch_plan','frozen_funding','initiator_secret',
      'funding_released','funding_cancel','funding_cancel_record','funding_cancel_confirmed_blocks',
      'local_abort_event','peer_abort_event','local_abort_ack_event','peer_abort_ack_event'])assert.deepEqual(state[field],before[field]);
    if(party===0) {
     assert.equal(state.watch_reorg_pending[p.risk_leg],true);
     assert.equal(state.funding_cancel_original_confirmed.original_txid,p.cancellation.funding.txid);
     assert.equal(state.funding_cancel_original_confirmed.block_hash,p.late.original.confirmed.blockhash);
     assert.equal(state.funding_cancel_original_confirmed.agreement_id,p.accept.payload.agreement_id);
     assert.equal(state.refund_attempts,undefined);assert.equal(state.emergency_refunds,undefined);
    }
   }
   const extra=pair[party].actions.filter(a=>!base[party].actions.some(b=>b.trade===a.trade&&b.id===a.id));
   assert.equal(extra.length,0);
   for(const a of base[party].actions)assert.deepEqual(pair[party].actions.find(b=>b.trade===a.trade&&b.id===a.id),a);
  }
  const imported=open(p.late.recovery_snapshots.imported,0,p,true);
  assert.equal(imported.states.size,1);assert.deepEqual(imported.actions,[]);
  const original=lateViews.ordinary_rejected[0].states.get(p.trade_id),initial=imported.states.get(p.trade_id);
  const expected={...original,recovery_only:true,restored_revision:p.late.snapshots.ordinary_rejected[0].trades.find(r=>r.id===p.trade_id).revision,
   recovery_pending_actions:lateViews.ordinary_rejected[0].actions.filter(a=>a.trade===p.trade_id&&a.sent===0&&a.payload.type==='BROADCAST_CANCEL').map(a=>({id:a.id,payload:a.payload}))};
  assert.deepEqual(initial,expected);
  const record={body:p.late.cli.prepared.review.review,context:p.late.cli.prepared.review.context,raw_hex:p.late.refund.raw.hex,txid:p.late.refund.raw.txid};
  assert.equal(record.body.state_digest,tagged('Purity/LocalRecoveryState/v1',initial));
  assert.equal(record.body.journal_revision,String(p.late.recovery_snapshots.imported.trades[0].revision));
  assert.equal(record.body.writer_epoch,String(p.late.recovery_snapshots.staged.writer_epoch));
  assert.equal(record.body.restored_revision,String(initial.restored_revision));
  for(const [name,disk] of Object.entries(p.late.recovery_snapshots)) {
   if(name==='imported')continue;
   const view=open(disk,0,p,true);assert.equal(view.states.size,1);assert.deepEqual(view.actions,[]);
   const state=view.states.get(p.trade_id);assert.deepEqual(state,{...initial,emergency_refunds:[record]});
  }
  assert.equal(snapshots-initialLate,17);
 }
 if(p.counterparty) {
  const c=p.counterparty,initial=snapshots;
  const all=Object.fromEntries(Object.entries(c.snapshots).map(([name,pair])=>[name,pair.map((disk,i)=>open(disk,i,p))]));
  const base=all.before_permission;
  for(const party of [0,1])assert.equal(c.snapshots.before_permission[party].actual_digest,p.late.snapshots.final[party].actual_digest);
  const record={agreement_id:p.accept.payload.agreement_id,leg:'first',outpoint:c.original.raw.txid+':0',
   txid:c.refund.raw.txid,raw_hex:c.refund.raw.hex,
   fee_sat:counterpartyRefundFee.toString(),previous_txid:null};
  assert(BigInt(record.fee_sat)>0n&&BigInt(record.fee_sat)<=BigInt(c.quote_policy.max_fee_sat));
  for(const [name,pair] of Object.entries(all))for(const party of [0,1]) {
   const active=party===1&&!['before_permission','waiting_for_lock'].includes(name),view=pair[party];
   assert.equal(view.states.size,base[party].states.size);
   for(const [id,state] of view.states) {
    const old=base[party].states.get(id);assert(old);
    if(id!==p.trade_id) {assert.deepEqual(state,old);continue;}
    const variable=['watch_cursors','htlc_spend_history','settlement_spend_tip_anchor','refund_attempts','refund_confirmed_blocks'];
    const fixed=s=>Object.fromEntries(Object.entries(s).filter(([field])=>!variable.includes(field)));
    assert.deepEqual(fixed(state),fixed(old));
    if(active)assert.deepEqual(state.refund_attempts,[record]);else assert.deepEqual(state.refund_attempts,old.refund_attempts);
    const confirmed=['refund_confirmed','final'].includes(name);
    assert.deepEqual(state.refund_confirmed_blocks,active&&confirmed?{
     ...old.refund_confirmed_blocks,[c.refund.raw.txid]:c.refund.confirmed.blockhash}:old.refund_confirmed_blocks);
    const spend={outpoint:record.outpoint,txid:record.txid,block_hash:c.refund.confirmed.blockhash,refund:true};
    assert.deepEqual(state.htlc_spend_history?.first,confirmed?[...(old.htlc_spend_history?.first??[]),spend]:old.htlc_spend_history?.first);
    assert.deepEqual(state.htlc_spend_history?.second,old.htlc_spend_history?.second);
    assert.deepEqual(state.settlement_spend_tip_anchor?.first,confirmed?{
     outpoint:record.outpoint,txid:record.txid,block_hash:c.refund.confirmed.blockhash,
     tip_hash:c.refund.tip.bestblockhash,tip_height:String(c.refund.tip.blocks),
     spend_height:String(c.refund.tip.blocks-c.refund.confirmed.confirmations+1)}:old.settlement_spend_tip_anchor?.first);
    assert.deepEqual(state.settlement_spend_tip_anchor?.second,old.settlement_spend_tip_anchor?.second);
   }
   for(const old of base[party].actions)assert.deepEqual(view.actions.find(a=>a.trade===old.trade&&a.id===old.id),old);
   const extra=view.actions.filter(a=>!base[party].actions.some(b=>b.trade===a.trade&&b.id===a.id));
   assert.deepEqual(extra,active?[{trade:p.trade_id,id:'refund:'+record.txid,sent:0,
    payload:{type:'BROADCAST_REFUND',txid:record.txid,raw_hex:record.raw_hex}}]:[]);
  }
  assert.equal(snapshots-initial,10);
 }

 snapshots+=verifyCancelInventoryCheckpoints(p,walk,true);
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
 await basic(v.report);assert.equal(v.verification.snapshots_decrypted,(v.report.counterparty?45:v.report.late?35:18)+(v.report.inventory_checkpoints?31:0)+(v.report.native_inventory_checkpoints?20:0));assert.equal(v.verification.native_secret_count,2);
 assert(v.verification.private_rows_removed&&v.verification.public_preimages_absent);
}
function reset(){events.clear();secrets.clear();snapshots=hpke=fundingChecks=refundChecks=headerChecks=lateRefundChecks=0;}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),p=JSON.parse(raw);await check(p);
  const negatives=[['signature',v=>{v.accept.signature='00'.repeat(64);}],
   ['cancel-signature',v=>{const r=v.cancellation.raw,b=Buffer.from(r.hex,'hex'),signature=parse(r.hex,1).inputs[0].signature,index=b.indexOf(signature);assert(index>=0);b[index+7]^=1;r.hex=b.toString('hex');v.cancellation.confirmed.hex=r.hex;}],
   ['headers',v=>{v.cancellation.headers[2]='00'.repeat(80);}],
   ['other-reservation',v=>{v.approved.inventory.trades[v.other_trade_id].resolution='CancelConfirmed';}],
   ['supervisor',v=>{v.supervised_records.find(r=>r.event==='agent_exited').exit_code=0;}],
   ['pending-accept',v=>{v.snapshots.final[0].outbox.find(r=>r.id===v.accept.event_id).sent=1;}],
   ['authenticated-exposure',v=>rewriteState(v.snapshots.final[0],0,v.trade_id,s=>{s.secret_exposure_possible=true;})],
   ['authenticated-other',v=>rewriteState(v.snapshots.final[0],0,v.other_trade_id,s=>{s.watch_installed=true;})],
   ['authenticated-watch',v=>rewriteState(v.snapshots.final[0],0,v.trade_id,s=>{s.watch_plan.first.from_height=(BigInt(s.watch_plan.first.from_height)+1n).toString();})],
   ['authenticated-inventory',v=>rewriteState(v.snapshots.final[0],0,v.order.event_id,s=>{s.inventory.reserved=0;})],
   ['authenticated-record',v=>rewriteState(v.snapshots.final[0],0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].resolution='Settled';})]];
  if(p.inventory_checkpoints)negatives.push(
   ['checkpoint-phase',v=>{v.inventory_checkpoints.rows[0].phase='after_finish';}],
   ['checkpoint-revision',v=>{v.inventory_checkpoints.rows[3].final_disk.trades.find(r=>r.id===v.order.event_id).revision++;}],
   ['checkpoint-approval',v=>{v.inventory_checkpoints.rows[4].denied.approval_calls=0;}],
   ['checkpoint-chain-evidence',v=>{v.inventory_checkpoints.rows[0].denied.review.evidence.cancel_block.fill(0);}],
   ['authenticated-checkpoint-other',v=>rewriteState(v.inventory_checkpoints.rows[0].final_disk,0,v.other_trade_id,s=>{s.watch_installed=true;})],
   ['authenticated-checkpoint-record',v=>rewriteState(v.inventory_checkpoints.rows[0].final_disk,0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].review.evidence.cancel_block.fill(0);})],
   ['authenticated-checkpoint-exposure',v=>rewriteState(v.inventory_checkpoints.rows[0].final_disk,0,v.trade_id,s=>{s.secret_exposure_possible=true;})]);
  if(p.late)negatives.push(
   ['late-refund-bytes',v=>{v.late.refund.raw.hex='00';}],
   ['late-maturity',v=>{v.late.mature_tip.mediantime=Number(v.accept.payload.settlement[v.risk_leg].refund_locktime);}],
   ['late-original-headers',v=>{v.late.original.headers[2]='00'.repeat(80);}],
   ['authenticated-late-original',v=>rewriteState(v.late.snapshots.final[0],0,v.trade_id,s=>{s.funding_cancel_original_confirmed.original_txid='00'.repeat(32);})],
   ['authenticated-late-decision',v=>rewriteState(v.late.snapshots.final[0],0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].resolution='RefundConfirmed';})],
   ['authenticated-late-other',v=>rewriteState(v.late.snapshots.final[0],0,v.other_trade_id,s=>{s.watch_installed=true;})],
   ['authenticated-emergency-candidate',v=>rewriteState(v.late.recovery_snapshots.final,0,v.trade_id,s=>{s.emergency_refunds[0].txid='00'.repeat(32);})],
   ['authenticated-recovery-isolation',v=>rewriteState(v.late.recovery_snapshots.final,0,v.trade_id,s=>{s.recovery_only=false;})]);
  if(p.counterparty)negatives.push(
   ['counterparty-refund-bytes',v=>{v.counterparty.refund.raw.hex='00';}],
   ['counterparty-maturity',v=>{v.counterparty.mature_tip.mediantime=Number(v.accept.payload.settlement.first.refund_locktime);}],
   ['counterparty-funding-headers',v=>{v.counterparty.original.headers[2]='00'.repeat(80);}],
   ['authenticated-counterparty-candidate',v=>rewriteState(v.counterparty.snapshots.final[1],1,v.trade_id,s=>{s.refund_attempts[0].txid='00'.repeat(32);})],
   ['authenticated-counterparty-other',v=>rewriteState(v.counterparty.snapshots.final[1],1,v.other_trade_id,s=>{s.watch_installed=true;})],
   ['authenticated-counterparty-decision',v=>rewriteState(v.counterparty.snapshots.final[0],0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].resolution='RefundConfirmed';})],
   ['authenticated-counterparty-pause',v=>rewriteState(v.counterparty.snapshots.final[0],0,v.trade_id,s=>{s.watch_reorg_pending.second=false;})],
   ['authenticated-counterparty-settlement',v=>rewriteState(v.counterparty.snapshots.final[0],0,v.trade_id,s=>{s.htlc_spend_history.first.at(-1).refund=false;})]);
  if(p.native_inventory_checkpoints)negatives.push(...nativeInventoryNegatives(v=>v,rewriteState));
  for(const [name,mutate] of negatives){const v=structuredClone(p);mutate(v);let rejected=false;try{await check(v);}catch{rejected=true;}assert(rejected,'negative case accepted: '+name);}
  reset();await check(p);const published=project(p),encoded=JSON.stringify(published);for(const secret of secrets)assert(!encoded.includes(secret));
  console.log(JSON.stringify({report:published,verification:{private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),
   snapshots_decrypted:snapshots,unique_signed_events:events.size,native_secret_count:secrets.size,
   hpke_decode_checks:hpke,funding_signature_checks:fundingChecks,cancel_signature_checks:refundChecks,
   header_pow_checks:headerChecks,late_refund_signature_checks:lateRefundChecks,negative_cases_rejected:negatives.map(([name])=>name),private_rows_removed:true,public_preimages_absent:true}}));
 } else if(process.argv[2]==='--public-report') {
  const v=JSON.parse(readFileSync(process.argv[3]));await publicCheck(v);
  const negatives=[['signature',p=>{p.accept.signature='00'.repeat(64);}],['headers',p=>{p.cancellation.headers[3]='00'.repeat(80);}],
   ['other-reservation',p=>{p.approved.inventory.trades[p.other_trade_id].resolution='CancelConfirmed';}],
   ['pending-accept',p=>{p.snapshots.final[0].outbox.find(r=>r.id===p.accept.event_id).sent=1;}],
   ['supervisor',p=>{p.supervised_records.find(r=>r.event==='agent_exited').exit_code=0;}],
   ['reorg-protection',p=>{p.closed.inventory.closed=false;}]];
  if(v.report.inventory_checkpoints)negatives.push(
   ['checkpoint-phase',p=>{p.inventory_checkpoints.rows[0].phase='after_finish';}],
   ['checkpoint-approval',p=>{p.inventory_checkpoints.rows[4].denied.approval_calls=0;}],
   ['checkpoint-refusal',p=>{p.inventory_checkpoints.rows[1].refusal.disk_unchanged=false;}],
   ['checkpoint-chain-evidence',p=>{p.inventory_checkpoints.rows[0].denied.review.evidence.cancel_block.fill(0); }]);
  if(v.report.late)negatives.push(['late-refund-bytes',p=>{p.late.refund.raw.hex='00';}],
   ['late-maturity',p=>{p.late.mature_tip.mediantime=Number(p.accept.payload.settlement[p.risk_leg].refund_locktime);}],
   ['late-original-headers',p=>{p.late.original.headers[2]='00'.repeat(80);}]);
  if(v.report.counterparty)negatives.push(['counterparty-refund-bytes',p=>{p.counterparty.refund.raw.hex='00';}],
   ['counterparty-maturity',p=>{p.counterparty.mature_tip.mediantime=Number(p.accept.payload.settlement.first.refund_locktime);}],
   ['counterparty-funding-headers',p=>{p.counterparty.original.headers[2]='00'.repeat(80);}],
   ['counterparty-extra-broadcast',p=>{p.counterparty.broadcasts_after[p.counterparty.chain]++;}]);
  if(v.report.native_inventory_checkpoints)negatives.push(...nativeInventoryNegatives(v=>v));
  for(const [,mutate] of negatives){const bad=structuredClone(v);mutate(bad.report);bad.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(bad.report)));let rejected=false;try{await publicCheck(bad);}catch{rejected=true;}assert(rejected);}
  reset();await publicCheck(v);
  console.log(JSON.stringify({status:'passed',reverse:v.report.reverse,risk_leg:v.report.risk_leg,
   public_negative_cases_rejected:negatives.map(([name])=>name),funding_signature_checks:fundingChecks,
   cancel_signature_checks:refundChecks,late_refund_signature_checks:lateRefundChecks,header_pow_checks:headerChecks,hpke_decode_checks:hpke,private_proof:'requires local regtest rerun'}));
 } else throw Error('mode required');
} catch(error) {
 console.error('native cancel inventory verification rejected');
 if(error.message?.startsWith('negative case accepted: '))console.error(error.message);
 const frame=error.stack?.split('\n').find(line=>line.trim().startsWith('at '));if(frame)console.error(frame.trim());process.exitCode=1;
}

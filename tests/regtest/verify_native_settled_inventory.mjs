import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {checkNativeInventory} from './verify_native_inventory.mjs';
import {verifySettledInventoryCheckpoints} from './verify_refund_inventory_checkpoint.mjs';
import {verifyNativeInventoryCheckpoints,nativeInventoryNegatives} from './verify_native_inventory_checkpoints.mjs';
import {verifyRedeem,verifyFunding,htlcScript} from './verify_funding_preparation.mjs';

const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex'),double=b=>sha(sha(b));
const jcs=v=>Buffer.from(canonicalize(v));
const tagged=(tag,b)=>{const h=sha(Buffer.from(tag));return hash(Buffer.concat([h,h,b]));};
const digest=(tag,v)=>tagged(tag,jcs(v));
let snapshots=0,headers=0,hpke=0,fundingChecks=0,redeemChecks=0;const events=new Set(),secrets=new Set();
function walk(v) {
 if(v===null||typeof v!=='object')return;
 if(v.event_id!==undefined&&v.signature!==undefined) {
  const {event_id,signature,...body}=v;
  assert.equal(event_id,digest('Purity/'+body.protocol+'/'+body.protocol_version+'/'+body.message_type,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events.add(event_id);
 }
 if(v.secret_hex!==undefined) {
  assert.match(v.secret_hex,/^[0-9a-f]{64}$/);
  if(v.secret_hash!==undefined)assert.equal(hash(Buffer.from(v.secret_hex,'hex')),v.secret_hash);
  else {
   assert.equal(v.secret_exposure_possible,true);
   assert.equal(hash(Buffer.from(v.secret_hex,'hex')),v.exposure_record.secret_hash);
   assert.equal(v.exposure_record.secret_hash,v.signed_agreement_transcript.accept.payload.settlement.secret_hash);
   assert.equal(v.exposure_record.agreement_id,v.signed_agreement_transcript.accept.payload.agreement_id);
  }
  secrets.add(v.secret_hex);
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
function matrixInput(p) {
 const c=p.settled_inventory_checkpoint;
 return {...c,order:p.order,take:p.take,accept:p.accept,trade_id:p.trade_id,reverse:p.reverse,
  before:p.inventory_resolution.before,approved:p.inventory_resolution.approved};
}
async function transport(entry,contact,party) {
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
function verifyHeaders(e,profile) {
 const chain=e.headers.map(hex=>Buffer.from(hex,'hex'));assert(chain.length>101);
 let previous='00'.repeat(32),work=0n;const ids=[];
 for(const header of chain) {
  assert.equal(header.length,80);assert.equal(Buffer.from(header.subarray(4,36)).reverse().toString('hex'),previous);
  const compact=header.readUInt32LE(72);assert.equal(compact,0x207fffff);
  const target=BigInt(compact&0xffffff)<<(8n*(BigInt(compact>>>24)-3n));
  const id=Buffer.from(double(header)).reverse().toString('hex');assert(BigInt('0x'+id)<=target);
  work+=(1n<<256n)/(target+1n);ids.push(id);previous=id;headers++;
 }
 assert.equal(ids[0],profile.identity.genesis_hash);
 assert.equal(ids[Number(profile.identity.anchor_height)],profile.identity.anchor_hash);
 assert.equal(ids.at(-1),e.tip.bestblockhash);assert.equal(chain.length-1,e.tip.blocks);
 assert.equal(work,BigInt('0x'+e.tip.chainwork));
 const height=ids.indexOf(e.confirmed.blockhash);assert(height>=101);
 assert.equal(chain[height].toString('hex'),e.block_header);
 assert.equal(chain.length-height,e.confirmed.confirmations);assert(e.confirmed.confirmations>=3);
 assert.equal(e.confirmed.txid,e.raw.txid);assert.equal(e.confirmed.hex,e.raw.hex);
 let level=e.block_txids.map(id=>Buffer.from(id,'hex').reverse());assert(level.length>=2);
 assert(e.block_txids.includes(e.raw.txid));
 while(level.length>1) {
  if(level.length%2)level.push(level.at(-1));
  const next=[];for(let i=0;i<level.length;i+=2)next.push(double(Buffer.concat([level[i],level[i+1]])));level=next;
 }
 assert(chain[height].subarray(36,68).equals(level[0]));
 const recent=chain.slice(Math.max(0,chain.length-11)).map(h=>h.readUInt32LE(68)).sort((a,b)=>a-b);
 assert.equal(e.tip.mediantime,recent[Math.floor(recent.length/2)]);
}
async function basic(p) {
 checkNativeInventory(p,{dual:true});walk(p);
 const c=p.settled_inventory_checkpoint,terms=p.accept.payload.settlement;
 assert.equal(c.scope,'native-settled-inventory-checkpoint-v1');assert(c.inventory_checkpoints);
 assert.equal(p.order.payload.amount,'100000000');assert.equal(p.take.payload.fill_amount,'50000000');
 assert.equal(c.other_take.payload.fill_amount,'50000000');assert.notEqual(c.other_trade_id,p.trade_id);
 const a=c.other_accept,t=c.other_take,s=a.payload.settlement;
 assert.equal(t.message_type,'TAKE');assert.equal(a.message_type,'ACCEPT');
 assert.equal(t.author_pubkey,p.take.author_pubkey);assert.equal(a.author_pubkey,p.order.author_pubkey);
 assert.equal(t.payload.order_id,p.order.event_id);assert.equal(a.payload.order_id,p.order.event_id);
 assert.equal(a.payload.take_id,t.event_id);assert.equal(a.payload.fill_amount,t.payload.fill_amount);
 assert.deepEqual(a.payload.price,p.order.payload.price);assert.equal(t.payload.base_amount,'50000000');assert.equal(t.payload.quote_amount,'50000');
 assert.equal(a.payload.agreement_id,digest('Purity/Settlement/v1',s));
 assert.equal(a.payload.trade_id,c.other_trade_id);assert.equal(s.trade_id,c.other_trade_id);
 assert.equal(s.order_id,p.order.event_id);assert.equal(s.take_id,t.event_id);
 assert.equal(s.maker_pubkey,p.order.author_pubkey);assert.equal(s.taker_pubkey,t.author_pubkey);
 assert.equal(s.initiator_party,terms.initiator_party);assert.deepEqual(s.context,terms.context);
 assert.equal(c.other_trade_id,tagged('Purity/Trade/v1',Buffer.concat([Buffer.from(p.order.event_id,'hex'),Buffer.from(t.event_id,'hex'),Buffer.from(a.nonce,'hex')])));
 assert.equal(t.network_context,p.order.network_context);assert.equal(a.network_context,p.order.network_context);
 assert.notEqual(s.secret_hash,terms.secret_hash);assert.notEqual(s.secret_hash,hash(Buffer.alloc(32,7)));
 if(p.reverse)assert.equal(t.payload.secret_hash,s.secret_hash);else assert.equal(t.payload.secret_hash,undefined);
 const before=p.inventory_resolution.before.inventory;
 assert.deepEqual(before.trades,{[p.trade_id]:{take:p.take.event_id,amount:50000000,resolution:null},
  [c.other_trade_id]:{take:t.event_id,amount:50000000,resolution:null}});
 assert.deepEqual(p.inventory_resolution.approved.inventory.trades[c.other_trade_id],before.trades[c.other_trade_id]);
 assert.deepEqual(c.negotiation_stages.map(s=>s.stage),['settled-other-take-created','settled-other-take-delivered','settled-other-accept-delivered']);
 for(const stage of c.negotiation_stages)for(const rows of stage.cycles)for(const row of rows) {
  assert.equal(row.backend_errors,0);
  for(const field of ['first_redeem_preparations','second_redeem_preparations','first_redeem_dispatches',
   'second_redeem_dispatches','refund_dispatches','cancel_dispatches','cpfp_dispatches'])assert.deepEqual(row[field],[]);
  for(const item of row.funding_preparations)assert.equal(item.trade_id,p.trade_id);
  for(const item of row.funding_dispatches)assert.equal(item.trade_id,p.trade_id);
 }
 for(const chain of ['bitcoin','purity']) {
  const profile=c.chain_profiles[chain];assert.equal(profile.chain,chain);assert.equal(profile.network,'regtest');assert(profile.runtime_enabled);
  assert.equal(digest('Purity/ChainProfile/v1',profile),terms.context[chain==='purity'?'base_chain_profile':'quote_chain_profile']);
 }
 const revealed=[];
 for(const leg of ['first','second']) {
  const e=c.redeems[leg];assert.equal(e.funding_txid,p.funding_preparation[leg].frozen_funding.txid);
  verifyFunding(p.funding_preparation[leg],BigInt(terms[leg].amount),htlcScript(terms[leg],terms.secret_hash));fundingChecks++;
  assert.deepEqual(e.raw,p.settlement[leg+'_redeem']);
  verifyHeaders(e,c.chain_profiles[(leg==='first')!==p.reverse?'purity':'bitcoin']);
  revealed.push(verifyRedeem(e.raw,terms[leg],e.funding_txid,terms.secret_hash));redeemChecks++;
 }
 assert.equal(revealed[0],revealed[1]);assert.notEqual(hash(Buffer.from(revealed[0],'hex')),s.secret_hash);
 for(const delivery of p.relay_deliveries)for(const [party,label,contact] of [[0,'maker',p.order.payload.contact],[1,'taker',p.take.payload.contact]])
  for(const entry of delivery[label])await transport(entry,contact,party);
 assert(p.relay_deliveries.flatMap(d=>d.maker).some(e=>e.inner.event_id===t.event_id));
 assert(p.relay_deliveries.flatMap(d=>d.taker).some(e=>e.inner.event_id===a.event_id));
 assert.deepEqual(Object.keys(c.snapshots),['before_second_funding','before_approval','after_supervision','final']);
 verifySettledInventoryCheckpoints(matrixInput(p),walk);
 if(c.native_inventory_checkpoints) {
  assert.deepEqual(p.relay_deliveries,c.relay_delivery_snapshot);
  assert(Number.isSafeInteger(c.relay_delivery_snapshot_utc));
  assert(c.relay_delivery_snapshot_utc>=p.inventory_resolution.old_accept_recreation.attempted_at_utc);
  assert(c.relay_delivery_snapshot_utc<c.native_inventory_checkpoints.started_utc+1);
  assert(c.relay_delivery_snapshot_utc<Number(c.other_accept.expires_at));
 }
 verifyNativeInventoryCheckpoints(matrixInput(p),walk);
 return revealed[0];
}
function open(disk,party) {
 snapshots++;assert.equal(disk.pending,null);assert.equal(disk.current_digest,disk.actual_digest);
 assert.equal(hash(Buffer.from(JSON.stringify(disk.sealed_rows))),disk.actual_digest);
 const [epoch,rows,outbox]=disk.sealed_rows;assert.equal(epoch,disk.writer_epoch);
 assert.deepEqual(disk.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(disk.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const key=Buffer.alloc(32,41+party),decode=(aad,sealed)=>JSON.parse(decryptXChaCha(key,Buffer.from(JSON.stringify(aad)),Buffer.from(sealed,'hex')));
 const states=new Map(rows.map(([id,revision,sealed])=>[id,decode(['state',id,revision],sealed)]));
 states.forEach(walk);
 const actions=outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,payload:decode(['action',trade,id],sealed)}));actions.forEach(a=>walk(a.payload));
 return {states,actions};
}
async function check(p) {
 const revealed=await basic(p),c=p.settled_inventory_checkpoint;
 const views=Object.fromEntries(Object.entries(c.snapshots).map(([name,pair])=>[name,pair.map((d,i)=>open(d,i))]));
 const baseline=views.before_approval,sourceOrder=baseline[0].states.get(p.order.event_id),sourceRev=c.snapshots.before_approval[0].trades.find(r=>r.id===p.order.event_id).revision;
 assert.deepEqual(sourceOrder.inventory,p.inventory_resolution.before.inventory);
 for(const [name,pair] of Object.entries(views)) {
  const resolved=['after_supervision','final'].includes(name),closed=name==='final';
  const order=pair[0].states.get(p.order.event_id);
  const expected=resolved?{...sourceOrder,inventory:closed?p.inventory_resolution.reorg.closed.inventory:p.inventory_resolution.approved.inventory,
   maker_inventory_resolutions:{...(sourceOrder.maker_inventory_resolutions??{}),[p.trade_id]:p.inventory_resolution.approved.resolution}}:sourceOrder;
  assert.deepEqual(order,expected);
  assert.equal(c.snapshots[name][0].trades.find(r=>r.id===p.order.event_id).revision,sourceRev+Number(resolved)+Number(closed));
  for(const party of [0,1]) {
   assert.equal(pair[party].states.size,baseline[party].states.size);
   for(const [id,state] of pair[party].states) {
    if(id===p.order.event_id&&party===0)continue;
    const original=baseline[party].states.get(id);
    if(id!==p.trade_id) {assert.deepEqual(state,original);continue;}
    for(const field of ['signed_agreement_transcript','ready_event','watch_plan','frozen_funding','initiator_secret','local_secret_storage_id'])
     assert.deepEqual(state[field],original[field]);
    if(name==='before_second_funding')continue;
    for(const field of ['secret_exposure_possible','secret_hex','exposure_record','observed_secret','queued_first_redeem','queued_second_redeem'])assert.deepEqual(state[field],original[field]);
   }
   if(resolved)assert.deepEqual(pair[party].actions,baseline[party].actions);
  }
 }
 const creator=Number(p.reverse),other=baseline[creator].states.get(c.other_trade_id);
 assert.equal(other.initiator_secret.secret_hash,c.other_accept.payload.settlement.secret_hash);
 assert.equal(other.secret_exposure_possible,undefined);assert.equal(other.observed_secret,undefined);
 assert.equal(other.watch_installed,undefined);assert.equal(other.funding_released,undefined);
 assert.equal(other.ready_event,undefined);assert.equal(other.frozen_funding,undefined);
 assert.equal(baseline[1-creator].states.get(c.other_trade_id).initiator_secret,undefined);
 assert.equal(baseline[creator].states.get(p.trade_id).secret_exposure_possible,true);
 assert.equal(baseline[creator].states.get(p.trade_id).initiator_secret.secret_hex,revealed);
 assert.equal(baseline[1-creator].states.get(p.trade_id).observed_secret.secret_hex,revealed);
 const storage=digest('Purity/LocalSwapSecret/v1',{order_id:p.order.event_id,network_context:p.order.network_context,
  creator_party:p.accept.payload.settlement.initiator_party,creator_pubkey:creator?p.take.author_pubkey:p.order.author_pubkey,
  reference_id:creator?'22'.repeat(32):c.other_take.event_id});
 assert.equal(other.initiator_secret.storage_id,storage);
 assert.equal(baseline[creator].states.get(storage).local_swap_secret.secret_hex,other.initiator_secret.secret_hex);
 snapshots+=verifySettledInventoryCheckpoints(matrixInput(p),walk,true);
 snapshots+=verifyNativeInventoryCheckpoints(matrixInput(p),walk,true);
 assert.equal(secrets.size,2);assert(secrets.has(revealed));
 assert.deepEqual([...secrets].map(s=>hash(Buffer.from(s,'hex'))).sort(),[p.accept.payload.settlement.secret_hash,c.other_accept.payload.settlement.secret_hash].sort());
 return other.initiator_secret.secret_hex;
}
function rewriteState(disk,party,id,mutate) {
 const row=disk.sealed_rows[1].find(([storage])=>storage===id),key=Buffer.alloc(32,41+party);
 const aad=Buffer.from(JSON.stringify(['state',id,row[1]])),old=Buffer.from(row[2],'hex');
 const state=JSON.parse(decryptXChaCha(key,aad,old));mutate(state);
 const cipher=createCipheriv('chacha20-poly1305',hchacha20(key,old.subarray(0,16)),Buffer.concat([Buffer.alloc(4),old.subarray(16,24)]),{authTagLength:16});cipher.setAAD(aad);
 row[2]=Buffer.concat([old.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 disk.trades.find(r=>r.id===id).sealed_digest=hash(Buffer.from(row[2]));disk.current_digest=disk.actual_digest=hash(Buffer.from(JSON.stringify(disk.sealed_rows)));
}
const mutations=[['remaining',v=>{v.inventory_resolution.approved.inventory.remaining--;}],
 ['other-reservation',v=>{v.inventory_resolution.approved.inventory.trades[v.settled_inventory_checkpoint.other_trade_id].resolution='Settled';}],
 ['source-reorg',v=>{v.inventory_resolution.reorg.closed.inventory.closed=false;}],
 ['supervisor',v=>{const s=v.inventory_resolution.supervised;s.events[1].exit_code=0;s.records.find(r=>r.event==='agent_exited').exit_code=0;}],
 ['checkpoint-phase',v=>{v.settled_inventory_checkpoint.inventory_checkpoints.rows[0].phase='after_finish';}],
 ['checkpoint-approval',v=>{v.settled_inventory_checkpoint.inventory_checkpoints.rows[4].denied.approval_calls=0;}],
 ['checkpoint-refusal',v=>{v.settled_inventory_checkpoint.inventory_checkpoints.rows[1].refusal.disk_unchanged=false;}],
 ['checkpoint-evidence',v=>{v.settled_inventory_checkpoint.inventory_checkpoints.rows[0].denied.review.second.spending_block.fill(0);}],
 ['signature',v=>{v.settled_inventory_checkpoint.other_accept.signature='00'.repeat(64);}],
 ['headers',v=>{v.settled_inventory_checkpoint.redeems.first.headers[2]='00'.repeat(80);}],
 ['funding-signature',v=>{const prev=v.funding_preparation.first.frozen_funding.prevouts[0];prev.amount_sat=(BigInt(prev.amount_sat)+1n).toString();}],
 ['redeem-signature',v=>{const r=v.settled_inventory_checkpoint.redeems.first,b=Buffer.from(r.raw.hex,'hex');
  assert.equal(b[80],4);assert.equal(b[82],0x30);b[86]^=1;r.raw.hex=b.toString('hex');r.confirmed.hex=r.raw.hex;v.settlement.first_redeem.hex=r.raw.hex;}]];
const privateMutations=[['authenticated-other',v=>rewriteState(v.settled_inventory_checkpoint.snapshots.final[0],0,v.settled_inventory_checkpoint.other_trade_id,s=>{s.watch_installed=true;})],
 ['authenticated-inventory',v=>rewriteState(v.settled_inventory_checkpoint.snapshots.final[0],0,v.order.event_id,s=>{s.inventory.remaining=0;})],
 ['authenticated-exposure',v=>rewriteState(v.settled_inventory_checkpoint.snapshots.final[Number(v.reverse)],Number(v.reverse),v.trade_id,s=>{s.secret_exposure_possible=false;})],
 ['authenticated-checkpoint-record',v=>rewriteState(v.settled_inventory_checkpoint.inventory_checkpoints.rows[0].final_disk,0,v.order.event_id,s=>{s.maker_inventory_resolutions[v.trade_id].resolution='RefundConfirmed';})],
 ['authenticated-checkpoint-other',v=>rewriteState(v.settled_inventory_checkpoint.inventory_checkpoints.rows[0].final_disk,0,v.settled_inventory_checkpoint.other_trade_id,s=>{s.ready_event={};})],
 ['authenticated-checkpoint-exposure',v=>rewriteState(v.settled_inventory_checkpoint.inventory_checkpoints.rows[0].final_disk,0,v.trade_id,s=>{s.secret_exposure_possible=!s.secret_exposure_possible;})]];
function reset(){snapshots=headers=hpke=fundingChecks=redeemChecks=0;events.clear();secrets.clear();}
async function publicCheck(v) {
 assert.deepEqual(project(v),v);assert.equal(hash(Buffer.from(JSON.stringify(v.report))),v.verification.public_body_sha256);
 await basic(v.report);assert.equal(v.verification.snapshots_decrypted,v.report.settled_inventory_checkpoint.native_inventory_checkpoints?59:39);assert.equal(v.verification.native_secret_count,2);
 assert(v.verification.private_rows_removed&&v.verification.unexposed_preimage_absent);
}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),p=JSON.parse(raw);await check(p);
  const native=p.settled_inventory_checkpoint.native_inventory_checkpoints?nativeInventoryNegatives(matrixInput,rewriteState):[];
  for(const [name,mutate] of [...mutations,...privateMutations,...native]) {
   const v=structuredClone(p);mutate(v);let rejected=false;try{await check(v);}catch{rejected=true;}assert(rejected,'negative case accepted: '+name);
  }
  reset();const otherSecret=await check(p),published=project(p),encoded=JSON.stringify(published);assert(!encoded.includes(otherSecret));
  assert.equal(process.argv[3],'--baseline-report');assert.deepEqual(JSON.parse(readFileSync(process.argv[4])),published);
  const baseline=JSON.parse(execFileSync(process.execPath,['tests/regtest/verify_continuous_negotiation.mjs',process.argv[4]],{encoding:'utf8',maxBuffer:1024*1024}));
  console.log(JSON.stringify({report:published,verification:{private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),
   snapshots_decrypted:snapshots,native_secret_count:secrets.size,unique_signed_events:events.size,header_pow_checks:headers,
   hpke_decode_checks:hpke,funding_signature_checks:fundingChecks,redeem_signature_checks:redeemChecks,
   negative_cases_rejected:[...mutations,...privateMutations,...native].map(([name])=>name),
   private_rows_removed:true,unexposed_preimage_absent:true,settled_secret_public_in_redeem_witness:true,baseline}}));
 } else if(process.argv[2]==='--public-report') {
  const v=JSON.parse(readFileSync(process.argv[3]));await publicCheck(v);
  const native=v.report.settled_inventory_checkpoint.native_inventory_checkpoints?nativeInventoryNegatives(matrixInput):[];
  for(const [name,mutate] of [...mutations,...native]) {
   const bad=structuredClone(v);mutate(bad.report);bad.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(bad.report)));
   let rejected=false;try{await publicCheck(bad);}catch{rejected=true;}assert(rejected,'negative case accepted: '+name);
  }
  reset();await publicCheck(v);
  console.log(JSON.stringify({status:'passed',reverse:v.report.reverse,risk_leg:v.report.inventory_resolution.reorg.leg,
   public_negative_cases_rejected:[...mutations,...native].map(([name])=>name),header_pow_checks:headers,hpke_decode_checks:hpke,
   funding_signature_checks:fundingChecks,redeem_signature_checks:redeemChecks,
   private_proof:'requires local regtest rerun'}));
 } else throw Error('mode required');
} catch(error) {
 console.error('native settled inventory verification rejected');
 if(error.message?.startsWith('negative case accepted: '))console.error(error.message);
 const frame=error.stack?.split('\n').find(line=>line.trim().startsWith('at '));if(frame)console.error(frame.trim());process.exitCode=1;
}

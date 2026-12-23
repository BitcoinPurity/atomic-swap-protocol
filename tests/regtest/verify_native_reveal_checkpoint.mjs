import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {verifyRedeem} from './verify_emergency_first_redeem.mjs';
const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex'),double=b=>sha(sha(b));
const tagged=(tag,b)=>{const t=sha(Buffer.from(tag));return hash(Buffer.concat([t,t,b]));};
const digest=(tag,v)=>tagged(tag,Buffer.from(canonicalize(v)));
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const stages={template:['second_redeem_preparation'],exposure:['exposure_record','secret_exposure_possible','secret_hex'],queue:['queued_second_redeem']};
let snapshots=0,spends=0,headers=0;const signatures=new Set(),preimages=new Set();
function visit(v) {
 if(v===null||typeof v!=='object')return;
 if(v.event_id!==undefined&&v.signature!==undefined) {
  const {event_id,signature,...body}=v;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signatures.add(event_id);
 }
 for(const child of Object.values(v))visit(child);
}
function project(v) {
 if(Array.isArray(v))return v.map(project);
 if(v!==null&&typeof v==='object') {
  assert(!Object.hasOwn(v,'secret_hex'));
  return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='sealed_rows').map(([k,x])=>[k,project(x)]));
 }
 return v;
}
function stable(s){assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);}
function chain(r,leg) {
 const p=r.chains[leg],profile=p.profile,term=r.accept.payload.settlement[leg];
 assert.equal(term.chain_profile,digest('Purity/ChainProfile/v1',profile));assert.equal(profile.network,'regtest');
 let prior=null,work=0n;const times=[],hashes=[];
 for(const raw of p.headers) {
  const b=Buffer.from(raw,'hex');assert.equal(b.length,80);
  const id=Buffer.from(double(b)).reverse().toString('hex');hashes.push(id);
  if(prior!==null)assert.equal(Buffer.from(b.subarray(4,36)).reverse().toString('hex'),prior);
  const bits=b.readUInt32LE(72),exponent=bits>>>24,mantissa=bits&0x7fffff;assert(!(bits&0x800000));
  const target=exponent>=3?BigInt(mantissa)<<BigInt(8*(exponent-3)):BigInt(mantissa)>>BigInt(8*(3-exponent));
  assert(target>0n&&target<(1n<<256n));assert(BigInt('0x'+id)<=target);work+=(1n<<256n)/(target+1n);headers++;
  times.push(b.readUInt32LE(68));prior=id;
 }
 assert.equal(hashes[0],profile.identity.genesis_hash);assert.equal(hashes[Number(profile.identity.anchor_height)],profile.identity.anchor_hash);
 assert.equal(p.tip.blocks,p.headers.length-1);assert.equal(prior,p.tip.bestblockhash);assert.equal(work,BigInt('0x'+p.tip.chainwork));
 const recent=times.slice(-11).sort((a,b)=>a-b);assert.equal(recent[Math.floor(recent.length/2)],p.tip.mediantime);
 const funding=p.funding;
 verifyFunding({frozen_funding:funding.record,funding_input_locators:funding.locators,funding_released:false,pending_funds:0},BigInt(term.amount),htlcScript(term,r.accept.payload.settlement.secret_hash),{feeCap:BigInt(term.fee_cap)});
 assert.equal(funding.record.txid,funding.confirmed.txid);assert.equal(funding.confirmed.hex,funding.record.raw_hex);
 const height=hashes.indexOf(funding.confirmed.blockhash);assert(height>0);assert.equal(p.tip.blocks-height+1,funding.confirmed.confirmations);
 assert.equal(p.block_header,p.headers[height]);assert(p.block_txids.includes(funding.record.txid));
 let merkle=p.block_txids.map(id=>Buffer.from(id,'hex').reverse());
 while(merkle.length>1){if(merkle.length%2)merkle.push(merkle.at(-1));const next=[];for(let i=0;i<merkle.length;i+=2)next.push(double(Buffer.concat([merkle[i],merkle[i+1]])));merkle=next;}
 assert.equal(merkle[0].toString('hex'),Buffer.from(p.block_header,'hex').subarray(36,68).toString('hex'));
 assert.deepEqual(p.mempool,[]);assert(p.utxo);assert.equal(p.utxo.scriptPubKey.hex,'0020'+hash(htlcScript(term,r.accept.payload.settlement.secret_hash)));
 assert.equal(Math.round(p.utxo.value*1e8),Number(term.amount));assert.equal(p.utxo.confirmations,funding.confirmed.confirmations);
}
function withoutWatchTime(state) {
 const result=structuredClone(state);
 for(const cursor of Object.values(result.watch_cursors??{}))delete cursor.observed_at_utc;
 return result;
}
function open(s,r) {
 snapshots++;
 const [epoch,rows,outbox]=s.sealed_rows;assert.equal(epoch,s.writer_epoch);assert.equal(hash(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 assert.deepEqual(s.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const decode=(aad,c)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,r.key_byte),Buffer.from(JSON.stringify(aad)),Buffer.from(c,'hex')));
 const states=new Map(rows.map(([id,revision,c])=>[id,decode(['state',id,revision],c)]));
 const actions=outbox.map(([trade,id,c,sent])=>({trade,id,sent,...decode(['action',trade,id],c)}));
 for(const state of states.values())visit(state);for(const action of actions)visit(action);
 const t=states.get(r.trade_id),terms=r.accept.payload.settlement,secret=t.initiator_secret;
 assert(secret);assert.deepEqual(secret,states.get(secret.storage_id).local_swap_secret);
 assert.equal(secret.order_id,r.order.event_id);assert.equal(secret.network_context,r.order.network_context);assert.equal(secret.creator_party,r.creator_party);
 assert.equal(secret.creator_pubkey,r.creator_party==='maker'?r.order.author_pubkey:r.take.author_pubkey);
 assert.equal(secret.reference_id,r.creator_party==='maker'?r.take.event_id:'11'.repeat(32));
 assert.equal(secret.storage_id,digest('Purity/LocalSwapSecret/v1',Object.fromEntries(['order_id','network_context','creator_party','creator_pubkey','reference_id'].map(k=>[k,secret[k]]))));
 assert.match(secret.secret_hex,/^[0-9a-f]{64}$/);assert.equal(hash(Buffer.from(secret.secret_hex,'hex')),terms.secret_hash);assert.equal(secret.secret_hash,terms.secret_hash);assert.notEqual(secret.secret_hash,r.fixture_secret_hash);preimages.add(secret.secret_hex);
 assert.deepEqual(t.signed_agreement_transcript,{version:'1',verified_at_utc:r.accept.created_at,future_tolerance_seconds:'0',order:r.order,take:r.take,accept:r.accept});
 assert.equal(t.ready_event.payload.sender_role,'Initiator');assert.equal(t.ready_sent,true);assert.equal(t.funding_released,true);assert.equal(t.recovery_only,undefined);
 assert.equal(t.frozen_funding.txid,r.chains.first.funding.record.txid);
 assert.deepEqual(t.peer_second_funding_outpoint,{txid:r.chains.second.funding.record.txid,vout:'0'});
 for(const leg of ['first','second']) {
  const cursor=t.watch_cursors[leg],tip=r.chains[leg].tip;
  assert.equal(cursor.tip_hash,tip.bestblockhash);assert.equal(cursor.tip_height,String(tip.blocks));assert.equal(cursor.next_height,String(tip.blocks+1));
  assert.notEqual(t.watch_reorg_pending?.[leg],true);assert.notEqual(t.settlement_observation_fault?.[leg],true);
 }
 const prep=t.second_redeem_preparation,exposure=t.exposure_record,queued=t.queued_second_redeem;
 let raw,tx;
 if(prep) {
  const unsigned=Buffer.from(prep.unsigned_tx,'hex');const witness=[Buffer.from(prep.signature,'hex'),Buffer.from(secret.secret_hex,'hex'),Buffer.from([1]),htlcScript(terms.second,terms.secret_hash)];
  raw=Buffer.concat([unsigned.subarray(0,4),Buffer.from([0,1]),unsigned.subarray(4,-4),Buffer.from([4]),...witness.flatMap(b=>[Buffer.from([b.length]),b]),unsigned.subarray(-4)]).toString('hex');
  tx=verifyRedeem(raw,terms.second,terms.secret_hash,`${r.chains.second.funding.record.txid}:0`);spends++;
  assert.equal(tx.unsigned,prep.unsigned_tx);assert.equal(prep.agreement_id,r.accept.payload.agreement_id);assert.equal(prep.second_outpoint,`${r.chains.second.funding.record.txid}:0`);
 }
 if(exposure) {
  assert(prep);assert.equal(t.secret_exposure_possible,true);assert.equal(t.secret_hex,secret.secret_hex);
  assert.equal(exposure.agreement_id,r.accept.payload.agreement_id);assert.equal(exposure.secret_hash,terms.secret_hash);assert.equal(exposure.redeem_txid,tx.txid);
  const proof=exposure.risk_evidence,policy=r.preparation.preparation_policy.reveal_policy.reveal;
  assert.deepEqual(proof.policy,policy);assert(proof.utc_lower<=proof.utc_upper&&proof.utc_upper<Number(terms.deadlines.latest_reveal_utc));
  assert(proof.utc_upper-proof.utc_lower<=policy.max_clock_uncertainty);
  for(const leg of ['first','second']) {
   const e=proof[leg],p=r.chains[leg],risk=policy[leg];
   assert.equal(Buffer.from(e.profile).toString('hex'),terms[leg].chain_profile);assert.equal(Buffer.from(e.tip).toString('hex'),p.tip.bestblockhash);
   assert.equal(Buffer.from(proof[`${leg}_tip`]).toString('hex'),p.tip.bestblockhash);assert.equal(e.mtp,p.tip.mediantime);
   assert.equal(Buffer.from(e.funding_txid).reverse().toString('hex'),p.funding.record.txid);assert.equal(e.funding_vout,0);assert.equal(e.confirmations,p.funding.confirmed.confirmations);
   assert(e.confirmations>=risk.min_confirmations&&e.chainwork_delta>=risk.min_chainwork_delta);
   assert.equal(e.refund_locktime,Number(terms[leg].refund_locktime));assert(e.unspent&&e.mempool&&e.replacement_reliable&&e.fee_reserve_sufficient);
   assert(e.observed_utc<=proof.utc_upper&&proof.utc_upper-e.observed_utc<=risk.max_age);
   const budget=risk.confirmation_budget+risk.reorg_margin+risk.fee_bump_margin+(leg==='first'?policy.second.observation_budget:0);
   assert(policy.latest_reveal+budget<e.refund_locktime-risk.mtp_advance-(proof.utc_upper-proof.utc_lower));assert(e.mtp+budget<e.refund_locktime);
  }
  const gap=policy.second.mtp_lag+policy.first.mtp_advance+policy.second.observation_budget+policy.first.confirmation_budget+policy.first.reorg_margin+policy.first.fee_bump_margin+proof.utc_upper-proof.utc_lower;
  assert(Number(terms.first.refund_locktime)-Number(terms.second.refund_locktime)>gap);
 } else {assert.notEqual(t.secret_exposure_possible,true);assert.equal(t.secret_hex,undefined);}
 if(queued) {
  assert(exposure);assert.equal(queued.raw_hex,raw);assert.equal(queued.txid,tx.txid);assert.equal(queued.agreement_id,r.accept.payload.agreement_id);assert.equal(queued.second_outpoint,prep.second_outpoint);
  assert.deepEqual(actions.filter(a=>a.type==='BROADCAST_SECOND_REDEEM'),[{trade:r.trade_id,id:`second-redeem:${tx.txid}`,sent:0,type:'BROADCAST_SECOND_REDEEM',txid:tx.txid,raw_hex:raw}]);
 } else assert.equal(actions.filter(a=>a.type==='BROADCAST_SECOND_REDEEM').length,0);
 return {states,actions,target:t};
}
function verify(r,privateMode) {
 assert.equal(r.scope,'native-agent-reveal-checkpoint-v1');assert.equal(r.key_byte,r.creator_party==='maker'?41:42);
 visit(r);assert.equal(r.trade_id,r.accept.payload.trade_id);assert.equal(r.accept.payload.take_id,r.take.event_id);assert.equal(r.accept.payload.agreement_id,digest('Purity/Settlement/v1',r.accept.payload.settlement));
 assert.equal(r.accept.payload.trade_id,tagged('Purity/Trade/v1',Buffer.concat([Buffer.from(r.order.event_id,'hex'),Buffer.from(r.take.event_id,'hex'),Buffer.from(r.accept.nonce,'hex')])));
 assert.equal(r.accept.payload.settlement.initiator_party,r.creator_party);assert.equal(r.order.payload.initiator_party,r.creator_party);
 const terms=r.accept.payload.settlement,policy=r.preparation.preparation_policy.reveal_policy.reveal;
 assert.equal(policy.latest_reveal,Number(terms.deadlines.latest_reveal_utc));
 assert.equal(policy.max_clock_uncertainty,Number(terms.risk.clock_uncertainty_seconds));
 for(const leg of ['first','second']) {
  const bound=terms.risk.chains.find(c=>c.chain_profile===terms[leg].chain_profile);assert(bound);
  for(const field of ['min_confirmations','min_chainwork_delta','mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin']) {
   const name=['min_confirmations','min_chainwork_delta'].includes(field)?field:field+'_seconds';
   assert.equal(policy[leg][field],Number(bound[name]));
  }
  assert.equal(policy[leg].require_mempool,true);assert(['mempool','confirmed-only'].includes(bound.required_observation));
  assert.equal(policy[leg].require_replacement,true);assert.equal(typeof bound.require_replacement,'boolean');
  chain(r,leg);
 }
 assert.deepEqual(r.baseline_before,r.baseline_after);assert.deepEqual(r.relay_before,r.relay_after);assert.deepEqual(r.chain_before,r.chain_after);
 const g=r.matrix;assert.deepEqual(g.source_before,g.source_after);stable(g.source_before);assert.equal(g.same_config_supervision,true);assert.equal(g.no_broadcast_or_network_grants,true);
 assert.deepEqual(g.rows.map(row=>[row.stage,row.phase]),Object.keys(stages).flatMap(s=>Object.keys(phases).map(p=>[s,p])));
 const source=privateMode?open(g.source_before,r):null;
 if(source)for(const field of Object.values(stages).flat())assert.equal(source.target[field],undefined);
 for(const row of g.rows) {
  const {before_disk:b,crashed_disk:c,final_disk:f,stage,phase}=row;
  assert.equal(row.exit_code,phases[phase]);assert.equal(row.packet.stage,stage);assert.equal(row.packet.phase,phase);assert.equal(row.packet.trade_id,r.trade_id);assert.match(row.packet.fault_id,/^[0-9a-f]{64}$/);
  assert.deepEqual(row.ready.fixture_reveal_ready.packet,row.packet);assert.deepEqual(row.ready.fixture_reveal_ready.fields,stages[stage]);assert.deepEqual(row.ready.fixture_reveal_ready.actions,stage==='queue'?['BROADCAST_SECOND_REDEEM']:[]);
  const revision=b.trades.find(t=>t.id===r.trade_id).revision;assert.equal(row.ready.fixture_reveal_ready.revision,revision);
  assert.deepEqual(row.copied_disk,g.source_before);assert.equal(b.writer_epoch,g.source_before.writer_epoch+1);stable(b);assert.equal(c.writer_epoch,b.writer_epoch);
  const committed=['after_state_commit','after_finish'].includes(phase);assert.equal(c.trades.find(t=>t.id===r.trade_id).revision,revision+(committed?1:0));
  if(['before_prepare','after_finish'].includes(phase))stable(c);else{assert.equal(c.pending.length,2);assert.equal(c.current_digest,c.pending[0]);assert.equal(c.actual_digest,c.pending[committed?1:0]);}
  assert.deepEqual(c.trades.filter(t=>t.id!==r.trade_id),b.trades.filter(t=>t.id!==r.trade_id));
  if(stage!=='queue'||!committed)assert.deepEqual(c.outbox,b.outbox);
  const names=['agent_started','agent_exited','restarting','agent_started'].concat(phase==='after_prepare'?['agent_exited','restart_budget_exhausted']:['stopped']);
  assert.deepEqual(row.supervisor_events.map(v=>v.event),names);assert.notEqual(row.supervisor_events[0].pid,row.supervisor_events[3].pid);assert.equal(row.supervisor_events[1].exit_code,phases[phase]);assert.equal(row.supervisor_events[2].delay_seconds,4);
  assert.equal(row.config_unchanged,true);assert.equal(row.children_reaped,true);assert.equal(row.ambiguous_refused_without_write,phase==='after_prepare');
  assert.deepEqual(row.config_fields,['config_version','journal_key_path','base_asset_profile_path','quote_asset_profile_path','base_dust_sat','quote_dust_sat','max_blocks','interval_ms','bitcoin','purity','journal_path','checkpoint_path','second_redeem_preparation','public_regtest_reveal_fault']);
  assert.deepEqual(row.grant,r.preparation);assert.equal(row.grant.preparation_policy.use_bound_local_secret,true);assert.equal(row.grant.trades.length,1);assert.equal(row.grant.trades[0].trade_id,r.trade_id);assert.equal(row.grant.trades[0].secret_path,undefined);
  const expected=stage==='template'&&phase==='before_prepare'?2:1;
  assert.equal(row.signer_calls,expected);assert.deepEqual(row.records.filter(v=>v.fixture_reveal_sign).map(v=>v.fixture_reveal_sign),Array.from({length:expected},()=>({trade_id:r.trade_id})));
  assert.equal(row.quotes[r.second_chain],expected);assert.equal(row.quotes[r.first_chain],0);assert.deepEqual(row.broadcasts,{bitcoin:0,purity:0});
  assert.deepEqual(row.records.filter(v=>v.fixture_checkpoint_exit).map(v=>v.fixture_checkpoint_exit),[{phase,ordinal:1}]);assert.equal(row.records.filter(v=>v.fixture_reveal_ready).length,1);
  if(phase==='before_prepare'){assert.deepEqual(row.default_refusal,{exit_code:1,disk_unchanged:true,unknown_field_rejected:true});assert.deepEqual(row.invalid.map(v=>v.case),['extra_funds','extra_dispatch','extra_relay','unbound_secret','secret_file','wrong_trade','checkpoint_control','wrong_key']);for(const item of row.invalid){assert.equal(item.exit_code,1);assert.equal(item.disk_unchanged,true);}}
  else{assert.equal(row.default_refusal,null);assert.deepEqual(row.invalid,[]);}
  if(phase==='after_prepare'){assert.deepEqual(f,c);assert.deepEqual(row.recovered,[]);assert.equal(row.supervisor_events[4].exit_code,1);}
  else {stable(f);assert.equal(f.writer_epoch,c.writer_epoch+1);assert.equal(row.recovered.length,2);for(const cycle of row.recovered){assert.equal(cycle.backend_errors,0);if(cycle.second_redeem_dispatches.length)assert.deepEqual(cycle.second_redeem_dispatches,[{status:'no_local_policy',trade_id:r.trade_id}]);assert.deepEqual(cycle.relay_inbox,[]);assert.deepEqual(cycle.relay_outbox,[]);assert(cycle.second_redeem_preparations.length<=1);for(const item of cycle.second_redeem_preparations){assert.equal(item.trade_id,r.trade_id);assert(['queued','already_queued'].includes(Object.keys(item.status)[0]));}}}
  if(!privateMode)continue;
  const before=open(b,r),crashed=open(c,r),final=open(f,r);
  assert.deepEqual(withoutWatchTime(before.target),{...withoutWatchTime(source.target),...Object.fromEntries(Object.keys(stages).slice(0,Object.keys(stages).indexOf(stage)).flatMap(s=>stages[s].map(k=>[k,before.target[k]])))});
  for(const [id,state] of source.states)if(id!==r.trade_id)assert.deepEqual(before.states.get(id),state);
  assert.deepEqual(crashed.target,committed?{...before.target,...Object.fromEntries(stages[stage].map(k=>[k,crashed.target[k]]))}:before.target);
  if(phase==='after_prepare')continue;
  assert.deepEqual(withoutWatchTime(final.target),{...withoutWatchTime(before.target),...Object.fromEntries(Object.values(stages).flat().map(k=>[k,final.target[k]]))});
  for(const field of Object.values(stages).flat())assert.notEqual(final.target[field],undefined);
  for(const field of Object.values(stages).flat())if(crashed.target[field]!==undefined)assert.deepEqual(final.target[field],crashed.target[field]);
  assert.deepEqual(f.trades.filter(t=>t.id!==r.trade_id),b.trades.filter(t=>t.id!==r.trade_id));
  for(const old of before.actions)assert.deepEqual(final.actions.find(a=>a.trade===old.trade&&a.id===old.id),old);
  assert(row.recovered.some(c=>c.second_redeem_dispatches.length===1));
  for(const cycle of row.recovered)for(const item of cycle.second_redeem_preparations)assert.equal(Object.values(item.status)[0],final.target.queued_second_redeem.txid);
 }
}
function rewrite(s,r,mutate) {
 const row=s.sealed_rows[1].find(v=>v[0]===r.trade_id),key=Buffer.alloc(32,r.key_byte),aad=Buffer.from(JSON.stringify(['state',row[0],row[1]])),prior=Buffer.from(row[2],'hex');
 const state=JSON.parse(decryptXChaCha(key,aad,prior));mutate(state);
 const cipher=createCipheriv('chacha20-poly1305',hchacha20(key,prior.subarray(0,16)),Buffer.concat([Buffer.alloc(4),prior.subarray(16,24)]),{authTagLength:16});cipher.setAAD(aad);
 row[2]=Buffer.concat([prior.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 s.trades.find(t=>t.id===r.trade_id).sealed_digest=hash(Buffer.from(row[2]));s.actual_digest=hash(Buffer.from(JSON.stringify(s.sealed_rows)));if(s.pending===null)s.current_digest=s.actual_digest;
}
function publicVerify(result) {
 assert.deepEqual(project(result),result);assert.equal(result.verification.public_body_sha256,hash(Buffer.from(JSON.stringify(result.report))));
 assert.equal(result.verification.checkpoint_exits,12);assert.equal(result.verification.ambiguous_reopens_rejected,3);assert.equal(result.verification.ordinary_recoveries,9);assert.equal(result.verification.children_reaped,24);
 assert.equal(result.verification.private_rows_removed,true);assert.equal(result.verification.unbroadcast_preimages_and_witness_absent,true);assert.equal(result.verification.private_negative_cases_rejected.length,12);
 verify(result.report,false);
}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),r=JSON.parse(raw);verify(r,true);
  const negatives=[['checkpoint',x=>x.matrix.rows[2].crashed_disk.pending[1]='00'.repeat(32)],['signed-risk',x=>{x.preparation.preparation_policy.reveal_policy.reveal.first.min_confirmations=0;for(const row of x.matrix.rows)row.grant=structuredClone(x.preparation);}],['phase',x=>x.matrix.rows[0].phase='unknown'],['exit',x=>x.matrix.rows[0].supervisor_events[1].exit_code=0],['grant',x=>x.matrix.rows[0].grant.preparation_policy.use_bound_local_secret=false],['signature',x=>x.take.signature='00'.repeat(64)],['signer-retry',x=>x.matrix.rows[2].signer_calls++],['broadcast',x=>x.matrix.rows[0].broadcasts.bitcoin=1],
   ['authenticated-secret',x=>rewrite(x.matrix.rows[10].final_disk,x,t=>t.secret_hex='00'.repeat(32))],['authenticated-exposure-tip',x=>rewrite(x.matrix.rows[10].final_disk,x,t=>t.exposure_record.risk_evidence.first.tip=Array(32).fill(0))],['authenticated-witness',x=>rewrite(x.matrix.rows[10].final_disk,x,t=>t.queued_second_redeem.raw_hex='00')],['authenticated-no-exposure',x=>rewrite(x.matrix.rows[10].final_disk,x,t=>{delete t.exposure_record;delete t.secret_hex;t.secret_exposure_possible=false;})]];
  for(const [,mutate] of negatives){const bad=structuredClone(r);mutate(bad);let rejected=false;try{verify(bad,true);}catch{rejected=true;}assert(rejected);}
  snapshots=spends=headers=0;signatures.clear();preimages.clear();verify(r,true);
  const report=project(r),encoded=JSON.stringify(report);for(const s of preimages)assert(!encoded.includes(s));
  console.log(JSON.stringify({report,verification:{scope:r.scope,private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),checkpoint_exits:12,ambiguous_reopens_rejected:3,ordinary_recoveries:9,children_reaped:24,snapshot_decrypt_calls:snapshots,redeem_signature_checks:spends,header_pow_checks:headers,unique_signed_events:signatures.size,random_preimages_checked:preimages.size,private_negative_cases_rejected:negatives.map(([n])=>n),private_rows_removed:true,unbroadcast_preimages_and_witness_absent:true}}));
 } else if(process.argv[2]==='--public-report') {
  const result=JSON.parse(readFileSync(process.argv[3]));publicVerify(result);
  const negatives=[['phase',x=>x.report.matrix.rows[0].phase='unknown'],['exit',x=>x.report.matrix.rows[0].supervisor_events[1].exit_code=0],['grant',x=>x.report.matrix.rows[0].grant.preparation_policy.use_bound_local_secret=false],['epoch',x=>x.report.matrix.rows[0].final_disk.writer_epoch++],['header',x=>x.report.chains.first.headers[0]='00'.repeat(80)],['signer',x=>x.report.matrix.rows[2].signer_calls++]];
  for(const [,mutate] of negatives){const bad=structuredClone(result);mutate(bad);bad.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(bad.report)));let rejected=false;try{publicVerify(bad);}catch{rejected=true;}assert(rejected);}
  console.log(JSON.stringify({scope:result.report.scope,public_negative_cases_rejected:negatives.map(([n])=>n),private_proof:'requires local fixture rerun'}));
 } else throw Error('mode required');
} catch(error) {
 console.error('native reveal verification rejected');const frame=error.stack?.split('\n').find(line=>line.trim().startsWith('at '));if(frame)console.error(frame.trim());process.exitCode=1;
}

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {block,headers} from './verify_ancestor_inputs.mjs';
const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex');
const tagged=(tag,b)=>{const t=sha(Buffer.from(tag));return hash(Buffer.concat([t,t,b]));};
const digest=(tag,v)=>tagged(tag,Buffer.from(canonicalize(v)));
const phases={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84};
const fields=['first_funding_notice_event','first_funding_notice_event_id','first_funding_outpoint','frozen_funding','funding_input_locators','funding_released','peer_first_funding_confirmation','peer_ready_event','peer_ready_event_id','staged_at_utc'];
const baseFields=['config_version','journal_key_path','base_asset_profile_path','quote_asset_profile_path','base_dust_sat','quote_dust_sat','max_blocks','interval_ms','bitcoin','purity','journal_path','checkpoint_path'];
let decrypts=0,fundingChecks=0,headerChecks=0;const signedEvents=new Set(),secrets=new Set(),fundings=new Set();
function visit(v,r) {
 if(v===null||typeof v!=='object')return;
 if(v.event_id!==undefined&&v.signature!==undefined) {
  const {event_id,signature,...body}=v;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));signedEvents.add(event_id);
 }
 if(v.secret_hex!==undefined){assert.match(v.secret_hex,/^[0-9a-f]{64}$/);assert.equal(hash(Buffer.from(v.secret_hex,'hex')),r.accept.payload.settlement.secret_hash);secrets.add(v.secret_hex);}
 for(const child of Object.values(v))visit(child,r);
}
function project(v) {
 if(Array.isArray(v))return v.map(project);
 if(v!==null&&typeof v==='object'){assert(!Object.hasOwn(v,'secret_hex'));return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='sealed_rows').map(([k,x])=>[k,project(x)]));}
 return v;
}
function stable(s){assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);}
function open(s,key,r) {
 decrypts++;const [epoch,rows,outbox]=s.sealed_rows;assert.equal(epoch,s.writer_epoch);assert.equal(hash(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 assert.deepEqual(s.trades,rows.map(([id,revision,sealed])=>({id,revision,sealed_digest:hash(Buffer.from(sealed))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,sealed,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(sealed))})));
 const decode=(aad,c)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,key),Buffer.from(JSON.stringify(aad)),Buffer.from(c,'hex')));
 const states=new Map(rows.map(([id,revision,c])=>[id,decode(['state',id,revision],c)]));
 const actions=outbox.map(([trade,id,c,sent])=>({trade,id,sent,payload:decode(['action',trade,id],c)}));
 for(const s of states.values())visit(s,r);for(const a of actions)visit(a,r);
 const target=states.get(r.trade_id);assert(target);const role=target.ready_event.payload.sender_role;
 assert.equal(target.ready_sent,true);assert.equal(target.watch_installed,true);assert.notEqual(target.recovery_only,true);
 assert.equal(target.ready_event.payload.agreement_id,r.accept.payload.agreement_id);assert.equal(target.watch_plan.agreement_id,r.accept.payload.agreement_id);
 assert.deepEqual(target.signed_agreement_transcript,{version:'1',verified_at_utc:r.accept.created_at,future_tolerance_seconds:'0',order:r.order,take:r.take,accept:r.accept});
 if(role==='Initiator') {
  const secret=target.initiator_secret;assert(secret);assert.deepEqual(secret,states.get(secret.storage_id).local_swap_secret);
  assert.equal(secret.creator_party,r.creator_party);assert.equal(secret.creator_pubkey,r.creator_party==='maker'?r.order.author_pubkey:r.take.author_pubkey);
  assert.equal(secret.order_id,r.order.event_id);assert.equal(secret.network_context,r.order.network_context);
  assert.equal(secret.reference_id,r.creator_party==='maker'?r.take.event_id:'11'.repeat(32));
  assert.equal(secret.secret_hash,r.accept.payload.settlement.secret_hash);assert.notEqual(secret.secret_hash,r.fixture_secret_hash);
  assert.equal(secret.storage_id,digest('Purity/LocalSwapSecret/v1',Object.fromEntries(['order_id','network_context','creator_party','creator_pubkey','reference_id'].map(k=>[k,secret[k]]))));
 } else {assert.equal(role,'Participant');assert.equal(target.initiator_secret,undefined);}
 assert.notEqual(target.secret_exposure_possible,true);assert.equal(target.queued_second_redeem,undefined);
 const funds=actions.filter(a=>a.payload.type.startsWith('BROADCAST_'));assert(funds.length<=1);
 assert.equal(target.funding_released===true,funds.length===1);
 for(const a of funds){assert.equal(a.trade,r.trade_id);assert.equal(a.id,'funding:'+target.frozen_funding.txid);assert.equal(a.sent,0);assert.deepEqual(a.payload,{type:'BROADCAST_FUNDING',...Object.fromEntries(['txid','raw_hex'].map(k=>[k,target.frozen_funding[k]]))});}
 return {states,target,actions,funds};
}
function withoutTime(t){const x=structuredClone(t);for(const c of Object.values(x.watch_cursors??{}))delete c.observed_at_utc;return x;}
function verifyCandidate(t,g,r) {
 if(t.frozen_funding===undefined)return;
 const terms=r.accept.payload.settlement,term=terms[g.leg],grant=g.grant.trades[0];
 verifyFunding({frozen_funding:t.frozen_funding,funding_input_locators:t.funding_input_locators,funding_released:false,pending_funds:0},BigInt(term.amount),htlcScript(term,terms.secret_hash),{feeCap:BigInt(grant.policy.risk.max_fee_sat)});fundingChecks++;fundings.add(t.frozen_funding.txid);
 const own=g.leg==='first'?r.first_chain:r.second_chain,other=own==='bitcoin'?'purity':'bitcoin';
 const locator=g.stage==='freeze'?grant.inputs[0].locator:g.root_locator;
 assert.equal(t.frozen_funding.prevouts.length,1);assert.equal(locator.root_height,1);assert.equal(locator.root_vout,0);assert.deepEqual(locator.steps,[]);
 assert.equal(locator.outpoint,locator.root_txid+':0');
 const persisted={...locator,root_height:'1',root_vout:'0'};
 assert.deepEqual(t.funding_input_locators,{version:'1',funding_txid:t.frozen_funding.txid,
  intended_profile:term.chain_profile,opposite_profile:terms[g.leg==='first'?'second':'first'].chain_profile,inputs:[persisted]});
 const root=block(g.chains[own].root_block,locator.intended_root_block)[0];
 const opposite=block(g.chains[other].root_block,locator.opposite_root_block)[0];assert.equal(root.txid,locator.root_txid);assert.notEqual(root.txid,opposite.txid);
 assert.deepEqual(t.frozen_funding.prevouts[0],{txid:root.txid,vout:'0',amount_sat:root.outputs[0].value.readBigUInt64LE().toString(),script_pubkey:root.outputs[0].script.toString('hex')});
 assert(Number.isSafeInteger(Number(t.staged_at_utc))&&Number(t.staged_at_utc)>=Number(r.accept.created_at));
 if(g.leg==='second') {
  const first=g.first_confirmation;assert.deepEqual(t.first_funding_outpoint,{txid:first.record.txid,vout:'0'});
  assert.equal(t.first_funding_notice_event.event_id,t.first_funding_notice_event_id);
  assert.equal(t.first_funding_notice_event.payload.txid,first.record.txid);assert.equal(t.first_funding_notice_event.payload.agreement_id,r.accept.payload.agreement_id);
  assert.equal(t.peer_first_funding_confirmation.block_hash,first.confirmed.blockhash);
 }
}
function verify(r,privateMode) {
 assert.equal(r.scope,'native-agent-funding-checkpoint-v1');assert.deepEqual(r.nodes,{bitcoin:310100,purity:290400});visit(r,r);
 assert.equal(r.trade_id,r.accept.payload.trade_id);assert.equal(r.accept.payload.take_id,r.take.event_id);assert.equal(r.take.payload.order_id,r.order.event_id);
 assert.equal(r.accept.payload.agreement_id,digest('Purity/Settlement/v1',r.accept.payload.settlement));
 assert.equal(r.trade_id,tagged('Purity/Trade/v1',Buffer.concat([Buffer.from(r.order.event_id,'hex'),Buffer.from(r.take.event_id,'hex'),Buffer.from(r.accept.nonce,'hex')])));
 assert.equal(r.accept.payload.settlement.initiator_party,r.creator_party);assert.notEqual(r.first_chain,r.second_chain);
 assert.deepEqual(r.groups.map(g=>[g.leg,g.stage]),[['first','freeze'],['first','queue'],['second','freeze'],['second','queue']]);
 for(const g of r.groups) {
  const {leg,stage,matrix:m}=g,own=leg==='first'?r.first_chain:r.second_chain,other=own==='bitcoin'?'purity':'bitcoin';
  assert.equal(g.party,leg==='first'?r.creator_party:(r.creator_party==='maker'?'taker':'maker'));assert.equal(g.key_byte,g.party==='maker'?41:42);
  assert.deepEqual(g.baseline_before,g.baseline_after);assert.deepEqual(g.relay_before,g.relay_after);assert.deepEqual(g.chain_before,g.chain_after);
  assert.deepEqual(m.source_before,m.source_after);stable(m.source_before);assert.equal(m.same_config_supervision,true);assert.equal(m.no_broadcast_or_network_grants,true);
  assert.deepEqual(m.rows.map(v=>v.phase),Object.keys(phases));assert.equal(g.grant.trades.length,1);assert.equal(g.grant.trades[0].trade_id,r.trade_id);
  const paths={};for(const name of [own,other]) {
   const c=g.chains[name],profile=c.profile;assert.equal(profile.network,'regtest');assert.equal(profile.chain,name);paths[name]=headers(c);headerChecks+=c.headers.length;
   const term=r.accept.payload.settlement[name===r.first_chain?'first':'second'];assert.equal(term.chain_profile,digest('Purity/ChainProfile/v1',profile));
   assert.equal(paths[name][0],profile.identity.genesis_hash);assert.equal(paths[name][Number(profile.identity.anchor_height)],profile.identity.anchor_hash);
   const root=block(c.root_block,paths[name][1])[0];assert.equal(root.inputs[0].script[0],0x51);assert.deepEqual(c.mempool,[]);
   assert.deepEqual(g.chain_before[name],Object.fromEntries(['tip','input_utxo','mempool'].map(k=>[k,c[k]])));
  }
  const locator=g.stage==='freeze'?g.grant.trades[0].inputs[0].locator:g.root_locator;
  assert.equal(locator.intended_root_block,paths[own][1]);assert.equal(locator.opposite_root_block,paths[other][1]);
  assert(g.chains[own].tip.blocks>=g.grant.trades[0].policy.risk.min_root_depth&&g.chains[other].tip.blocks>=g.grant.trades[0].policy.risk.min_root_depth);
  const root=block(g.chains[own].root_block,paths[own][1])[0],utxo=g.chains[own].input_utxo;assert(utxo);assert.equal(utxo.coinbase,true);assert.equal(utxo.confirmations,g.chains[own].tip.blocks);
  assert.equal(utxo.scriptPubKey.hex,root.outputs[0].script.toString('hex'));assert.equal(BigInt(Math.round(utxo.value*1e8)),root.outputs[0].value.readBigUInt64LE());
  if(leg==='second') {
   const first=g.first_confirmation;assert(first);const p=g.chains[r.first_chain],height=paths[r.first_chain].indexOf(first.confirmed.blockhash);assert(height>0);
   const tx=block(first.block,first.confirmed.blockhash).find(t=>t.txid===first.record.txid);assert(tx);assert.equal(tx.raw.toString('hex'),first.record.raw_hex);assert.equal(first.confirmed.hex,first.record.raw_hex);
   const term=r.accept.payload.settlement.first;verifyFunding({frozen_funding:first.record,funding_input_locators:first.locators,funding_released:false,pending_funds:0},BigInt(term.amount),htlcScript(term,r.accept.payload.settlement.secret_hash));fundingChecks++;
   assert.equal(first.confirmed.confirmations,p.tip.blocks-height+1);assert(first.confirmed.confirmations>=g.grant.trades[0].policy.risk.min_first_confirmations);
   assert.equal(first.utxo.scriptPubKey.hex,'0020'+hash(htlcScript(term,r.accept.payload.settlement.secret_hash)));assert.equal(BigInt(Math.round(first.utxo.value*1e8)),BigInt(term.amount));assert.equal(first.utxo.confirmations,first.confirmed.confirmations);
  } else assert.equal(g.first_confirmation,null);
  const source=privateMode?open(m.source_before,g.key_byte,r):null;
  if(source){assert.equal(source.target.ready_event.payload.sender_role,leg==='first'?'Initiator':'Participant');assert.equal(source.target.funding_released===true,false);assert.equal(Boolean(source.target.frozen_funding),stage==='queue');verifyCandidate(source.target,g,r);}
  for(const row of m.rows) {
   const {before_disk:b,crashed_disk:c,final_disk:f,phase}=row;assert.equal(row.stage,stage);assert.equal(row.exit_code,phases[phase]);
   assert.equal(row.packet.trade_id,r.trade_id);assert.equal(row.packet.stage,stage);assert.equal(row.packet.phase,phase);assert.match(row.packet.fault_id,/^[0-9a-f]{64}$/);
   assert.deepEqual(row.ready.fixture_funding_ready.packet,row.packet);const changed=row.ready.fixture_funding_ready.fields;
   if(stage==='freeze'){for(const k of ['frozen_funding','funding_input_locators','staged_at_utc'])assert(changed.includes(k));assert(changed.every(k=>fields.includes(k)));assert.deepEqual([...new Set(changed)].sort(),changed);assert.deepEqual(row.ready.fixture_funding_ready.actions,[]);}
   else{assert.deepEqual(changed,['funding_released']);assert.deepEqual(row.ready.fixture_funding_ready.actions,['BROADCAST_FUNDING']);}
   const revision=b.trades.find(t=>t.id===r.trade_id).revision;assert.equal(row.ready.fixture_funding_ready.revision,revision);
   assert.deepEqual(row.copied_disk,m.source_before);assert.equal(b.writer_epoch,m.source_before.writer_epoch+1);stable(b);assert.equal(c.writer_epoch,b.writer_epoch);
   const committed=['after_state_commit','after_finish'].includes(phase);assert.equal(c.trades.find(t=>t.id===r.trade_id).revision,revision+Number(committed));
   if(['before_prepare','after_finish'].includes(phase))stable(c);else{assert.equal(c.pending.length,2);assert.equal(c.current_digest,c.pending[0]);assert.equal(c.actual_digest,c.pending[committed?1:0]);assert.notEqual(c.pending[0],c.pending[1]);}
   assert.deepEqual(c.trades.filter(t=>t.id!==r.trade_id),b.trades.filter(t=>t.id!==r.trade_id));if(stage!=='queue'||!committed)assert.deepEqual(c.outbox,b.outbox);
   const events=['agent_started','agent_exited','restarting','agent_started'].concat(phase==='after_prepare'?['agent_exited','restart_budget_exhausted']:['stopped']);
   assert.deepEqual(row.supervisor_events.map(v=>v.event),events);assert.notEqual(row.supervisor_events[0].pid,row.supervisor_events[3].pid);assert.equal(row.supervisor_events[1].exit_code,phases[phase]);assert.equal(row.supervisor_events[2].delay_seconds,4);
   assert.equal(row.config_unchanged,true);assert.equal(row.children_reaped,true);assert.equal(row.ambiguous_refused_without_write,phase==='after_prepare');
   const grantField=stage==='freeze'?'funding_preparation':'funding_queue';assert.deepEqual(row.config_fields,[...baseFields,grantField,'public_regtest_funding_fault']);assert.deepEqual(row.grant,g.grant);
   const expected=stage==='freeze'?(phase==='before_prepare'?2:1):0;assert.equal(row.signer_calls,expected);assert.equal(row.quotes[own],expected);assert.equal(row.quotes[other],0);assert.deepEqual(row.broadcasts,{bitcoin:0,purity:0});
   assert.deepEqual(row.records.filter(v=>v.fixture_funding_sign).map(v=>v.fixture_funding_sign),Array.from({length:expected},()=>({trade_id:r.trade_id,input_count:1})));
   assert.deepEqual(row.records.filter(v=>v.fixture_checkpoint_exit).map(v=>v.fixture_checkpoint_exit),[{phase,ordinal:1}]);assert.equal(row.records.filter(v=>v.fixture_funding_ready).length,1);
   if(phase==='before_prepare'){assert.deepEqual(row.default_refusal,{exit_code:1,disk_unchanged:true,unknown_field_rejected:true});assert.deepEqual(row.invalid.map(v=>v.case),['extra_operation','extra_dispatch','extra_relay','wrong_trade','checkpoint_control','wrong_key']);for(const bad of row.invalid){assert.equal(bad.exit_code,1);assert.equal(bad.disk_unchanged,true);}}
   else{assert.equal(row.default_refusal,null);assert.deepEqual(row.invalid,[]);}
   if(phase==='after_prepare'){assert.deepEqual(f,c);assert.deepEqual(row.recovered,[]);assert.equal(row.supervisor_events[4].exit_code,1);}
   else{stable(f);assert.equal(f.writer_epoch,c.writer_epoch+1);assert.equal(row.recovered.length,2);for(const cycle of row.recovered){assert.equal(cycle.backend_errors,0);assert.deepEqual(cycle.relay_inbox,[]);assert.deepEqual(cycle.relay_outbox,[]);const outcomes=cycle[stage==='freeze'?'funding_preparations':'funding_queues'];assert.equal(outcomes.length,1);assert.equal(outcomes[0].trade_id,r.trade_id);assert((stage==='freeze'?['Frozen','AlreadyFrozen']:['Queued','AlreadyQueued']).includes(Object.keys(outcomes[0].status)[0]));}if(stage==='queue')assert(row.recovered.some(v=>v.funding_dispatches.length===1));}
   if(!privateMode)continue;
   const before=open(b,g.key_byte,r),crashed=open(c,g.key_byte,r),final=open(f,g.key_byte,r);
   assert.deepEqual(withoutTime(before.target),withoutTime(source.target));
   const actual=Object.keys({...before.target,...crashed.target}).filter(k=>JSON.stringify(before.target[k])!==JSON.stringify(crashed.target[k])).sort();assert.deepEqual(actual,committed?changed:[]);
   for(const [id,state] of source.states)if(id!==r.trade_id){assert.deepEqual(before.states.get(id),state);assert.deepEqual(crashed.states.get(id),state);assert.deepEqual(final.states.get(id),state);}
   verifyCandidate(crashed.target,g,r);if(phase==='after_prepare')continue;
   verifyCandidate(final.target,g,r);assert.equal(final.target.funding_released,stage==='queue');
   const allowed=stage==='freeze'?[...fields]:['funding_released'];
   if(leg==='second'&&stage==='queue') {
    assert.equal(before.target.htlc_funding_history,undefined);
    const first=g.first_confirmation,height=paths[r.first_chain].indexOf(first.confirmed.blockhash);
    assert.deepEqual(final.target.htlc_funding_history,{first:[{block_hash:first.confirmed.blockhash,height:String(height),outpoint:first.record.txid+':0'}]});
    allowed.push('htlc_funding_history');
   }
   assert.deepEqual(withoutTime(final.target),{...withoutTime(before.target),...Object.fromEntries(allowed.filter(k=>final.target[k]!==undefined).map(k=>[k,final.target[k]]))});
   if(committed)for(const k of allowed)if(crashed.target[k]!==undefined)assert.deepEqual(final.target[k],crashed.target[k]);
   assert.deepEqual(f.trades.filter(t=>t.id!==r.trade_id),b.trades.filter(t=>t.id!==r.trade_id));for(const a of before.actions)assert.deepEqual(final.actions.find(x=>x.trade===a.trade&&x.id===a.id),a);
   for(const cycle of row.recovered)assert.equal(Object.values(cycle[stage==='freeze'?'funding_preparations':'funding_queues'][0].status)[0].txid,final.target.frozen_funding.txid);
  }
  if(privateMode)for(const [i,s] of g.baseline_before.entries())open(s,41+i,r);
 }
 if(privateMode)for(const [freeze,queue] of [[r.groups[0],r.groups[1]],[r.groups[2],r.groups[3]]]) {
  const original=open(queue.matrix.source_before,queue.key_byte,r).target.frozen_funding;
  for(const row of freeze.matrix.rows)if(row.phase!=='after_prepare')assert.deepEqual(open(row.final_disk,freeze.key_byte,r).target.frozen_funding,original);
  if(freeze.leg==='first')for(const g of r.groups.slice(2))assert.deepEqual(g.first_confirmation.record,original);
 }
 if(privateMode)assert.equal(secrets.size,1);
}
function rewrite(s,key,trade,mutate) {
 const row=s.sealed_rows[1].find(v=>v[0]===trade),k=Buffer.alloc(32,key),aad=Buffer.from(JSON.stringify(['state',row[0],row[1]])),prior=Buffer.from(row[2],'hex');
 const t=JSON.parse(decryptXChaCha(k,aad,prior));mutate(t);const cipher=createCipheriv('chacha20-poly1305',hchacha20(k,prior.subarray(0,16)),Buffer.concat([Buffer.alloc(4),prior.subarray(16,24)]),{authTagLength:16});cipher.setAAD(aad);
 row[2]=Buffer.concat([prior.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(t))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 s.trades.find(v=>v.id===trade).sealed_digest=hash(Buffer.from(row[2]));s.actual_digest=hash(Buffer.from(JSON.stringify(s.sealed_rows)));if(s.pending===null)s.current_digest=s.actual_digest;
}
function publicVerify(result) {
 assert.deepEqual(project(result),result);assert.equal(hash(Buffer.from(JSON.stringify(result.report))),result.verification.public_body_sha256);
 for(const [k,v] of Object.entries({checkpoint_exits:16,ambiguous_reopens_rejected:4,ordinary_recoveries:12,children_reaped:32,private_rows_removed:true,private_preimages_absent:true}))assert.equal(result.verification[k],v);
 assert.equal(result.verification.private_negative_cases_rejected.length,15);verify(result.report,false);
}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),r=JSON.parse(raw);verify(r,true);
  const negatives=[['phase',x=>x.groups[0].matrix.rows[0].phase='unknown'],['exit',x=>x.groups[0].matrix.rows[0].supervisor_events[1].exit_code=0],['checkpoint',x=>x.groups[0].matrix.rows[2].crashed_disk.pending[1]='00'.repeat(32)],['signature',x=>x.take.signature='00'.repeat(64)],['grant',x=>x.groups[1].matrix.rows[0].grant.trades[0].trade_id='00'.repeat(32)],['header',x=>x.groups[0].chains.bitcoin.headers[0]='00'.repeat(80)],['signer',x=>x.groups[0].matrix.rows[0].signer_calls++],['broadcast',x=>x.groups[0].matrix.rows[0].broadcasts.bitcoin=1],
   ...[['authenticated-amount',t=>t.frozen_funding.prevouts[0].amount_sat='1'],['authenticated-raw',t=>t.frozen_funding.raw_hex='00'],['authenticated-locator',t=>t.funding_input_locators.inputs[0].root_height='2'],['authenticated-secret',t=>t.initiator_secret.secret_hex='00'.repeat(32)],['authenticated-release',t=>t.funding_released=true],['authenticated-unrelated',t=>t.unrelated_change=true]].map(([n,mutate])=>[n,x=>rewrite(x.groups[0].matrix.rows[3].final_disk,x.groups[0].key_byte,x.trade_id,mutate)]),
   ['authenticated-funding-history',x=>rewrite(x.groups[3].matrix.rows[3].final_disk,x.groups[3].key_byte,x.trade_id,t=>t.htlc_funding_history.first[0].height='1')]];
  for(const [,mutate] of negatives){const x=structuredClone(r);mutate(x);let rejected=false;try{verify(x,true);}catch{rejected=true;}assert(rejected);}
  decrypts=fundingChecks=headerChecks=0;signedEvents.clear();secrets.clear();fundings.clear();verify(r,true);
  const report=project(r),encoded=JSON.stringify(report);for(const secret of secrets)assert(!encoded.includes(secret));
  console.log(JSON.stringify({report,verification:{scope:r.scope,private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(encoded)),checkpoint_exits:16,ambiguous_reopens_rejected:4,ordinary_recoveries:12,children_reaped:32,snapshot_decrypt_calls:decrypts,funding_signature_checks:fundingChecks,header_pow_checks:headerChecks,unique_signed_events:signedEvents.size,random_preimages_checked:secrets.size,unique_funding_transactions:fundings.size,private_negative_cases_rejected:negatives.map(([n])=>n),private_rows_removed:true,private_preimages_absent:true}}));
 } else if(process.argv[2]==='--public-report') {
  const result=JSON.parse(readFileSync(process.argv[3]));publicVerify(result);
  const negatives=[['phase',x=>x.report.groups[0].matrix.rows[0].phase='unknown'],['exit',x=>x.report.groups[0].matrix.rows[0].supervisor_events[1].exit_code=0],['grant',x=>x.report.groups[0].matrix.rows[0].grant.trades[0].trade_id='00'.repeat(32)],['epoch',x=>x.report.groups[0].matrix.rows[0].final_disk.writer_epoch++],['header',x=>x.report.groups[0].chains.bitcoin.headers[0]='00'.repeat(80)],['signer',x=>x.report.groups[0].matrix.rows[0].signer_calls++]];
  for(const [,mutate] of negatives){const x=structuredClone(result);mutate(x);x.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(x.report)));let rejected=false;try{publicVerify(x);}catch{rejected=true;}assert(rejected);}
  console.log(JSON.stringify({scope:result.report.scope,public_negative_cases_rejected:negatives.map(([n])=>n),private_proof:'requires local fixture rerun'}));
 } else throw Error('mode required');
} catch(error) {console.error('native funding verification rejected');const frame=error.stack?.split('\n').find(v=>v.trim().startsWith('at '));if(frame)console.error(frame.trim());process.exitCode=1;}

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';
import {parseFunding,verifyFunding,htlcScript} from './verify_funding_preparation.mjs';
import {verifyRefund} from './verify_emergency_refund.mjs';
const sha=b=>createHash('sha256').update(b).digest(),hash=b=>sha(b).toString('hex');
const digest=(tag,v)=>{const t=sha(Buffer.from(tag));return hash(Buffer.concat([t,t,Buffer.from(canonicalize(v))]));};
let counts;
function reset(){counts={snapshot_decrypts:0,package_decrypts:0,header_checks:0,funding_signature_checks:0,refund_signature_checks:0,key_signature_checks:0,event_signature_checks:0};}
function project(v) {
 if(Array.isArray(v))return v.map(project);
 if(v!==null&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>!['sealed_rows','private_package'].includes(k)).map(([k,x])=>[k,project(x)]));
 return v;
}
function open(s,p) {
 assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);
 const [epoch,rows,outbox]=s.sealed_rows;assert.equal(epoch,s.writer_epoch);assert.equal(hash(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 assert.deepEqual(s.trades,rows.map(([id,revision,c])=>({id,revision,sealed_digest:hash(Buffer.from(c))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,c,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(c))})));
 const decode=(aad,c)=>{counts.snapshot_decrypts++;return JSON.parse(decryptXChaCha(Buffer.alloc(32,42),Buffer.from(JSON.stringify(aad)),Buffer.from(c,'hex')));};
 assert.equal(rows.length,1);assert.equal(rows[0][0],p.accept.payload.trade_id);
 return {state:decode(['state',rows[0][0],rows[0][1]],rows[0][2]),revision:rows[0][1],
  actions:outbox.map(([trade,id,c,sent])=>({trade,id,sent,payload:decode(['action',trade,id],c)}))};
}
function restore(e,p,pendingFilter=()=>true) {
 const before=open(e.source_disk,p),source=open(e.exported_disk,p),imported=open(e.imported_disk,p),pack=e.private_package;
 assert.equal(e.exported_disk.writer_epoch,e.source_disk.writer_epoch+1);assert.deepEqual(source,before);
 assert.deepEqual(Object.keys(pack).sort(),['ciphertext','trade_id','version']);assert.equal(pack.version,'1');assert.equal(pack.trade_id,p.accept.payload.trade_id);
 assert.equal(e.package_sha256,hash(Buffer.from(canonicalize(pack)+'\n')));
 counts.package_decrypts++;
 const body=JSON.parse(decryptXChaCha(Buffer.alloc(32,59),Buffer.from(JSON.stringify(['purity-recovery-1',pack.trade_id])),Buffer.from(pack.ciphertext,'hex')));
 assert.equal(body.revision,source.revision);assert.deepEqual(body.state,source.state);
 assert.equal(new Set(body.pending.map(a=>a.id)).size,body.pending.length);
 assert.deepEqual(body.pending.slice().sort((a,b)=>a.id.localeCompare(b.id)),
  source.actions.filter(a=>a.sent===0&&pendingFilter(a,source.state)).map(({id,payload})=>({id,payload})).sort((a,b)=>a.id.localeCompare(b.id)));
 assert.deepEqual(imported.actions,[]);
 assert.deepEqual(imported.state,{...source.state,recovery_only:true,restored_revision:source.revision,recovery_pending_actions:body.pending});
 return imported;
}
function authorization(record,p) {
 const {body,context,key_proof}=record,terms=p.accept.payload.settlement;
 assert.equal(context,digest('Purity/LocalRecoveryAuthorization/v1',body));assert.equal(body.kind,'regtest-recovery-authorization-v1');
 assert.equal(body.trade_id,terms.trade_id);assert.equal(body.agreement_id,p.accept.payload.agreement_id);assert.equal(body.role,p.role);
 assert.equal(body.new_trades_allowed,false);assert.match(body.state_digest,/^[0-9a-f]{64}$/);
 const maker=(terms.initiator_party==='maker')===(p.role==='Initiator');
 assert.equal(body.keys.identity_pubkey,terms[maker?'maker_pubkey':'taker_pubkey']);
 assert(schnorr.verify(Buffer.from(key_proof.identity_signature,'hex'),Buffer.from(context,'hex'),Buffer.from(body.keys.identity_pubkey,'hex')));counts.key_signature_checks++;
 for(const leg of ['first','second']) {
  const refund=(p.role==='Initiator')===(leg==='first');assert.equal(body.keys[`${leg}_pubkey`],terms[leg][refund?'refund_pubkey':'redeem_pubkey']);
  assert(secp256k1.verify(Buffer.from(key_proof[`${leg}_signature`],'hex'),Buffer.from(context,'hex'),Buffer.from(body.keys[`${leg}_pubkey`],'hex'),{prehash:false,format:'der',lowS:true}));counts.key_signature_checks++;
 }
 assert.deepEqual(body.deadlines_utc,terms.deadlines);assert.equal(body.chains.length,2);
 for(const [i,leg] of ['first','second'].entries()) {
  const c=body.chains[i];assert.equal(c.tip.chain_profile,terms[leg].chain_profile);
  assert.equal(c.refund_mature,BigInt(c.tip.mtp)>BigInt(terms[leg].refund_locktime));
  const proof=Object.values(p.chains).find(v=>digest('Purity/ChainProfile/v1',v.profile)===c.tip.chain_profile);
  const height=Number(c.tip.height);
  if(p.source==='electrum') {
   assert(proof&&height<=proof.tip.height);
   assert.equal(c.tip.tip_hash,proof.positions[height]);
   continue;
  }
  assert(proof&&height<=proof.tip.blocks);
  const h=Buffer.from(sha(sha(Buffer.from(proof.headers[height],'hex')))).reverse().toString('hex');
  assert.equal(c.tip.tip_hash,h);
  const times=proof.headers.slice(Math.max(0,height-10),height+1).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
  assert.equal(BigInt(c.tip.mtp),BigInt(times[Math.floor(times.length/2)]));
 }
}
function ordinary(a,p) {
 // Reconstruct the unsigned template from the actual three-item refund witness;
 // this adapter checks a transaction, and is never an approval record.
 const bytes=Buffer.from(a.raw_hex,'hex');let o=0;
 const read=n=>{assert(o+n<=bytes.length);const b=bytes.subarray(o,o+n);o+=n;return b;};
 const count=()=>{const n=read(1)[0];assert(n<253);return n;};
 const version=read(4);assert.equal(count(),0);assert.equal(count(),1);const start=o;
 assert.equal(count(),1);read(36);assert.equal(count(),0);read(4);assert.equal(count(),1);read(8);read(count());const end=o;
 assert.equal(count(),3);for(let n=0;n<3;n++)read(count());const lock=read(4);assert.equal(o,bytes.length);
 const term=p.accept.payload.settlement[p.leg],body={kind:'regtest-emergency-refund-v1',outpoint:a.outpoint,
  unsigned_tx:Buffer.concat([version,bytes.subarray(start,end),lock]).toString('hex'),fee_sat:a.fee_sat,max_fee_sat:'700',
  chain:{tip:{mtp:String(p.chains.own.tip.mtp??p.chains.own.tip.mediantime),chain_profile:term.chain_profile},funding_confirmations:'1',status:{state:'unspent'}},
  other_chain_checked:false,new_trades_allowed:false};
 verifyRefund({body,context:digest('Purity/LocalEmergencyRefund/v1',body),raw_hex:a.raw_hex,txid:a.txid},term,p.accept.payload.settlement.secret_hash);
 counts.refund_signature_checks++;
}
function merged(state) {
 const candidates=[...(state.refund_attempts??[])];
 for(const r of state.emergency_refunds??[])if(!candidates.some(a=>a.txid===r.txid)) {
  const prior=candidates.filter(a=>BigInt(a.fee_sat)<BigInt(r.body.fee_sat)).sort((a,b)=>Number(BigInt(a.fee_sat)-BigInt(b.fee_sat))).at(-1);
  candidates.push({agreement_id:r.body.agreement_id,leg:r.body.leg,outpoint:r.body.outpoint,txid:r.txid,raw_hex:r.raw_hex,
   fee_sat:r.body.fee_sat,previous_txid:r.body.replacement?.previous_txid??prior?.txid??null});
 }
 candidates.sort((a,b)=>Number(BigInt(a.fee_sat)-BigInt(b.fee_sat)));return candidates;
}
function observations(state,prior,p,record) {
 const {watch_cursors:oldCursors,watch_hits:oldHits,...oldFixed}=prior;
 const {watch_cursors:cursors,watch_hits:hits,...fixed}=state;assert.deepEqual(fixed,oldFixed);
 for(const [i,leg] of ['first','second'].entries()) {
  const cursor=cursors[leg],tip=record.body.chains[i].tip;
  assert.deepEqual(cursor,{next_height:String(BigInt(tip.height)+1n),observed_at_utc:cursor.observed_at_utc,tip_hash:tip.tip_hash,tip_height:tip.height});
  assert.match(cursor.observed_at_utc,/^[1-9][0-9]*$/);const at=BigInt(cursor.observed_at_utc);
  assert(at>=BigInt(p.observed_start_utc)&&at<=BigInt(p.observed_end_utc));assert(at>=BigInt(oldCursors[leg].observed_at_utc));
 }
 assert.deepEqual(hits.slice(0,(oldHits??[]).length),oldHits??[]);
 assert.equal(new Set(hits.map(h=>h.outpoint)).size,hits.length);
 for(const hit of hits) {
  const term=p.accept.payload.settlement[hit.leg],c=Object.values(p.chains).find(c=>digest('Purity/ChainProfile/v1',c.profile)===term.chain_profile);
  const funding=c.funding;assert(funding);
  const height=p.source==='electrum'?funding.height:
   c.headers.findIndex(raw=>Buffer.from(sha(sha(Buffer.from(raw,'hex')))).reverse().toString('hex')===funding.blockhash);
  assert.deepEqual(hit,{block_hash:funding.blockhash,height:String(height),leg:hit.leg,outpoint:funding.txid+':0',value_sat:term.amount});
 }
}
function verify(p,privateMode) {
 const electrum=p.source==='electrum';
 assert.equal(p.scope,'mixed-refund-history-v1');
 if(!electrum)assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});
 assert.equal(p.role,p.leg==='first'?'Initiator':'Participant');const terms=p.accept.payload.settlement,trade=terms.trade_id;
 assert(Number.isSafeInteger(p.observed_start_utc)&&Number.isSafeInteger(p.observed_end_utc));assert(p.observed_end_utc>=p.observed_start_utc);
 for(const e of [p.order,p.take,p.accept]) {
  const {event_id,signature,...body}=e;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));counts.event_signature_checks++;
 }
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));assert.equal(p.accept.payload.trade_id,trade);
 assert.equal(p.records.length,2);assert.equal(p.attempts.length,4);
 const third=electrum?p.normal_after_authorization.fee_sat:300;
 assert(Number.isSafeInteger(third)&&third>=300&&third<=700);
 assert.deepEqual(p.attempts.map(a=>a.fee_sat),['100','200',String(third),String(third+100)]);
 assert.equal(new Set(p.attempts.map(a=>a.txid)).size,4);
 for(const [i,a] of p.attempts.entries()) {
  assert.equal(a.agreement_id,p.accept.payload.agreement_id);assert.equal(a.leg,p.leg);assert.equal(a.outpoint,p.funding.txid+':0');
  assert.equal(a.previous_txid,i?p.attempts[i-1].txid:null);ordinary(a,p);
 }
 for(const [i,r] of p.records.entries()) {
  verifyRefund(r,terms[p.leg],terms.secret_hash);counts.refund_signature_checks++;
  assert.equal(r.body.trade_id,trade);assert.equal(r.body.agreement_id,p.accept.payload.agreement_id);assert.equal(r.body.leg,p.leg);
  assert.equal(r.raw_hex,p.attempts[2*i+1].raw_hex);assert.equal(r.txid,p.attempts[2*i+1].txid);
 }
 assert.equal(p.records[1].body.replacement.previous_txid,p.attempts[2].txid);
 assert.equal(p.records[1].body.replacement.previous_fee_sat,String(third));assert.equal(p.records[1].body.replacement.min_fee_increment_sat,'100');
 assert.equal(p.records[1].body.chain.status.state,'unspent');
 const positions=(c,tx)=>{
  assert(Number.isSafeInteger(tx.height)&&tx.height>0&&tx.height<=c.tip.height);
  assert.equal(tx.blockhash,c.positions[tx.height]);
  assert.equal(tx.confirmations,c.tip.height-tx.height+1);
  assert.equal(tx.wtxid,Buffer.from(sha(sha(Buffer.from(tx.hex,'hex')))).reverse().toString('hex'));
  counts.indexed_transaction_checks=(counts.indexed_transaction_checks??0)+1;
 };
 const paths={};for(const name of ['own','other']) {
  if(electrum) {
   const c=p.chains[name];
   assert.equal(c.profile.network,'regtest');
   assert.equal(c.tip.hash,c.positions[c.tip.height]);
   for(const [height,id] of Object.entries(c.positions)) {
    assert.match(height,/^[1-9][0-9]*$/);
    assert(Number(height)<=c.tip.height);
    assert.match(id,/^[a-f0-9]{64}$/);
   }
   if(c.funding) {
    positions(c,c.funding);
    const tx=parseFunding(c.funding.hex);
    assert.equal(c.funding.txid,Buffer.from(sha(sha(tx.base))).reverse().toString('hex'));
    const term=terms[name==='own'?p.leg:p.leg==='first'?'second':'first'];
    assert.equal(tx.outputs[0].value.readBigUInt64LE(),BigInt(term.amount));
    assert.equal(tx.outputs[0].script.toString('hex'),'0020'+hash(htlcScript(term,terms.secret_hash)));
   } else assert.equal(p.leg,'first');
   continue;
  }
  const c=p.chains[name];paths[name]=headers(c);counts.header_checks+=paths[name].length;
  assert.equal(c.profile.network,'regtest');assert.equal(c.profile.identity.genesis_hash,paths[name][0]);
  assert.equal(c.profile.identity.anchor_hash,paths[name][Number(c.profile.identity.anchor_height)]);
  if(c.funding) {
   const height=paths[name].indexOf(c.funding.blockhash);assert(height>0);assert.equal(c.funding.confirmations,c.tip.blocks-height+1);
   const tx=block(c.funding_block,c.funding.blockhash).find(t=>t.txid===c.funding.txid);assert.equal(tx?.raw.toString('hex'),c.funding.hex);
   const term=terms[name==='own'?p.leg:p.leg==='first'?'second':'first'];assert.equal(tx.outputs[0].value.readBigUInt64LE(),BigInt(term.amount));
   assert.equal(tx.outputs[0].script.toString('hex'),'0020'+hash(htlcScript(term,terms.secret_hash)));
  } else assert.equal(p.leg,'first');
 }
 assert.equal(digest('Purity/ChainProfile/v1',p.chains.own.profile),terms[p.leg].chain_profile);
 assert.equal(digest('Purity/ChainProfile/v1',p.chains.other.profile),terms[p.leg==='first'?'second':'first'].chain_profile);
 assert.deepEqual(p.chains.own.funding,p.funding);
 if(electrum)positions(p.chains.own,p.settled);
 else for(const [tx,raw] of [[p.funding,p.funding_block],[p.settled,p.settlement_block]]) {
  const height=paths.own.indexOf(tx.blockhash);assert(height>0);assert.equal(tx.confirmations,p.chains.own.tip.blocks-height+1);
  assert.equal(block(raw,tx.blockhash).find(t=>t.txid===tx.txid)?.raw.toString('hex'),tx.hex);
 }
 assert.equal(p.settled.hex,p.attempts[3].raw_hex);assert.equal(p.settled.txid,p.attempts[3].txid);
 assert.equal(p.htlc_utxo,null);assert.deepEqual(p.mempool,[]);assert(p.refund_utxo);
 if(electrum) {
  assert.deepEqual(p.refund_utxo,{tx_hash:p.settled.txid,tx_pos:0,height:p.settled.height,
   value:Number(BigInt(terms[p.leg].amount)-BigInt(p.attempts[3].fee_sat))});
  assert.deepEqual(p.dispatch_refusals,[{case:'wrong_witness',result:{status:'rejected',broadcast_calls:1}},
   {case:'fee_cap',result:{status:'rejected',broadcast_calls:0}}]);
 } else {
  assert.equal(p.chains.own.funding_block,p.funding_block);
  assert.equal(p.refund_utxo.scriptPubKey.hex,terms[p.leg].refund_script);assert.equal(p.refund_utxo.confirmations,p.settled.confirmations);
  const [whole,fraction='']=String(p.refund_utxo.value).split('.');assert.equal(BigInt(whole)*100000000n+BigInt(fraction.padEnd(8,'0')),BigInt(terms[p.leg].amount)-400n);
  assert.equal(p.refund_utxo.bestblock,p.chains.own.tip.bestblockhash);assert.equal(p.refund_utxo.coinbase,false);
  assert.deepEqual(p.dispatch_refusals,[{case:'missing_policy',result:{status:'replacement_policy_blocked',broadcast_calls:0}},
  {case:'insufficient_increment',result:{status:'replacement_policy_blocked',broadcast_calls:0}}]);
 }
 assert.deepEqual(p.stages.map(s=>s.phase),['first_authorization','mixed_unbroadcast','mempool','confirmed','confirmed_reimport']);
 assert.deepEqual(p.seed,p.stages[0].restored);assert.deepEqual(p.seed.source_disk,p.initial.after_disk);
 assert.deepEqual(p.seed.imported_disk,p.first_emergency_before_disk);
 assert.deepEqual(p.stages[1].restored.source_disk,p.normal_after_authorization.after_disk);
 assert.deepEqual(p.stages[1].restored.imported_disk,p.replacement_before_disk);
 for(const [i,s] of p.stages.entries()) {
  const attempts=p.attempts.slice(0,i?4:2),records=p.records.slice(0,i?2:1);
  if(i>=2)assert.deepEqual(s.restored.source_disk,p.phases[i-2].disk);
  const base=privateMode?open(i===0?p.first_emergency_after_disk:i===1?p.replacement_after_disk:s.restored.imported_disk,p):null;
  if(privateMode)assert.deepEqual(open(s.before_disk,p).state,base.state);
  assert.equal(s.restored.imported.recovery_only,true);assert.equal(s.restored.imported.pending_count,0);
  assert.equal(s.restored.imported.authorization_count,s.restored.exported.authorization_count);assert.deepEqual(s.restored.imported_disk.outbox,[]);
  assert.equal(s.before.recovery_only,true);assert.equal(s.before.pending,0);assert.deepEqual(s.before.records,records);
  assert.deepEqual(s.refusals.map(v=>v.mode),['deny','wrong_key','approval_writer']);
  for(const r of s.refusals) {
   assert.equal(r.result.exit_code,r.mode==='deny'?0:1);assert.equal(r.view.recovery_only,true);assert.equal(r.view.pending,0);
   for(const field of ['records','refund_attempts','secret_exposure_possible','watch_reorg_pending'])assert.deepEqual(r.view[field],s.before[field]);
   if(privateMode){const state=open(r.disk,p);assert.equal(state.state.recovery_only,true);assert.deepEqual(state.actions,[]);observations(state.state,base.state,p,s.approved.result.record);}
  }
  assert.equal(s.approved.exit_code,0);assert.equal(s.approved.result.status,'authorized');const record=s.approved.result.record;
  assert.deepEqual(s.approved.review,{status:'awaiting_approval',context:record.context,review:record.body,approval_timeout_seconds:30});authorization(record,p);
  const all=record.body.chains.flatMap(c=>c.transactions),refunds=all.filter(c=>c.action_id.startsWith('refund:'));
  assert.deepEqual(refunds.map(c=>c.txid).sort(),attempts.map(a=>a.txid).sort());assert.equal(new Set(all.map(c=>c.action_id)).size,all.length);
  for(const c of refunds) {
   const a=attempts.find(a=>a.txid===c.txid);assert.equal(c.action_id,'refund:'+a.txid);
   assert.equal(c.candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',{type:'BROADCAST_REFUND',txid:a.txid,raw_hex:a.raw_hex}));
   assert.equal(c.status.state,c.txid===p.attempts[3].txid&&i>=2?(i===2?'mempool':'confirmed'):'not_found');
  }
  assert.equal(s.view.recovery_only,false);assert.deepEqual(s.view.records,records);assert.deepEqual(s.view.refund_attempts,attempts);
  assert.deepEqual(s.view.pending_action_ids.slice().sort(),all.map(c=>c.action_id).sort());
  if(!privateMode)continue;
  restore(s.restored,p);const reviewed=open(s.reviewed_disk,p),authorized=open(s.authorized_disk,p);
  observations(reviewed.state,base.state,p,record);
  assert.equal(record.body.state_digest,digest('Purity/LocalRecoveryState/v1',reviewed.state));
  assert.equal(record.body.writer_epoch,String(s.reviewed_disk.writer_epoch));assert.equal(record.body.journal_revision,String(reviewed.revision));
  assert.equal(record.body.restored_revision,String(reviewed.state.restored_revision));assert.equal(authorized.revision,reviewed.revision+1);
  assert.deepEqual(authorized.state,{...reviewed.state,recovery_only:false,refund_attempts:merged(reviewed.state),
   recovery_authorizations:[...(reviewed.state.recovery_authorizations??[]),record]});
  assert.deepEqual(authorized.actions.map(a=>a.id).sort(),all.map(c=>c.action_id).sort());
  for(const a of authorized.actions){assert.equal(a.trade,trade);assert.equal(a.sent,0);const c=all.find(c=>c.action_id===a.id);assert.equal(c.candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',a.payload));}
 }
 assert.deepEqual(p.phases.map(s=>s.phase),['unbroadcast','mempool','confirmed','confirmed_reimport']);
 for(const [i,s] of p.phases.entries()) {
  assert.equal(s.authorization,p.stages[i+1].phase);assert.equal(s.dispatch.broadcast_calls,i?0:1);
  assert.equal(s.dispatch.status,i===0?(electrum?'replacement_broadcast_accepted':'broadcast_accepted'):i===1?'in_mempool':'confirmed');
  assert.equal(s.final.recovery_only,false);assert.deepEqual(s.final.records,p.records);assert.deepEqual(s.final.refund_attempts,p.attempts);
  if(i>=2)assert.equal(s.final.refund_confirmed_blocks[p.settled.txid],p.settled.blockhash);
  if(privateMode){const final=open(s.disk,p),authorized=open(p.stages[i+1].authorized_disk,p);
   const expected={...authorized.state};
   if(i===2)expected.refund_confirmed_blocks={...(expected.refund_confirmed_blocks??{}),[p.settled.txid]:p.settled.blockhash};
   if(electrum&&i===0) {
    const tip=p.stages[1].approved.result.record.body.chains.find(c=>c.tip.chain_profile===terms[p.leg].chain_profile).tip;
    const [receipt]=final.state.electrum_refund_replacement_dispatches;
    assert(Number.isSafeInteger(receipt.attempted_at_utc)&&receipt.attempted_at_utc>=p.observed_start_utc&&receipt.attempted_at_utc<=p.observed_end_utc);
    expected.electrum_refund_replacement_dispatches=[{state:'accepted',txid:p.settled.txid,wtxid:p.settled.wtxid,
     tip_hash:tip.tip_hash,attempted_at_utc:receipt.attempted_at_utc}];
    assert.equal(final.revision,authorized.revision+2);
   }
   assert.deepEqual(final.state,expected);
   assert.deepEqual(final.actions,authorized.actions);}
 }
 assert.equal(p.initial.fee_sat,100);assert.equal(p.normal_after_authorization.fee_sat,third);
 assert.equal(p.initial.queued.txid,p.attempts[0].txid);assert.equal(p.normal_after_authorization.queued.txid,p.attempts[2].txid);
 if(!privateMode)return;
 const initialBefore=open(p.initial.before_disk,p),initial=open(p.initial.after_disk,p),normalBefore=open(p.normal_after_authorization.before_disk,p),normal=open(p.normal_after_authorization.after_disk,p);
 assert.deepEqual(initial.state.refund_attempts,[p.attempts[0]]);assert.deepEqual(normal.state.refund_attempts,p.attempts.slice(0,3));
 assert.deepEqual(initialBefore.state.refund_attempts??[],[]);assert.deepEqual(normalBefore.state.refund_attempts,p.attempts.slice(0,2));
 for(const [prior,after,a] of [[initialBefore,initial,p.attempts[0]],[normalBefore,normal,p.attempts[2]]]) {
  const expected={...prior.state,refund_attempts:[...(prior.state.refund_attempts??[]),a]};
  const recordsFunding=electrum&&prior===initialBefore&&prior.state.funding_confirmation===undefined;
  if(recordsFunding) {
   const confirmation=after.state.funding_confirmation;
   assert.equal(confirmation.block_hash,p.funding.blockhash);
   assert.equal(confirmation.txid,p.funding.txid);
   assert.equal(confirmation.agreement_id,p.accept.payload.agreement_id);
   assert.equal(confirmation.tip_hash,p.chains.own.positions[confirmation.tip_height]);
   assert.equal(Number(confirmation.confirmations),Number(confirmation.tip_height)-p.funding.height+1);
   expected.funding_confirmation=confirmation;
  }
  assert.equal(after.revision,prior.revision+(recordsFunding?2:1));
  assert.deepEqual(after.state,expected);
  assert.deepEqual(after.actions.filter(x=>x.id==='refund:'+a.txid),[{trade,id:'refund:'+a.txid,sent:0,payload:{type:'BROADCAST_REFUND',txid:a.txid,raw_hex:a.raw_hex}}]);
  assert.deepEqual(after.actions.filter(x=>x.id!=='refund:'+a.txid),prior.actions);
 }
 for(const [before,after,index] of [[p.first_emergency_before_disk,p.first_emergency_after_disk,0],[p.replacement_before_disk,p.replacement_after_disk,1]]) {
  const old=open(before,p),next=open(after,p);assert.equal(old.state.recovery_only,true);assert.equal(next.state.recovery_only,true);assert.deepEqual(old.actions,[]);assert.deepEqual(next.actions,[]);
  assert.equal(next.revision,old.revision+1);assert.deepEqual(next.state,{...old.state,emergency_refunds:[...(old.state.emergency_refunds??[]),p.records[index]]});
 }
 const frozen=initial.state.frozen_funding;
 for(const field of ['order','take','accept'])assert.deepEqual(initial.state.signed_agreement_transcript[field],p[field]);
 assert.equal(initial.state.funding_released,true);
 assert.equal(frozen.raw_hex,p.funding.hex);assert.equal(frozen.txid,p.funding.txid);
 verifyFunding({frozen_funding:frozen,funding_input_locators:initial.state.funding_input_locators,funding_released:false,pending_funds:0},
  BigInt(terms[p.leg].amount),htlcScript(terms[p.leg],terms.secret_hash),
  {feeCap:BigInt(terms[p.leg].fee_cap),fixedFee:electrum?undefined:1000n});counts.funding_signature_checks++;
}
function reseal(s,change,actionId=null) {
 const row=actionId?s.sealed_rows[2].find(row=>row[1]===actionId):s.sealed_rows[1][0];assert(row);
 const aad=Buffer.from(JSON.stringify([actionId?'action':'state',row[0],row[1]])),sealed=Buffer.from(row[2],'hex');
 const state=JSON.parse(decryptXChaCha(Buffer.alloc(32,42),aad,sealed));change(state);
 const nonce=sealed.subarray(0,24),cipher=createCipheriv('chacha20-poly1305',hchacha20(Buffer.alloc(32,42),nonce.subarray(0,16)),Buffer.concat([Buffer.alloc(4),nonce.subarray(16)]),{authTagLength:16});
 cipher.setAAD(aad);row[2]=Buffer.concat([nonce,cipher.update(Buffer.from(canonicalize(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');
 const metadata=actionId?s.outbox.find(r=>r.id===actionId):s.trades[0];metadata.sealed_digest=hash(Buffer.from(row[2]));
 s.actual_digest=hash(Buffer.from(JSON.stringify(s.sealed_rows)));s.current_digest=s.actual_digest;
}
function mutations(p,privateMode) {
 const cases=[q=>q.attempts[2].previous_txid=q.attempts[0].txid,q=>q.attempts.pop(),q=>{q.records[1].body.replacement.previous_txid=q.attempts[0].txid;q.records[1].context=digest('Purity/LocalEmergencyRefundReplacement/v1',q.records[1].body);},
  q=>q.phases[0].dispatch.broadcast_calls=0,q=>q.phases[1].dispatch.broadcast_calls=1,q=>q.stages[0].approved.result.record.key_proof.first_signature='00'.repeat(72),
  q=>q.refund_utxo.value=0,q=>q.htlc_utxo={},q=>q.settled.hex=q.attempts[0].raw_hex,
  q=>q.source==='electrum'?q.chains.own.positions[q.settled.height]='00'.repeat(32):q.chains.own.headers[1]='00'.repeat(80),
  q=>q.stages[2].restored.source_disk.writer_epoch++];
 if(privateMode)cases.push(q=>q.seed.private_package.ciphertext='00'.repeat(80),
  q=>reseal(q.stages[0].authorized_disk,s=>s.refund_attempts[1].previous_txid=null),
  q=>reseal(q.stages[1].authorized_disk,s=>s.refund_attempts.pop()),
  q=>reseal(q.stages[0].reviewed_disk,s=>s.secret_exposure_possible=true),
  q=>reseal(q.first_emergency_after_disk,s=>s.recovery_only=false),
  q=>reseal(q.replacement_after_disk,s=>s.emergency_refunds[1].raw_hex=s.emergency_refunds[0].raw_hex),
  q=>reseal(q.stages[0].refusals[0].disk,s=>s.funding_released=false),
  q=>reseal(q.stages[0].reviewed_disk,s=>s.watch_cursors.second.tip_hash='00'.repeat(32)),
  q=>reseal(q.stages[0].reviewed_disk,s=>s.watch_hits[0].value_sat='1'),
  q=>reseal(q.phases[1].disk,s=>s.secret_exposure_possible=true),
  q=>reseal(q.stages[1].authorized_disk,s=>s.raw_hex=q.attempts[0].raw_hex,'refund:'+q.attempts[3].txid),
  q=>reseal(q.stages[1].authorized_disk,s=>s.type='BROADCAST_FUNDING','refund:'+q.attempts[3].txid));
 for(const change of cases){const q=structuredClone(p);change(q);assert.throws(()=>verify(q,privateMode));}
 return {tampered_report_rejections:cases.length,valid_aead_semantic_rejections:privateMode?11:0};
}
export {reset,project,open,restore,authorization,reseal,counts,digest};
if(import.meta.url===pathToFileURL(process.argv[1]).href)try {
 const privateMode=process.argv[2]==='--local-input';assert(privateMode||process.argv[2]==='--public-report');
 const p=JSON.parse(readFileSync(privateMode?0:process.argv[3],'utf8'));reset();verify(p,privateMode);const positive={...counts};
 const negatives=mutations(p,privateMode);
 if(privateMode)process.stdout.write(JSON.stringify({...project(p),verification:{mode:'local-private',...positive,...negatives}}));
 else console.log(JSON.stringify({status:'passed',mode:'public-projection',...positive,...negatives}));
} catch(error) {
 const frame=String(error.stack??'').split('\n').find(line=>line.includes('verify_mixed_refund_history.mjs:'));
 process.stderr.write('mixed refund history verification rejected'+(frame?' '+frame.trim():'')+'\n');process.exitCode=1;
}

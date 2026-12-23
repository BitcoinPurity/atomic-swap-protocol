import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {parse,verifyCancel,verifyElectrumCancelChain,verifySignatures} from './verify_emergency_funding_cancel.mjs';
import {verifyRefund} from './verify_emergency_refund.mjs';
import {verifyAncestorPreparation} from './verify_ancestor_inputs.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
const immutable=['frozen_funding','funding_cancel','funding_cancel_replacements','emergency_funding_cancel',
 'emergency_funding_cancel_replacements','local_abort_event','funding_cancel_record','secret_exposure_possible'];
function confirmPosition(position,record) {
 assert(Number.isSafeInteger(position.height)&&position.height>0);
 assert.match(position.block_hash,/^[a-f0-9]{64}$/);
 assert.equal(position.txid,record.txid);
 assert.equal(position.wtxid,sha(sha(Buffer.from(record.raw_hex,'hex'))).reverse().toString('hex'));
}
function verifyElectrumAncestors({ancestry,locators,staged}) {
 assert.equal(ancestry.length,2);
 for(const [index,{root,steps}] of ancestry.entries()) {
  const locator=locators[index],raw=Buffer.from(root.raw_hex,'hex');
  assert.equal(raw.subarray(0,41).toString('hex'),'0200000001'+'00'.repeat(32)+'ffffffff');
  const outputOffset=42+raw[41]+4;
  assert.equal(raw[outputOffset],1);
  assert.equal(raw[outputOffset+9],22);
  assert.equal(raw.length,outputOffset+36);
  assert.equal(raw.subarray(-4).toString('hex'),'00000000');
  assert.equal(root.txid,sha(sha(raw)).reverse().toString('hex'));
  confirmPosition(root,root);
  assert.equal(root.txid,locator.root_txid);
  assert.equal(root.height,locator.root_height);
  assert.equal(root.block_hash,locator.intended_root_block);
  assert.notEqual(root.block_hash,locator.opposite_root_block);
  assert.equal(locator.root_vout,0);
  let prevout={txid:root.txid,vout:'0',amount_sat:raw.readBigUInt64LE(outputOffset+1).toString(),
   script_pubkey:raw.subarray(outputOffset+10,outputOffset+32).toString('hex')};
  assert.equal(steps.length,2);
  assert.equal(locator.steps.length,2);
  let height=root.height;
  for(const [hop,record] of steps.entries()) {
   const tx=parse(record.raw_hex,1);
   assert.equal(record.txid,sha(sha(tx.base)).reverse().toString('hex'));
   confirmPosition(record,record);
   assert(record.height>height);
   assert.deepEqual(locator.steps[hop],{txid:record.txid,height:record.height,block_hash:record.block_hash,next_output_vout:0});
   assert.equal(verifySignatures(tx,[prevout],'ancestor input'),2000n);
   prevout={txid:record.txid,vout:'0',amount_sat:tx.outputs[0].value.readBigUInt64LE().toString(),
    script_pubkey:tx.outputs[0].script.toString('hex')};
   height=record.height;
  }
  assert.deepEqual(staged.frozen_funding.prevouts[index],prevout);
  const {root_height,root_vout,steps:locatorSteps,...rest}=locator;
  const savedSteps=locatorSteps.map(({height,next_output_vout,...position})=>
   ({...position,height:String(height),next_output_vout:String(next_output_vout)}));
  assert.deepEqual(staged.funding_input_locators.inputs[index],
   {...rest,root_height:String(root_height),root_vout:String(root_vout),steps:savedSteps});
 }
 assert.notEqual(staged.frozen_funding.prevouts[0].script_pubkey,staged.frozen_funding.prevouts[1].script_pubkey);
}
function approval(record,terms,role) {
 const {body,context,key_proof}=record;assert.equal(context,digest('Purity/LocalRecoveryAuthorization/v1',body));
 assert.equal(body.kind,'regtest-recovery-authorization-v1');assert.equal(body.role,role);assert.equal(body.trade_id,terms.trade_id);
 assert.equal(body.agreement_id,digest('Purity/Settlement/v1',terms));assert.equal(body.new_trades_allowed,false);
 for(const f of ['journal_revision','writer_epoch','restored_revision','reviewed_at_utc'])assert(BigInt(body[f])>0n);
 assert.match(body.state_digest,/^[a-f0-9]{64}$/);assert.deepEqual(body.deadlines_utc,terms.deadlines);
 const maker=(terms.initiator_party==='maker')===(role==='Initiator');assert.equal(body.keys.identity_pubkey,terms[maker?'maker_pubkey':'taker_pubkey']);
 const hash=Buffer.from(context,'hex');assert(schnorr.verify(Buffer.from(key_proof.identity_signature,'hex'),hash,Buffer.from(body.keys.identity_pubkey,'hex')));
 for(const leg of ['first','second']) {
  const refund=(role==='Initiator')===(leg==='first');assert.equal(body.keys[`${leg}_pubkey`],terms[leg][refund?'refund_pubkey':'redeem_pubkey']);
  assert(secp256k1.verify(Buffer.from(key_proof[`${leg}_signature`],'hex'),hash,Buffer.from(body.keys[`${leg}_pubkey`],'hex'),{prehash:false,lowS:true,format:'der'}));
 }
 assert.equal(body.chains.length,2);for(const [i,leg] of ['first','second'].entries()) {
  assert.equal(body.chains[i].tip.chain_profile,terms[leg].chain_profile);
  assert.equal(body.chains[i].refund_mature,BigInt(body.chains[i].tip.mtp)>BigInt(terms[leg].refund_locktime));
 }
 assert(!JSON.stringify(body).includes('raw_hex'));
}
assert(process.argv.length>2);let events=0,cancels=0,children=0,refunds=0,keys=0,rejections=0,mutations=0,amounts=0,unknowns=0,inputChecks=0,multiFunding=0,historyDowngrades=0,historyDispatches=0;
const requireMulti=process.argv.includes('--require-multi-inputs'),requireHistory=process.argv.includes('--require-ordinary-history'),requireAncestors=process.argv.includes('--require-ancestor-inputs');
const reports=[];
let ancestorSignatures=0,ancestorMutations=0,ancestorRejections=0;
for(const path of process.argv.slice(2).filter(p=>!['--require-multi-inputs','--require-ordinary-history','--require-ancestor-inputs'].includes(p))) {
 const p=JSON.parse(readFileSync(path)),terms=p.accept.payload.settlement,s=p.isolated;
 const electrum=p.source==='electrum';
 if(requireHistory)assert.equal(p.ordinary_history,true);
 if(requireAncestors)assert.equal(p.ancestor_input_funding,true);
 if(p.ancestor_input_funding&&!electrum) {
  assert.deepEqual(s.funding_input_locators,p.native_multi_preparation[p.leg].staged.funding_input_locators);
  for(const view of [...p.ordinary_prepared_history.map(r=>r.view),...p.phases.flatMap(r=>[r.before,r.active,r.final]),...p.unknown_input_checks.map(r=>r.view)])assert.deepEqual(view.funding_input_locators,s.funding_input_locators);
 }
 if(requireMulti){assert.equal(p.multi_input_funding,true);assert.equal(s.frozen_funding.prevouts.length,2);}
 assert.equal(p.cancel_reactivation,true);
 if(electrum) {
  assert.equal(p.peer_electrum_reconnected,true);
  assert.equal(p.peer_electrum_requests_after_isolation,0);
 } else assert.equal(p.other_chain_restarted,true);
 assert.equal(s.recovery_only,true);
 assert.deepEqual(s.pending_action_ids,[]);assert.equal(p.role,p.leg==='first'?'Initiator':'Participant');
 for(const event of [p.order,p.take,p.accept,s.local_abort_event]) {
  const {event_id,signature,...body}=event;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events++;
 }
 assert.equal(p.take.payload.order_id,p.order.event_id);assert.equal(p.accept.payload.take_id,p.take.event_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));
 const history=p.ordinary_history===true;
 if(!history){assert.equal(p.initial.signer_calls,1);assert.deepEqual(p.initial.review,s.emergency_funding_cancel);}
 assert.equal(p.prepared.signer_calls,1);
 const all=[s.funding_cancel,...s.funding_cancel_replacements];assert.equal(all.length,history?4:2);assert.equal(s.emergency_funding_cancel_replacements.length,1);
 for(const [i,c] of all.entries()) {
  const unsigned=verifyCancel(c,s.frozen_funding);cancels++;
  const record=history?(i===all.length-1?s.emergency_funding_cancel_replacements[0]:null):i?s.emergency_funding_cancel_replacements[0]:s.emergency_funding_cancel;
  if(record) {
  const b=record.body;
  assert.equal(record.context,digest(`Purity/LocalEmergencyFundingCancel${i?'Replacement':''}/v1`,b));
  assert.equal(b.kind,`regtest-emergency-funding-cancel${i?'-replacement':''}-v1`);assert.equal(Object.keys(b).length,i?19:18);
  assert.equal(b.unsigned_tx,unsigned);assert.equal(b.trade_id,terms.trade_id);assert.equal(b.agreement_id,p.accept.payload.agreement_id);assert.equal(b.leg,p.leg);
  assert.equal(b.funding_txid,s.frozen_funding.txid);assert.deepEqual(b.cancel_request,s.funding_cancel_record);assert.equal(b.cancel_request.abort_event_id,s.local_abort_event.event_id);
  assert.equal(b.cancel_request.cutoff_utc,terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc']);
  if(electrum)verifyElectrumCancelChain(b.chain,s.frozen_funding);
  if(i){assert.equal(record.txid,c.txid);assert.equal(c.previous_txid,all[i-1].txid);assert.equal(b.replacement.previous_min_fee_increment_sat,'2000');if(!electrum)assert.equal(b.chain.package.fee_sat,(BigInt(all[i-1].fee_sat)+1000n).toString());}
  }
  if(i) {assert.equal(c.previous_txid,all[i-1].txid);assert(BigInt(c.fee_sat)>=BigInt(all[i-1].fee_sat)+BigInt(all[i-1].min_fee_increment_sat));}
  for(let input=0;input<(p.multi_input_funding?s.frozen_funding.prevouts.length:1);input++) {
   const bad=structuredClone(s.frozen_funding.prevouts);bad[input].amount_sat=(BigInt(bad[input].amount_sat)+1n).toString();
   assert.throws(()=>verifySignatures(parse(c.raw_hex,1),bad,'cancellation'),/BIP143 cancellation signature/);amounts++;
  }
 }
 const predecessor=all.at(-2),latest=all.at(-1);
 assert.equal(latest.fee_sat,(BigInt(predecessor.fee_sat)+3000n).toString());
 if(electrum) {
  assert.deepEqual(p.earlier_observations,all.slice(0,-1).map(c=>({txid:c.txid,result:{status:'cancel_in_mempool',broadcast_calls:0}})));
  assert.deepEqual(p.dispatch_refusals.map(r=>r.mode),['denied','wrong_txid','wrong_witness','fee_cap','unknown_spend']);
  confirmPosition(p.positions.cancel,latest);
  confirmPosition(p.positions.funding,s.frozen_funding);
  assert.notEqual(p.positions.cancel.block_hash,p.positions.funding.block_hash);
  assert.deepEqual(p.refund_gate_checks??[],p.ordinary_unknown_inputs&&!history&&p.leg==='first'&&!p.reverse ? [
   {case:'funding_position_changed',error:'Backend',electrum_submissions:0},
   {case:'wrong_witness',status:'rejected',electrum_submissions:0},
  ] : []);
 } else {
  const base=parse(predecessor.raw_hex,1),prev=[{txid:predecessor.txid,vout:'0',amount_sat:base.outputs[0].value.readBigUInt64LE().toString(),script_pubkey:base.outputs[0].script.toString('hex')}];
  assert.equal(p.children.length,2);for(const c of p.children) {assert.equal(verifySignatures(parse(c.raw_hex,1),prev,'child'),BigInt(c.fee_sat));children++;}
  assert.deepEqual(p.budget,{status:'local_policy_rejected',broadcast_calls:0});
  assert.deepEqual(p.budget_package,{txid:predecessor.txid,fee_sat:(BigInt(predecessor.fee_sat)+2000n).toString(),count:'2'});
  assert(BigInt(latest.fee_sat)<BigInt(p.budget_package.fee_sat)+BigInt(predecessor.min_fee_increment_sat));
  assert(p.dispatch_refusals.some(r=>r.mode==='package_changed_after_admission'));rejections++;
 }
 for(const r of p.dispatch_refusals){assert.equal(r.status,'local_policy_rejected');assert.equal(r.broadcast_calls,0);rejections++;}
 assert.deepEqual(p.phases.map(r=>r.phase),['unbroadcast','mempool','confirmed','confirmed_reimport','late_funding','late_refund']);
 const cancelActions=all.map(c=>`cancel:${c.txid}`),fundingId=`funding:${s.frozen_funding.txid}`;
 if(history) {
  assert.equal(s.emergency_funding_cancel,null);assert.equal(p.ordinary_prepared_history.length,3);
  if(!electrum){assert.deepEqual(p.compatibility_budget,{status:'local_policy_rejected',broadcast_calls:0});rejections++;}
  assert.deepEqual(all.slice(0,3).map(c=>c.fee_sat),['6000','8000','10000']);
  for(const [i,row] of p.ordinary_prepared_history.entries()) {
   assert.equal(row.prepared.ordinary,true);assert.equal(row.prepared.txid,all[i].txid);
   if(!electrum)assert.equal(row.dispatched.status,'broadcast_accepted');
   assert.equal(row.view.recovery_only,false);assert.equal(row.view.emergency_funding_cancel,null);assert.equal(row.view.emergency_funding_cancel_replacements,null);
   assert.deepEqual(row.view.funding_cancel,all[0]);assert.deepEqual(row.view.funding_cancel_replacements,i?all.slice(1,i+1):null);
   if(!electrum)assert.deepEqual(row.pool,[all[i].txid]);
   assert.deepEqual([...row.view.pending_action_ids].sort(),[s.local_abort_event.event_id,cancelActions[i]].sort());
   assert(!row.view.pending_action_ids.includes(fundingId));
  }
  assert.deepEqual(p.history_downgrade_checks.map(c=>[c.scope,c.mode]),['isolated','active'].flatMap(scope=>['truncate','reorder','predecessor','minimum','initial','approval','termination'].map(mode=>[scope,mode])));
  for(const c of p.history_downgrade_checks){assert.deepEqual(c.result,{rejected:true,state_preserved:true,pending_preserved:true});historyDowngrades++;rejections++;}
  if(!electrum) {
  assert.equal(p.initial_dispatch_rejected.approval,null);assert.deepEqual(p.initial_dispatch_rejected.result,{state:'rejected'});assert.equal(p.initial_dispatch_rejected.state_preserved,true);rejections++;
  assert.equal(p.older_candidate_dispatches.length,4);
  for(const [i,c] of p.older_candidate_dispatches.entries()) {
   assert.equal(c.conflict_txid,all[Math.floor(i/2)].txid);assert.equal(c.legacy,i%2===1);
   assert.deepEqual(c.result,{status:'broadcast_accepted',broadcast_calls:1});assert.deepEqual(c.final_pool,[latest.txid]);
   if(c.legacy)assert.equal(c.held,null);else{assert.deepEqual(c.held,{status:'local_policy_rejected',broadcast_calls:0});rejections++;}
   historyDispatches++;
  }
  }
 }

 if(electrum&&p.ordinary_unknown_inputs) {
  const multi=p.multi_input_funding===true;
  const unknownsUnderReview=multi?p.unknown_input_transactions:[p.unknown_input_transaction];
  const unknown=unknownsUnderReview.at(-1);
  if(multi) {
   assert.equal(new Set(unknownsUnderReview.map(row=>row.txid)).size,2);
   assert.deepEqual(unknownsUnderReview.map(row=>row.prevouts),s.frozen_funding.prevouts.map(prevout=>[prevout]));
   assert.deepEqual(unknown,p.unknown_input_transaction);
   assert.deepEqual(Object.keys(p.native_multi_preparation),p.leg==='first'?['first']:['first','second']);
   for(const [leg,prepared] of Object.entries(p.native_multi_preparation)) {
    const {staged,queued,locators}=prepared;
    const frozen=staged.frozen_funding,tx=parse(frozen.raw_hex,2);
    assert.equal(staged.signer_calls,2);
    assert.equal(staged.pending_funds,0);
    assert.equal(staged.funding_released,false);
    assert.equal(frozen.prevouts.length,2);
    assert.deepEqual(locators.map(row=>row.root_height),[1,2]);
    assert.deepEqual(locators.map(row=>row.outpoint),frozen.prevouts.map(prevout=>`${prevout.txid}:${prevout.vout}`));
    if(p.ancestor_input_funding) {
     verifyElectrumAncestors(prepared);
     ancestorSignatures+=4;
     assert.deepEqual(prepared.input_rejections.map(row=>row.mode),['root','block','height','transaction','output','missing_step','ownership']);
     for(const {result,inputs_unspent} of prepared.input_rejections) {
      assert(result.result.Err);
      assert.equal(result.signer_calls,0);
      assert.equal(result.revision,result.before_revision);
      assert.equal(result.frozen_funding,null);
      assert.equal(result.funding_input_locators,null);
      assert.equal(result.pending_funds,0);
      assert.deepEqual(inputs_unspent,[true,true]);
      ancestorRejections++;
     }
     const mutations=[
      row=>row.locators[1].root_txid='00'.repeat(32),row=>row.locators[1].steps[1].height--,
      row=>row.locators[1].steps[1].block_hash='00'.repeat(32),row=>row.locators[1].steps[1].txid='00'.repeat(32),
      row=>row.locators[1].steps[1].next_output_vout=1,row=>row.locators[1].steps.pop(),
      row=>row.ancestry[1].steps.reverse(),row=>row.locators[1].opposite_root_block=row.locators[1].intended_root_block,
      row=>row.staged.frozen_funding.prevouts[1].amount_sat='1',row=>row.staged.funding_input_locators.inputs[1].steps.pop(),
     ];
     for(const mutate of mutations){const row=structuredClone(prepared);mutate(row);assert.throws(()=>verifyElectrumAncestors(row));ancestorMutations++;}
    } else {
     assert(locators.every(row=>row.root_txid===row.outpoint.split(':')[0]&&row.root_vout===0&&row.intended_root_block!==row.opposite_root_block));
    }
    assert.equal(frozen.txid,sha(sha(tx.base)).reverse().toString('hex'));
    assert.equal(tx.outputs[0].value.readBigUInt64LE(),BigInt(terms[leg].amount));
    assert.equal(tx.outputs[0].script.toString('hex'),'0020'+sha(htlcScript(terms[leg],terms.secret_hash)).toString('hex'));
    const fee=verifySignatures(tx,frozen.prevouts,'native multi funding');
    assert(fee>0n&&fee<=700n);
    assert.equal(staged.result.Ok.Frozen.txid,frozen.txid);
    assert.deepEqual(queued.result,{Ok:{Queued:{txid:frozen.txid}}});
    assert.deepEqual(queued.frozen_funding,frozen);
    assert.equal(queued.pending_funds,1);
    if(leg===p.leg) {
     assert.deepEqual(frozen,s.frozen_funding);
     assert.deepEqual(staged.funding_input_locators,s.funding_input_locators);
     for(const view of [...p.ordinary_prepared_history.map(row=>row.view),...p.phases.flatMap(row=>[row.before,row.active,row.final])]) {
      assert.deepEqual(view.funding_input_locators,s.funding_input_locators);
     }
    }
    multiFunding++;
   }
  }
  for(const row of unknownsUnderReview) {
   const tx=parse(row.raw_hex,1);
   assert.equal(row.txid,sha(sha(tx.base)).reverse().toString('hex'));
   assert.equal(verifySignatures(tx,multi?row.prevouts:s.frozen_funding.prevouts,'unknown input spend'),multi?1000n:16000n);
   assert(![s.frozen_funding.txid,...all.map(candidate=>candidate.txid)].includes(row.txid));
   unknowns++;
  }
  const [missing,race,confirmed,first,split]=p.unknown_input_checks;
  assert.equal(p.unknown_input_checks.length,multi?5:3);
  assert.deepEqual(missing,{mode:'missing_spender',error:'State',broadcast_calls:0});
  assert.deepEqual(race,{mode:'unknown_after_utxo',error:'Backend',broadcast_calls:0});
  assert.equal(confirmed.mode,'unknown_confirmed');
  assert.equal(confirmed.status,'local_policy_rejected');
  assert.equal(confirmed.broadcast_calls,0);
  confirmPosition(confirmed.position,unknown);
  if(multi) {
   const refusal={status:'local_policy_rejected',broadcast_calls:0};
   assert.deepEqual(first,{mode:'unknown_first',txids:[unknownsUnderReview[0].txid],...refusal});
   assert.equal(split.mode,'unknown_split');
   assert.deepEqual(new Set(split.txids),new Set(unknownsUnderReview.map(row=>row.txid)));
   assert.equal(split.status,refusal.status);
   assert.equal(split.broadcast_calls,0);
  }
  inputChecks+=p.unknown_input_checks.length;rejections+=p.unknown_input_checks.length;
 } else if(p.ordinary_unknown_inputs) {
  const multi=p.multi_input_funding===true, unknownTransactions=multi?p.unknown_input_transactions:[p.unknown_input_transaction];
  if(multi) {
   assert.equal(unknownTransactions.length,2);assert.equal(new Set(unknownTransactions.map(u=>u.txid)).size,2);
   assert.deepEqual(unknownTransactions.map(u=>u.prevouts),s.frozen_funding.prevouts.map(p=>[p]));
   assert.deepEqual(p.unknown_input_transaction,unknownTransactions.at(-1));
   assert.deepEqual(Object.keys(p.native_multi_preparation),p.leg==='first'?['first']:['first','second']);
   for(const [leg,prepared] of Object.entries(p.native_multi_preparation)) {
    const {staged,queued,locators}=prepared,frozen=staged.frozen_funding;
    assert.equal(staged.signer_calls,2);assert.equal(staged.pending_funds,0);assert.equal(staged.funding_released,false);
    assert.deepEqual(locators.map(l=>l.root_height),[1,2]);assert.equal(frozen.prevouts.length,2);
    assert.deepEqual(locators.map(l=>l.outpoint),frozen.prevouts.map(p=>`${p.txid}:${p.vout}`));
    if(p.ancestor_input_funding) {
     ancestorSignatures+=verifyAncestorPreparation(prepared,terms[leg],terms.secret_hash,terms.context).ancestor_signatures;
     assert.deepEqual(prepared.input_rejections.map(r=>r.mode),['root','block','height','transaction','output','missing_step','ownership']);
     for(const r of prepared.input_rejections) {
      assert(r.result.result.Err);assert.equal(r.result.signer_calls,0);assert.equal(r.result.revision,r.result.before_revision);
      assert.equal(r.result.frozen_funding,null);assert.equal(r.result.funding_input_locators,null);assert.equal(r.result.pending_funds,0);
      assert.deepEqual(r.inputs_unspent,[true,true]);assert.notDeepEqual([r.locators,r.public_keys],[locators,prepared.ancestry.inputs.map(i=>i.public_key)]);ancestorRejections++;
     }
     const changes=[
      q=>q.locators[1].root_txid='00'.repeat(32),q=>q.locators[1].steps[1].height--,
      q=>q.locators[1].steps[1].block_hash='00'.repeat(32),q=>q.locators[1].steps[1].txid='00'.repeat(32),
      q=>q.locators[1].steps[1].next_output_vout=1,q=>q.locators[1].steps.pop(),
      q=>q.ancestry.inputs[1].public_key=q.ancestry.inputs[0].public_key,
      q=>q.ancestry.inputs[1].opposite_root_block=q.ancestry.inputs[1].root_block,
      q=>q.ancestry.inputs[1].ancestor_blocks.reverse(),q=>q.ancestry.intended.headers.pop(),
      q=>q.ancestry.opposite.tip.blocks=1,q=>q.staged.frozen_funding.prevouts[1].amount_sat='1',
      q=>q.staged.funding_input_locators.inputs[1].steps.pop(),
      q=>q.staged.frozen_funding.prevouts[1].script_pubkey=q.staged.frozen_funding.prevouts[0].script_pubkey,
     ];
     for(const change of changes){const q=structuredClone(prepared);change(q);assert.throws(()=>verifyAncestorPreparation(q,terms[leg],terms.secret_hash,terms.context));ancestorMutations++;}
    }
    else assert(locators.every(l=>l.root_txid===l.outpoint.split(':')[0]&&l.root_vout===0&&l.intended_root_block!==l.opposite_root_block));
    const tx=parse(frozen.raw_hex,2),fee=verifySignatures(tx,frozen.prevouts,'native multi funding');
    assert(fee>0n&&fee<=700n);assert.equal(Buffer.from(sha(sha(tx.base))).reverse().toString('hex'),frozen.txid);
    assert.equal(staged.result.Ok.Frozen.txid,frozen.txid);
    assert.deepEqual(queued.result,{Ok:{Queued:{txid:frozen.txid}}});assert.deepEqual(queued.frozen_funding,frozen);assert.equal(queued.pending_funds,1);
    if(leg===p.leg)assert.deepEqual(frozen,s.frozen_funding);multiFunding++;
   }
  }
  for(const u of unknownTransactions) {
   const tx=parse(u.raw_hex,1);assert.equal(Buffer.from(sha(sha(tx.base))).reverse().toString('hex'),u.txid);
   assert.equal(verifySignatures(tx,multi?u.prevouts:s.frozen_funding.prevouts,'unknown input spend'),1000n);unknowns++;
   assert(![s.frozen_funding.txid,...all.map(c=>c.txid)].includes(u.txid));
  }
  assert.deepEqual(p.unknown_input_checks.map(c=>c.mode),['unknown_mempool',...(multi?['unknown_first','unknown_split']:[]),'missing_spender','unknown_confirmed','unknown_after_utxo','positive_unspent']);
  for(const c of p.unknown_input_checks) {
   const error=['missing_spender','unknown_confirmed'].includes(c.mode),positive=c.mode==='positive_unspent';
   assert.deepEqual(c.result,{status:positive?'broadcast_accepted':error?'backend_error':'local_policy_rejected',broadcast_calls:positive?1:0});
   assert.deepEqual(c.legacy_result,{status:positive?'cancel_in_mempool':c.result.status,broadcast_calls:0});
   assert.equal(c.legacy_admission_calls,0);assert.equal(c.pool_contains_latest,positive);
   assert.equal(c.pre_pool_contains_unknown,['unknown_mempool','unknown_split','missing_spender','unknown_confirmed'].includes(c.mode));
   assert.equal(c.pool_contains_unknown,['unknown_mempool','unknown_split','missing_spender','unknown_after_utxo'].includes(c.mode));
   for(const f of immutable)assert.deepEqual(c.view[f],s[f]);
   assert.equal(c.view.recovery_only,false);assert.deepEqual(c.view.pending_action_ids,[cancelActions.at(-1)]);
   assert.deepEqual(c.view.recovery_authorizations,p.phases[0].active.recovery_authorizations);
   if(error)assert.equal(c.view.watch_reorg_pending[p.leg],true);
   if(c.mode==='missing_spender')assert.equal(c.hidden_spender,true);
   if(c.mode==='unknown_after_utxo')assert.equal(c.injected_after_utxo,true);
   if(c.mode==='unknown_confirmed')assert.equal(c.unknown_confirmed,true);
   if(['unknown_mempool','unknown_first','unknown_split','missing_spender','unknown_confirmed'].includes(c.mode))assert.equal(c.admission_calls,0);
   if(multi) {
    const first=unknownTransactions[0].txid,last=unknownTransactions[1].txid;
    const indices=c.mode==='unknown_first'?[0]:c.mode==='unknown_split'?[0,1]:['unknown_mempool','missing_spender','unknown_confirmed'].includes(c.mode)?[1]:[];
    assert.equal(c.input_status.length,2);
    for(const [i,row] of c.input_status.entries()) {
     assert.equal(row.outpoint,`${s.frozen_funding.prevouts[i].txid}:${s.frozen_funding.prevouts[i].vout}`);
     assert.equal(row.chain_unspent,!(c.mode==='unknown_confirmed'&&i===1));assert.equal(row.mempool_unspent,!indices.includes(i));
     assert.equal(row.spender,indices.includes(i)&&c.mode!=='unknown_confirmed'?unknownTransactions[i].txid:null);
    }
    const pool=c.mode==='unknown_first'?[first]:c.mode==='unknown_split'?[first,last]:['unknown_mempool','missing_spender','unknown_after_utxo'].includes(c.mode)?[last]:[];
    assert.deepEqual(c.pool_spenders,pool.sort());
    if(['unknown_mempool','missing_spender','unknown_after_utxo','positive_unspent'].includes(c.mode)) {
     for(const prev of s.frozen_funding.prevouts)assert(c.queried_spender_inputs.includes(`${prev.txid}:${prev.vout}`));
    }
    if(c.mode==='unknown_after_utxo')assert.equal(c.admission_calls,1);
   }
   inputChecks++;if(!positive)rejections+=2;
  }
  assert.equal(p.phases[1].before.watch_reorg_pending[p.leg],true);
 }
 for(const r of p.phases) {
  assert.equal(r.before.recovery_only,true);assert.deepEqual(r.before.pending_action_ids,[]);
  for(const field of immutable)for(const view of [r.before,r.active,r.final])assert.deepEqual(view[field],s[field]);
  assert.deepEqual(r.refusals.map(x=>x.mode),['deny','wrong_key','approval_tip','approval_writer']);
  for(const negative of r.refusals) {
   assert.equal(negative.result.exit_code,negative.mode==='deny'?0:1);assert.equal(negative.view.recovery_only,true);assert.deepEqual(negative.view.pending_action_ids,[]);
   assert.deepEqual(negative.view.recovery_authorizations,r.before.recovery_authorizations);assert.deepEqual(negative.view.refund_attempts,r.before.refund_attempts);
   for(const field of immutable)assert.deepEqual(negative.view[field],s[field]);rejections++;
  }
  const a=r.approved.result.record;assert.equal(r.approved.exit_code,0);assert.equal(r.approved.result.status,'authorized');approval(a,terms,p.role);keys+=3;
  const changed=structuredClone(a);changed.body.chains[0].mempool_sequence='999999';assert.throws(()=>approval(changed,terms,p.role));mutations++;
  const swapped=structuredClone(a);swapped.key_proof.first_signature=swapped.key_proof.second_signature;assert.throws(()=>approval(swapped,terms,p.role));mutations++;
  const transactions=a.body.chains.flatMap(c=>c.transactions),own=a.body.chains[p.leg==='first'?0:1];
  const refund=r.phase==='late_refund'?r.before.emergency_refunds[0]:null;
  const candidates=[{id:fundingId,record:s.frozen_funding,type:'BROADCAST_FUNDING'},...all.map(c=>({id:`cancel:${c.txid}`,record:c,type:'BROADCAST_CANCEL'}))];
  if(refund)candidates.push({id:`refund:${refund.txid}`,record:refund,type:'BROADCAST_REFUND'});
  assert.deepEqual(transactions.map(c=>c.action_id).sort(),candidates.map(c=>c.id).sort());
  for(const c of candidates){const row=transactions.find(v=>v.action_id===c.id);assert.equal(row.txid,c.record.txid);assert.equal(row.candidate_digest,digest('Purity/LocalRecoveryCandidate/v1',{type:c.type,txid:c.record.txid,raw_hex:c.record.raw_hex}));}
  assert.equal(transactions.find(c=>c.action_id===fundingId).status.state,r.phase.startsWith('late_')?'confirmed':'not_found');
  assert.deepEqual([...r.active.pending_action_ids].sort(),[cancelActions.at(-1),...candidates.filter(c=>c.type==='BROADCAST_REFUND').map(c=>c.id)].sort());
  for(const superseded of cancelActions.slice(0,-1))assert(!r.active.pending_action_ids.includes(superseded));
  assert(!r.active.pending_action_ids.includes(fundingId));assert.equal(r.active.recovery_only,false);assert.equal(r.final.recovery_only,false);
  assert.equal(r.active.restored_revision,r.before.restored_revision);assert.equal(r.final.restored_revision,r.before.restored_revision);
  assert.deepEqual(r.active.recovery_authorizations,[...(r.before.recovery_authorizations??[]),a]);
  for(const leg of ['first','second'])if(r.before.watch_reorg_pending?.[leg])assert.equal(r.active.watch_reorg_pending[leg],true);
  const expected={unbroadcast:'broadcast_accepted',mempool:'cancel_in_mempool',confirmed:'cancel_confirmed',confirmed_reimport:'cancel_confirmed',late_funding:'original_confirmed_needs_refund',late_refund:'original_confirmed_needs_refund'}[r.phase];
  assert.deepEqual(r.ordinary_dispatch,{status:expected,broadcast_calls:r.phase==='unbroadcast'?1:0});
  if(r.phase==='confirmed'||r.phase==='confirmed_reimport') {
   assert.match(r.final.funding_cancel_confirmed_blocks[latest.txid],/^[0-9a-f]{64}$/);
   if(electrum)assert.equal(r.final.funding_cancel_confirmed_blocks[latest.txid],p.positions.cancel.block_hash);
  }
  if(r.phase.startsWith('late_')){assert.equal(r.final.funding_cancel_original_confirmed.original_txid,s.frozen_funding.txid);assert.equal(r.final.watch_reorg_pending[p.leg],true);
   if(electrum)assert.equal(r.final.funding_cancel_original_confirmed.block_hash,p.positions.funding.block_hash);
  }
  if(refund){verifyRefund(refund,terms[p.leg],terms.secret_hash);refunds++;
   assert.throws(()=>verifyRefund(refund,{...terms[p.leg],amount:(BigInt(terms[p.leg].amount)+1n).toString()},terms.secret_hash),/BIP143 refund signature/);amounts++;
   const projection={agreement_id:refund.body.agreement_id,leg:p.leg,outpoint:refund.body.outpoint,txid:refund.txid,raw_hex:refund.raw_hex,fee_sat:refund.body.fee_sat,previous_txid:null};
   assert.deepEqual(r.active.refund_attempts,[projection]);assert.deepEqual(r.final.refund_attempts,[projection]);assert.deepEqual(r.final.emergency_refunds,[refund]);
   assert.equal(r.refund_dispatch.status,'broadcast_accepted');assert.equal(r.refund_dispatch.broadcast_calls,1);assert.match(r.final.refund_confirmed_blocks[refund.txid],/^[0-9a-f]{64}$/);
   if(electrum){confirmPosition(p.positions.refund,refund);assert.equal(r.final.refund_confirmed_blocks[refund.txid],p.positions.refund.block_hash);}
   assert.equal(own.refund_mature,true);
  }
 }
 reports.push({path,leg:p.leg,reverse:p.reverse,phases:p.phases.length,assertions:'passed'});
}
console.log(JSON.stringify({reports,event_signatures:events,cancellation_transactions:cancels,child_signatures:children,refund_transactions:refunds,key_signature_checks:keys,explicit_rejections:rejections,tampered_record_rejections:mutations,tampered_amount_rejections:amounts,unknown_input_transactions:unknowns,input_gate_checks:inputChecks,native_multi_funding_transactions:multiFunding,history_downgrade_rejections:historyDowngrades,older_candidate_dispatches:historyDispatches,ancestor_transaction_signatures:ancestorSignatures,ancestor_proof_tamper_rejections:ancestorMutations,native_ancestor_input_rejections:ancestorRejections}));

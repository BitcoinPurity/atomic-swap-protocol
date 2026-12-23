import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {reset,open,counts,reseal} from './verify_mixed_refund_history.mjs';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {verifyRedeem} from './verify_emergency_first_redeem.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';
import {validateFundingFenceEdge,validateFundingObservations} from './verify_funding_writer_race.mjs';
const sha=v=>createHash('sha256').update(v).digest(),hash=v=>sha(v).toString('hex');
const digest=(tag,v)=>{const t=sha(Buffer.from(tag));return hash(Buffer.concat([t,t,Buffer.from(canonicalize(v))]));};
const hex=a=>{assert.equal(a.length,32);assert(a.every(v=>Number.isInteger(v)&&v>=0&&v<=255));return Buffer.from(a).toString('hex');};
const n=v=>{if(typeof v==='number')assert(Number.isSafeInteger(v));return BigInt(v);};

export function validateRevealFenceState(view,held,p,agreement,terms,stage,paths) {
 const s=view.state;assert.equal(s.secret_exposure_possible,true);assert.notEqual(s.recovery_only,true);
 assert.equal(s.secret_hex,held.state.secret_hex);assert.deepEqual(s.exposure_record,held.state.exposure_record);
 assert.equal(s.exposure_record.agreement_id,agreement);assert.equal(s.exposure_record.redeem_txid,p.redeem_txid);assert.equal(s.exposure_record.secret_hash,terms.secret_hash);
 assert.deepEqual(s.queued_second_redeem,held.state.queued_second_redeem);
 assert.deepEqual(s.queued_second_redeem,{agreement_id:agreement,second_outpoint:p.funding_txids.second+':0',txid:p.redeem_txid,raw_hex:p.confirmed_transaction.hex});
 assert.deepEqual(view.actions,held.actions);const action=view.actions.find(a=>a.id==='second-redeem:'+p.redeem_txid);assert(action);assert.equal(action.sent,0);
 assert.deepEqual(action.payload,{type:'BROADCAST_SECOND_REDEEM',txid:p.redeem_txid,raw_hex:p.confirmed_transaction.hex});
 const reviews=s.reveal_dispatch_reviews??[],old=held.state.reveal_dispatch_reviews;
 assert(Array.isArray(old)&&old.length===1);assert.deepEqual(reviews.slice(0,Math.min(reviews.length,old.length)),old.slice(0,reviews.length));
 if(stage==='before')assert.equal(reviews.length,0);else assert(reviews.length>=1&&reviews.length<=2);
 const publication=s.second_redeem_publication;
 if(['recovered','confirmed'].includes(stage)) {
  assert(publication);const h=Number(publication.tip_height),tip=p.chains[p.second_chain].tip;
  assert(Number.isSafeInteger(h)&&h>=102&&h<tip.blocks);
  assert.deepEqual(publication,{version:'1',source:'mempool',agreement_id:agreement,txid:p.redeem_txid,
   second_outpoint:p.funding_txids.second+':0',chain_profile:terms.second.chain_profile,
   tip_hash:paths[p.second_chain][h],tip_height:String(h),tip_mtp:publication.tip_mtp,
   tip_chainwork:(BigInt(h+1)*2n).toString(16).padStart(publication.tip_chainwork.length,'0'),observed_at_utc:publication.observed_at_utc});
  assert(n(publication.observed_at_utc)>=n(p.observed_start_utc)&&n(publication.observed_at_utc)<=n(p.observed_end_utc));
 } else assert.equal(publication,undefined);
 const confirmed=stage==='confirmed',tip=p.chains[p.second_chain].tip,tx=p.confirmed_transaction;
 assert.deepEqual(s.second_redeem_confirmation,confirmed?{agreement_id:agreement,txid:p.redeem_txid,
  block_hash:tx.blockhash,tip_hash:tip.bestblockhash,tip_height:String(tip.blocks),confirmations:String(tx.confirmations)}:undefined);
 const spend={outpoint:p.funding_txids.second+':0',txid:p.redeem_txid,block_hash:tx.blockhash,refund:false};
 assert.deepEqual(s.htlc_spend_history??{},confirmed?{second:[spend]}:{});
 assert.deepEqual(s.settlement_spend_tip_anchor??{},confirmed?{second:{...Object.fromEntries(Object.entries(spend).filter(([k])=>k!=='refund')),
  tip_hash:tip.bestblockhash,tip_height:String(tip.blocks),spend_height:String(tip.blocks-tx.confirmations+1)}}:{});
 const omit=v=>Object.fromEntries(Object.entries(v).filter(([k])=>!['watch_cursors','watch_hits','funding_confirmation','htlc_funding_history','reveal_dispatch_reviews','second_redeem_publication','second_redeem_confirmation','htlc_spend_history','settlement_spend_tip_anchor'].includes(k)));
 assert.deepEqual(omit(s),omit(held.state));
}

export function validateRevealReviews(p,terms,agreement) {
 const policy=p.dispatch_policy.reveal;assert.equal(policy.latest_reveal,Number(terms.deadlines.latest_reveal_utc));
 assert.equal(policy.max_clock_uncertainty,Number(terms.risk.clock_uncertainty_seconds));
 assert(p.reveal_dispatch_reviews.length>=1&&p.reveal_dispatch_reviews.length<=2);
 for(const review of p.reveal_dispatch_reviews) {
  assert.equal(review.version,'1');assert.equal(review.agreement_id,agreement);assert.equal(review.action_id,`second-redeem:${p.redeem_txid}`);
  const e=review.risk_evidence;assert.deepEqual(e.policy,policy);const width=n(e.utc_upper)-n(e.utc_lower);
  assert(width>=0n&&width<=n(policy.max_clock_uncertainty));assert(n(e.utc_upper)<n(policy.latest_reveal));
  assert(n(review.evaluated_at_utc)>=n(e.utc_lower)&&n(review.evaluated_at_utc)<=n(e.utc_upper));
  assert(n(review.evaluated_at_utc)>=n(p.observed_start_utc)&&n(review.evaluated_at_utc)<=n(p.observed_end_utc));
  for(const leg of ['first','second']) {
   const v=e[leg],r=policy[leg],snapshot=p.chain_snapshots[leg],signed=terms.risk.chains.find(c=>c.chain_profile===terms[leg].chain_profile);assert(signed);
   assert.equal(hex(v.profile),terms[leg].chain_profile);assert.equal(hex(v.tip),snapshot.tip.bestblockhash);assert.equal(hex(e[`${leg}_tip`]),hex(v.tip));
   assert.equal(Buffer.from(v.funding_txid).reverse().toString('hex'),p.funding_txids[leg]);assert.equal(v.funding_vout,0);
   assert.equal(v.mtp,snapshot.tip.mediantime);assert.equal(v.confirmations,snapshot.funding.confirmations);assert.equal(v.refund_locktime,Number(terms[leg].refund_locktime));
   assert.equal(n(v.chainwork_delta),n(v.confirmations)*2n);
   for(const field of ['min_confirmations','min_chainwork_delta','mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin'])
    assert.equal(r[field],Number(signed[field+(['min_confirmations','min_chainwork_delta'].includes(field)?'':'_seconds')]));
   for(const field of ['unspent','mempool','replacement_reliable','fee_reserve_sufficient'])assert.equal(v[field],true);assert(n(v.confirmations)>=n(r.min_confirmations));assert(n(v.chainwork_delta)>=n(r.min_chainwork_delta));
   assert(n(v.observed_utc)<=n(e.utc_upper)&&n(e.utc_upper)-n(v.observed_utc)<=n(r.max_age));
   const budget=n(r.confirmation_budget)+n(r.reorg_margin)+n(r.fee_bump_margin)+(leg==='first'?n(policy.second.observation_budget):0n);
   assert(n(policy.latest_reveal)+budget<n(v.refund_locktime)-n(r.mtp_advance)-width);assert(n(v.mtp)+budget<n(v.refund_locktime));
  }
  const gap=n(policy.second.mtp_lag)+n(policy.first.mtp_advance)+n(policy.second.observation_budget)+n(policy.first.confirmation_budget)+n(policy.first.reorg_margin)+n(policy.first.fee_bump_margin)+width;
  assert(n(terms.first.refund_locktime)-n(terms.second.refund_locktime)>gap);
 }
}

function verify(p,privateMode) {
 assert.equal(p.status,'passed');assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['bitcoin','purity'].includes(p.second_chain));assert.equal(p.first_chain,p.second_chain==='bitcoin'?'purity':'bitcoin');
 const g=p.writer_race;assert.equal(g.scope,g.takeover_path==='release'?'reveal-live-writer-fence-v1':'reveal-writer-fence-v1');
 assert.equal(g.dispatch_field,'second_redeem_dispatches');assert.equal(g.mempool_parent,null);assert.equal(g.replaced_mempool_txid,null);
 validateFundingFenceEdge(g,p.trade_id,p.redeem_txid);
 assert.equal(g.held_disk.writer_epoch,g.before_disk.writer_epoch+1);assert.equal(g.recovered_disk.writer_epoch,g.observer_disk.writer_epoch+1);assert.equal(g.confirmed_disk.writer_epoch,g.recovered_disk.writer_epoch);
 for(const disk of [g.before_disk,g.recovered_disk,g.confirmed_disk]){assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);assert.equal(disk.trades.length,1);assert.equal(disk.trades[0].id,p.trade_id);}
 assert.deepEqual(g.events,g.records.filter(r=>Object.hasOwn(r,'event')));assert.deepEqual(g.events.map(e=>e.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 assert.equal(g.events[0].pid,g.first_pid);assert.equal(g.events[1].pid,g.first_pid);assert.equal(g.events[1].exit_code,g.first_exit_code);assert.equal(g.events[2].restarts,1);assert.equal(g.events[3].restarts,1);assert.notEqual(g.events[3].pid,g.first_pid);assert.equal(g.events.at(-1).pid,g.events[3].pid);assert.equal(g.all_children_reaped,true);
 assert.equal(g.observer.exit_code,0);assert.equal(g.observer.stderr,'');assert.equal(g.observer.children_reaped,true);assert.equal(g.observer.records.length,2);assert.deepEqual(g.observer.records[0],{fixture_writer_open_ready:g.probe});
 const summary=g.observer.records[1];assert.equal(summary.status,'inspected');assert.equal(summary.trade_id,p.trade_id);assert.equal(summary.recovery_only,false);assert.equal(summary.revision,g.held_disk.trades[0].revision);
 const expected=status=>[{trade_id:p.trade_id,status}];assert.deepEqual(p.disabled_cycle.second_redeem_dispatches,expected('no_local_policy'));
 for(const name of ['capped_cycle','insufficient_depth_cycle'])assert.deepEqual(p[name].second_redeem_dispatches,expected('local_policy_rejected'));
 for(const [cycle,status] of [[g.mempool_cycle,'in_mempool'],[g.confirmed_cycle,'confirmed']]){assert.deepEqual(cycle.second_redeem_dispatches,expected(status));assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);assert.deepEqual(cycle.second_redeem_preparations,[]);}
 const resumed=g.records.findIndex(r=>r.event==='agent_started'&&r.pid===g.events[3].pid),mem=g.records.findIndex(r=>canonicalize(r)===canonicalize(g.mempool_cycle)),final=g.records.findIndex(r=>canonicalize(r)===canonicalize(g.confirmed_cycle));assert(resumed<mem&&mem<final);
 assert.equal(g.methods.filter(m=>m==='sendrawtransaction').length,g.received_after_recovery);assert(!g.methods.some(m=>['estimatesmartfee','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
 const signed=p.signed_events.map(e=>e.event),accept=signed.find(e=>e.message_type==='ACCEPT'),terms=accept.payload.settlement,agreement=accept.payload.agreement_id;
 assert.equal(terms.trade_id,p.trade_id);assert.equal(digest('Purity/Settlement/v1',terms),agreement);
 for(const event of signed){const {event_id,signature,...body}=event;assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));}
 const paths=Object.fromEntries(Object.entries(p.chains).map(([name,c])=>[name,headers(c)])),fundings={};
 for(const leg of ['first','second']){
  const name=p[leg+'_chain'];
  const c=p.chains[name];assert.equal(c.profile.chain,name);assert.equal(c.profile.network,'regtest');assert.equal(digest('Purity/ChainProfile/v1',c.profile),terms[leg].chain_profile);assert.equal(c.profile.identity.genesis_hash,paths[name][0]);assert.equal(c.profile.identity.anchor_height,'101');assert.equal(c.profile.identity.anchor_hash,paths[name][101]);
  const f=p.chain_snapshots[leg].funding,tip=p.chain_snapshots[leg].tip,height=paths[name].indexOf(f.blockhash);assert(height>=102);assert.equal(f.txid,p.funding_txids[leg]);assert.equal(f.hex,p.funding_raw[leg]);assert.equal(tip.bestblockhash,paths[name][tip.blocks]);assert.equal(f.confirmations,tip.blocks-height+1);assert.equal(n('0x'+tip.chainwork),BigInt(tip.blocks+1)*2n);
  const mtp=p.chains[name].headers.slice(tip.blocks-10,tip.blocks+1).map(v=>Buffer.from(v,'hex').readUInt32LE(68)).sort((a,b)=>a-b)[5];assert.equal(tip.mediantime,mtp);
  assert(block(p.funding_blocks[leg],f.blockhash).some(t=>t.txid===f.txid&&t.raw.toString('hex')===f.hex));
  fundings[leg]={txid:f.txid,block_hash:f.blockhash,height};
  const input=p.input_transactions[leg],inputTx=block(p.input_blocks[leg],input.blockhash).find(t=>t.txid===input.txid);assert(inputTx);assert.equal(paths[name].indexOf(input.blockhash),1);
  const opposite=name==='bitcoin'?'purity':'bitcoin';assert(p.chains[opposite].tip.blocks>=101);assert.notEqual(block(p.opposite_root_blocks[leg],paths[opposite][1])[0].txid,input.txid);
  const vout=f.vin[0].vout,o=inputTx.outputs[vout],prev={txid:input.txid,vout:String(vout),amount_sat:o.value.readBigUInt64LE().toString(),script_pubkey:o.script.toString('hex')};
  verifyFunding({frozen_funding:{raw_hex:f.hex,txid:f.txid,prevouts:[prev]},funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:f.txid}},n(terms[leg].amount),htlcScript(terms[leg],terms.secret_hash),{feeCap:n(terms[leg].fee_cap),fixedFee:1000n});
 }
 const tx=p.confirmed_transaction,height=paths[p.second_chain].indexOf(tx.blockhash);assert(height>fundings.second.height);assert.equal(tx.txid,p.redeem_txid);assert.equal(tx.confirmations,p.chains[p.second_chain].tip.blocks-height+1);assert(block(p.redeem_block,tx.blockhash).some(t=>t.txid===tx.txid&&t.raw.toString('hex')===tx.hex));
 const redeem=verifyRedeem(tx.hex,terms.second,terms.secret_hash,p.funding_txids.second+':0');assert.equal(redeem.txid,p.redeem_txid);assert.equal(redeem.fee,'500');
 validateRevealReviews(p,terms,agreement);assert.equal(p.reveal_dispatch_reviews.length,g.boundary==='before_request'?2:1);
 if(privateMode){
  const states=Object.fromEntries(['before_disk','held_disk','waiting_disk','observer_disk','recovered_disk','confirmed_disk'].map(k=>[k,open(g[k],{accept})]));
  const held=states.held_disk;assert.deepEqual(states.waiting_disk,held);assert.deepEqual(states.observer_disk,held);
  const [epoch,rows,actions]=g.held_disk.sealed_rows;assert.deepEqual(g.observer_disk.sealed_rows,[epoch+1,rows,actions]);
  let prior=states.before_disk.state;
  for(const [name,s] of Object.entries(states)){
   validateFundingObservations(s.state,prior,{...p,funding_leg:'first',agreement_id:agreement},paths,fundings,terms);prior=s.state;
   const stage=name==='before_disk'?'before':name==='recovered_disk'?'recovered':name==='confirmed_disk'?'confirmed':'held';
   validateRevealFenceState(s,held,p,agreement,terms,stage,paths);
   assert.equal(hash(Buffer.from(s.state.secret_hex,'hex')),terms.secret_hash);
   if(['recovered','confirmed'].includes(stage))assert.deepEqual(s.state.reveal_dispatch_reviews,p.reveal_dispatch_reviews);
   if(s.state.second_redeem_publication){const pub=s.state.second_redeem_publication,h=Number(pub.tip_height),times=p.chains[p.second_chain].headers.slice(h-10,h+1).map(v=>Buffer.from(v,'hex').readUInt32LE(68)).sort((a,b)=>a-b);assert.equal(pub.tip_mtp,String(times[5]));}
  }
  assert.deepEqual(states.recovered_disk.state.second_redeem_publication,states.confirmed_disk.state.second_redeem_publication);
 }
 return {snapshot_decrypts:counts.snapshot_decrypts,event_signature_checks:signed.length,funding_signature_checks:2,redeem_signature_checks:1,header_checks:Object.values(paths).reduce((n,p)=>n+p.length,0)};
}
function project(v){if(Array.isArray(v))return v.map(project);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>!['sealed_rows','private_package','secret','secret_hex'].includes(k)).map(([k,x])=>[k,project(x)]));return v;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{
 const privateMode=process.argv[2]==='--local-input';assert(privateMode||process.argv[2]==='--public-report');const p=JSON.parse(readFileSync(privateMode?0:process.argv[3],'utf8'));reset();const result=verify(p,privateMode);
 const mutations=[v=>v.writer_race.waiting_disk.writer_epoch++,v=>v.writer_race.observer_disk.outbox[0].sent=1,v=>v.writer_race.received_after_recovery++,v=>v.writer_race.first_exit_code=0,v=>v.writer_race.all_children_reaped=false,v=>v.writer_race.methods.push('estimatesmartfee'),v=>v.writer_race.mempool_while_held=['00'.repeat(32)],v=>v.confirmed_transaction.hex=v.confirmed_transaction.hex.slice(0,-2)+'ff',v=>v.reveal_dispatch_reviews[0].risk_evidence.second.funding_vout=1,v=>v.reveal_dispatch_reviews[0].risk_evidence.utc_upper=p.dispatch_policy.reveal.latest_reveal];
 if(p.writer_race.takeover_path==='release')mutations.push(v=>v.writer_race.test_killed_old_agent=true,v=>v.writer_race.released_while_old_agent_alive=false,v=>v.writer_race.old_failure_line='unrelated error');
 const publicCount=mutations.length;
 if(privateMode){for(const change of [s=>s.secret_exposure_possible=false,s=>s.secret_hex='00'.repeat(32),s=>s.recovery_only=true,s=>s.exposure_record.redeem_txid='00'.repeat(32),s=>s.queued_second_redeem.raw_hex='00',s=>s.reveal_dispatch_reviews=[],s=>s.second_redeem_publication.source='confirmed',s=>s.second_redeem_publication.tip_mtp='1',s=>s.second_redeem_confirmation.block_hash='00'.repeat(32),s=>s.watch_cursors.second.tip_hash='00'.repeat(32)])mutations.push(v=>reseal(v.writer_race.confirmed_disk,change));mutations.push(v=>reseal(v.writer_race.confirmed_disk,a=>a.raw_hex='00','second-redeem:'+p.redeem_txid));}
 for(const mutate of mutations){const bad=structuredClone(p);mutate(bad);assert.throws(()=>verify(bad,privateMode));}
 const verification={...result,mode:privateMode?'local-private':'public-projection',tamper_rejections:mutations.length,valid_aead_semantic_rejections:mutations.length-publicCount};
 if(privateMode)process.stdout.write(JSON.stringify({...project(p),verification}));else console.log(JSON.stringify({status:'passed',...verification}));
}catch(e){process.stderr.write('reveal writer verification rejected '+String(e.stack).split('\n').filter(l=>/^\s+at /.test(l)).join('\n')+'\n');process.exitCode=1;}

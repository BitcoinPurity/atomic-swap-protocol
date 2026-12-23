import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {reset,open,counts,reseal} from './verify_mixed_refund_history.mjs';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {parse,verifySignatures} from './verify_emergency_funding_cancel.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';
import {validateFundingFenceEdge,validateFundingObservations} from './verify_funding_writer_race.mjs';
const sha=v=>createHash('sha256').update(v).digest(),hash=v=>sha(v).toString('hex');
const digest=(tag,value)=>{const t=sha(Buffer.from(tag));return hash(Buffer.concat([t,t,Buffer.from(canonicalize(value))]));};

export function validateCancelFenceState(view,held,p,agreement,cutoff,confirmed) {
 const s=view.state;
 assert.deepEqual(s.frozen_funding,held.state.frozen_funding);assert.equal(s.frozen_funding.txid,p.funding_txid);assert.equal(s.frozen_funding.raw_hex,p.funding_raw);
 assert.equal(s.funding_released,true);assert.equal(s.funding_cancel_requested,true);assert.notEqual(s.recovery_only,true);assert.notEqual(s.secret_exposure_possible,true);assert.equal(s.observed_secret,undefined);
 assert.deepEqual(s.local_abort_event,p.abort);assert.equal(s.local_abort_event_id,p.abort.event_id);
 const record=s.funding_cancel_record;assert.deepEqual(record,held.state.funding_cancel_record);
 assert.deepEqual(record,{agreement_id:agreement,funding_txid:p.funding_txid,requested_at_utc:record.requested_at_utc,cutoff_utc:cutoff,abort_event_id:p.abort.event_id});
 assert.match(record.requested_at_utc,/^[1-9][0-9]*$/);assert(BigInt(record.requested_at_utc)>=BigInt(p.abort.created_at));
 assert.deepEqual(s.funding_cancel,held.state.funding_cancel);assert.deepEqual(s.funding_cancel,{
  agreement_id:agreement,original_txid:p.funding_txid,txid:p.cancel_txid,raw_hex:p.confirmed_transaction.hex,fee_sat:'2000',max_fee_sat:'10000',min_fee_increment_sat:'1000'});
 assert.deepEqual(view.actions,held.actions);const action=view.actions.find(a=>a.id==='cancel:'+p.cancel_txid);assert(action);assert.equal(action.sent,0);
 assert.deepEqual(action.payload,{type:'BROADCAST_CANCEL',txid:p.cancel_txid,raw_hex:p.confirmed_transaction.hex});
 assert.deepEqual(s.funding_cancel_confirmed_blocks??{},confirmed?{[p.cancel_txid]:p.confirmed_transaction.blockhash}:{});
 const omit=v=>Object.fromEntries(Object.entries(v).filter(([k])=>!['watch_cursors','watch_hits','funding_confirmation','htlc_funding_history','secret_scan_cursor','funding_cancel_confirmed_blocks'].includes(k)));
 assert.deepEqual(omit(s),omit(held.state));
}

function verify(p,privateMode) {
 assert.equal(p.status,'passed');assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['first','second'].includes(p.leg));assert(['bitcoin','purity'].includes(p.first_chain));
 assert.equal(p.chain,p.leg==='first'?p.first_chain:p.first_chain==='bitcoin'?'purity':'bitcoin');
 const g=p.writer_race;assert.equal(g.scope,g.takeover_path==='release'?'cancel-live-writer-fence-v1':'cancel-writer-fence-v1');
 assert.equal(g.dispatch_field,'cancel_dispatches');assert.equal(g.mempool_parent,null);assert.equal(g.replaced_mempool_txid,p.funding_txid);
 assert.equal(p.supervised,null);assert.equal(p.mode,'agent_normal');assert.equal(p.replacement_library,null);assert.equal(p.replacement_agent,null);assert.equal(p.crash_exit,null);
 assert.equal(p.preparation_revoked,true);assert.equal(p.wrong_signing_key_kept,true);
 assert(Number.isSafeInteger(p.quotes_before_race)&&p.quotes_before_race>0);
 assert.equal(p.quotes_after_race,p.quotes_before_race);assert.equal(p.quote_queries_after_queue,p.quotes_before_race);
 validateFundingFenceEdge(g,p.trade_id,p.cancel_txid,[],p.funding_txid);
 assert.equal(g.held_disk.writer_epoch,g.before_disk.writer_epoch+1);assert.equal(g.recovered_disk.writer_epoch,g.observer_disk.writer_epoch+1);
 assert.equal(g.confirmed_disk.writer_epoch,g.recovered_disk.writer_epoch);
 for(const disk of [g.before_disk,g.recovered_disk,g.confirmed_disk]) {
  assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);
  assert.equal(disk.trades.length,1);assert.equal(disk.trades[0].id,p.trade_id);
 }
 assert.deepEqual(g.events,g.records.filter(r=>Object.hasOwn(r,'event')));
 assert.deepEqual(g.events.map(e=>e.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 assert.equal(g.events[0].pid,g.first_pid);assert.equal(g.events[1].pid,g.first_pid);assert.equal(g.events[1].exit_code,g.first_exit_code);
 assert.equal(g.events[2].restarts,1);assert.equal(g.events[3].restarts,1);assert.notEqual(g.events[3].pid,g.first_pid);
 assert.equal(g.events.at(-1).pid,g.events[3].pid);assert.equal(g.all_children_reaped,true);
 assert.equal(g.observer.exit_code,0);assert.equal(g.observer.stderr,'');assert.equal(g.observer.children_reaped,true);
 assert.equal(g.observer.records.length,2);assert.deepEqual(g.observer.records[0],{fixture_writer_open_ready:g.probe});
 const summary=g.observer.records[1];assert.equal(summary.status,'inspected');assert.equal(summary.trade_id,p.trade_id);
 assert.equal(summary.recovery_only,false);assert.equal(summary.revision,g.held_disk.trades[0].revision);
 const expected=status=>[{trade_id:p.trade_id,status}];
 for(const name of ['disabled','unauthorized'])assert.deepEqual(p[name].cancel_preparations,[]);
 assert.deepEqual(p.automatic_request.cancel_preparations,expected('cancel_requested'));assert.deepEqual(p.automatic_request.cancel_requests_needing_resolution,[p.trade_id]);
 for(const name of ['missing_estimate','capped'])assert.deepEqual(p[name].cancel_preparations,expected('local_policy_rejected'));
 for(const name of ['wrong_key','wrong_input_count'])assert.deepEqual(p[name].cancel_preparations,expected('preparation_rejected'));
 assert.deepEqual(p.queued.cancel_preparations,expected({queued:p.cancel_txid}));assert.deepEqual(p.queued.cancel_requests_needing_resolution,[]);
 for(const [v,status] of [[g.mempool_cycle,'cancel_in_mempool'],[g.confirmed_cycle,'cancel_confirmed'],[p.sent,'cancel_in_mempool'],[p.in_mempool,'cancel_in_mempool'],[p.confirmed,'cancel_confirmed']]) {
  assert.deepEqual(v.cancel_dispatches,expected(status));assert.deepEqual(v.cancel_preparations,[]);assert.deepEqual(v.cancel_replacements,[]);
 }
 assert.deepEqual(p.sent,g.mempool_cycle);assert.deepEqual(p.in_mempool,g.mempool_cycle);
 const resumed=g.records.findIndex(r=>r.event==='agent_started'&&r.pid===g.events[3].pid);
 const pool=g.records.findIndex(r=>canonicalize(r)===canonicalize(g.mempool_cycle));
 const final=g.records.findIndex(r=>canonicalize(r)===canonicalize(g.confirmed_cycle));assert(resumed<pool&&pool<final);
 for(const v of [g.mempool_cycle,g.confirmed_cycle]){assert.equal(v.backend_errors,0);assert.equal(v.safety_paused_trades,0);assert.deepEqual(v.funding_preparations,[]);assert.deepEqual(v.cancel_preparations,[]);}
 assert.equal(g.methods.filter(m=>m==='sendrawtransaction').length,g.received_after_recovery);
 assert(!g.methods.some(m=>['estimatesmartfee','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
 const signed=[...p.signed_events.map(e=>e.event),p.abort],accept=signed.find(e=>e.message_type==='ACCEPT'),terms=accept.payload.settlement;
 assert.equal(terms.trade_id,p.trade_id);assert.equal(digest('Purity/Settlement/v1',terms),accept.payload.agreement_id);
 for(const event of signed){const {event_id,signature,...body}=event;assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));}
 const owner=p.leg==='first'?terms.initiator_party:terms.initiator_party==='maker'?'taker':'maker';
 assert.equal(p.abort.author_pubkey,terms[`${owner}_pubkey`]);assert.equal(p.abort.message_type,'ABORT');
 assert.equal(p.abort.payload.trade_id,p.trade_id);assert.equal(p.abort.payload.agreement_id,accept.payload.agreement_id);
 assert.equal(p.abort.payload.phase,p.leg==='first'?'WAIT_INITIATOR_CONFIRMATIONS':'WAIT_PARTICIPANT_CONFIRMATIONS');
 const paths=Object.fromEntries(Object.entries(p.chains).map(([n,c])=>[n,headers(c)]));
 for(const name of ['bitcoin','purity']) {
  const c=p.chains[name],leg=name===p.first_chain?'first':'second';assert.equal(c.profile.chain,name);assert.equal(c.profile.network,'regtest');
  assert.equal(c.profile.identity.genesis_hash,paths[name][0]);assert.equal(c.profile.identity.anchor_height,'101');assert.equal(c.profile.identity.anchor_hash,paths[name][101]);
  assert.equal(digest('Purity/ChainProfile/v1',c.profile),terms[leg].chain_profile);
 }
 const fundings={};
 for(const [leg,f] of Object.entries(p.observed_fundings)) {
  const name=leg==='first'?p.first_chain:p.first_chain==='bitcoin'?'purity':'bitcoin',tx=f.transaction,height=paths[name].indexOf(tx.blockhash);assert(height>=102);
  assert.equal(tx.confirmations,p.chains[name].tip.blocks-height+1);const found=block(f.block,tx.blockhash).find(t=>t.txid===tx.txid);assert.equal(found?.raw.toString('hex'),tx.hex);
  assert.equal(found.outputs[0].value.readBigUInt64LE(),BigInt(terms[leg].amount));assert.equal(found.outputs[0].script.toString('hex'),'0020'+hash(htlcScript(terms[leg],terms.secret_hash)));
  fundings[leg]={txid:tx.txid,block_hash:tx.blockhash,height};
 }
 assert.deepEqual(Object.keys(fundings).sort(),p.leg==='first'?[]:['first']);
 const parent=p.funding_transaction,child=p.confirmed_transaction;assert.equal(parent.txid,p.funding_txid);assert.equal(parent.hex,p.funding_raw);assert.equal(child.txid,p.cancel_txid);
 assert.equal(parent.blockhash,undefined);assert.equal(parent.confirmations,undefined);
 const height=paths[p.chain].indexOf(child.blockhash);assert(height>=102);assert.equal(child.confirmations,p.chains[p.chain].tip.blocks-height+1);
 assert(block(p.cancel_block,child.blockhash).some(t=>t.txid===child.txid&&t.raw.toString('hex')===child.hex));
 const input=p.input_transaction,inputTx=block(p.input_block,input.blockhash).find(t=>t.txid===input.txid);assert(inputTx);assert.equal(paths[p.chain].indexOf(input.blockhash),1);
 const other=p.chain==='bitcoin'?'purity':'bitcoin';assert(p.chains[other].tip.blocks>=101);assert.notEqual(block(p.opposite_root_block,paths[other][1])[0].txid,input.txid);
 const vout=parent.vin[0].vout,output=inputTx.outputs[vout],prev={txid:input.txid,vout:String(vout),amount_sat:output.value.readBigUInt64LE().toString(),script_pubkey:output.script.toString('hex')};
 verifyFunding({frozen_funding:{raw_hex:parent.hex,txid:parent.txid,prevouts:[prev]},funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:parent.txid}},BigInt(terms[p.leg].amount),htlcScript(terms[p.leg],terms.secret_hash),{feeCap:BigInt(terms[p.leg].fee_cap),fixedFee:1000n});
 const parsedParent=parse(parent.hex,2),parsedChild=parse(child.hex,1),change=parsedParent.outputs[1];
 assert.equal(Buffer.from(sha(sha(parsedChild.base))).reverse().toString('hex'),child.txid);
 assert.equal(verifySignatures(parsedChild,[prev],'cancel writer'),2000n);
 assert.deepEqual(parsedChild.inputs.map(i=>i.outpoint),parsedParent.inputs.map(i=>i.outpoint));
 assert.equal(parsedChild.outputs[0].script.toString('hex'),change.script.toString('hex'));assert.equal(parsedChild.outputs[0].script.toString('hex'),p.description.owner_script_pubkey);assert(parsedChild.outputs[0].value.readBigUInt64LE()>=546n);
 if(privateMode) {
  const states=Object.fromEntries(['before_disk','held_disk','waiting_disk','observer_disk','recovered_disk','confirmed_disk'].map(k=>[k,open(g[k],{accept})]));
  const held=states.held_disk;assert.deepEqual(states.waiting_disk,held);assert.deepEqual(states.observer_disk,held);
  const [epoch,rows,actions]=g.held_disk.sealed_rows;assert.deepEqual(g.observer_disk.sealed_rows,[epoch+1,rows,actions]);
  let prior=states.before_disk.state;
  for(const [name,s] of Object.entries(states)) {
   validateFundingObservations(s.state,prior,{...p,funding_leg:p.leg,agreement_id:accept.payload.agreement_id},paths,fundings,terms);prior=s.state;
   validateCancelFenceState(s,held,p,accept.payload.agreement_id,terms.deadlines[p.leg==='first'?'first_funding_utc':'second_funding_utc'],name==='confirmed_disk');
  }
  assert.equal(states.confirmed_disk.state.funding_confirmation,undefined);
  if(p.leg==='second')assert(states.confirmed_disk.state.htlc_funding_history.first);

 }
 return {snapshot_decrypts:counts.snapshot_decrypts,event_signature_checks:signed.length,funding_signature_checks:1,cancel_signature_checks:1,header_checks:Object.values(paths).reduce((n,p)=>n+p.length,0)};
}
function project(v){if(Array.isArray(v))return v.map(project);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>!['sealed_rows','private_package','secret'].includes(k)).map(([k,x])=>[k,project(x)]));return v;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try {
 const privateMode=process.argv[2]==='--local-input';assert(privateMode||process.argv[2]==='--public-report');const p=JSON.parse(readFileSync(privateMode?0:process.argv[3],'utf8'));reset();const result=verify(p,privateMode);
 const mutations=[v=>v.writer_race.waiting_disk.writer_epoch++,v=>v.writer_race.observer_disk.outbox[0].sent=1,
  v=>v.writer_race.forwarded_before_kill=2,v=>v.writer_race.received_after_recovery++,v=>v.writer_race.first_exit_code=0,
  v=>v.writer_race.all_children_reaped=false,v=>v.writer_race.observer.records.shift(),v=>v.writer_race.methods.push('estimatesmartfee'),
  v=>v.writer_race.mempool_while_held=[],v=>v.preparation_revoked=false,v=>v.wrong_signing_key_kept=false,v=>v.quotes_after_race++,v=>v.abort.payload.agreement_id='00'.repeat(32),v=>v.confirmed_transaction.hex=v.confirmed_transaction.hex.slice(0,-2)+'ff',v=>v.funding_raw=v.funding_raw.slice(0,-2)+'ff'];
 if(p.writer_race.takeover_path==='release')mutations.push(v=>v.writer_race.test_killed_old_agent=true,v=>v.writer_race.released_while_old_agent_alive=false,v=>v.writer_race.old_failure_line='unrelated error');
 const publicCount=mutations.length;
 if(privateMode) {
  for(const change of [s=>s.funding_cancel.raw_hex='00',s=>s.funding_cancel.fee_sat='1',s=>s.recovery_only=true,
   s=>s.secret_exposure_possible=true,s=>s.funding_cancel_requested=false,s=>s.funding_cancel_record.abort_event_id='ff'.repeat(32),
   s=>s.funding_cancel_confirmed_blocks[p.cancel_txid]='ff'.repeat(32),s=>s.watch_cursors[p.leg].tip_hash='ff'.repeat(32)])mutations.push(v=>reseal(v.writer_race.confirmed_disk,change));
  mutations.push(v=>reseal(v.writer_race.confirmed_disk,a=>a.raw_hex='00','cancel:'+p.cancel_txid));
 }
 for(const mutate of mutations){const bad=structuredClone(p);mutate(bad);assert.throws(()=>verify(bad,privateMode));}
 const verification={...result,mode:privateMode?'local-private':'public-projection',tamper_rejections:mutations.length,valid_aead_semantic_rejections:mutations.length-publicCount};
 if(privateMode)process.stdout.write(JSON.stringify({...project(p),verification}));else console.log(JSON.stringify({status:'passed',...verification}));
}catch(e){process.stderr.write('cancel writer verification rejected '+String(e.stack).split('\n').filter(l=>/^\s+at /.test(l)).join('\n')+'\n');process.exitCode=1;}

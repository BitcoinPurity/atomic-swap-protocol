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

export function validateParticipantFenceState(view,held,p,agreement,terms,confirmed) {
 const s=view.state;assert.notEqual(s.recovery_only,true);assert.notEqual(s.secret_exposure_possible,true);
 assert.deepEqual(s.frozen_funding,held.state.frozen_funding);assert.equal(s.frozen_funding.txid,p.funding_txids.second);assert.equal(s.frozen_funding.raw_hex,p.funding_raw.second);assert.equal(s.funding_released,true);
 assert.deepEqual(s.observed_secret,held.state.observed_secret);
 const secret=s.observed_secret;assert.match(secret.secret_hex,/^[0-9a-f]{64}$/);assert.equal(hash(Buffer.from(secret.secret_hex,'hex')),terms.secret_hash);
 assert.deepEqual(secret,{agreement_id:agreement,second_outpoint:p.funding_txids.second+':0',spending_txid:p.source_txid,
  secret_hex:secret.secret_hex,secret_hash:terms.secret_hash,observed_tip:p.chains[p.second_chain].tip.bestblockhash,location:'mempool'});
 assert.equal(s.observed_secret_source_confirmation,undefined);
 assert.deepEqual(s.queued_first_redeem,held.state.queued_first_redeem);
 assert.deepEqual(s.queued_first_redeem,{agreement_id:agreement,first_outpoint:p.funding_txids.first+':0',source_txid:p.source_txid,
  txid:p.redeem_txid,raw_hex:p.confirmed_transaction.hex});
 assert.deepEqual(view.actions,held.actions);const action=view.actions.find(a=>a.id==='redeem:'+p.redeem_txid);assert(action);assert.equal(action.sent,0);
 assert.deepEqual(action.payload,{type:'BROADCAST_REDEEM',txid:p.redeem_txid,raw_hex:p.confirmed_transaction.hex});
 const tx=p.confirmed_transaction,tip=p.chains[p.first_chain].tip;
 assert.deepEqual(s.first_redeem_confirmation,confirmed?{agreement_id:agreement,txid:p.redeem_txid,block_hash:tx.blockhash,
  tip_hash:tip.bestblockhash,tip_height:String(tip.blocks),confirmations:String(tx.confirmations)}:undefined);
 const spend={outpoint:p.funding_txids.first+':0',txid:p.redeem_txid,block_hash:tx.blockhash,refund:false};
 assert.deepEqual(s.htlc_spend_history??{},confirmed?{first:[spend]}:{});
 assert.deepEqual(s.settlement_spend_tip_anchor??{},confirmed?{first:{...Object.fromEntries(Object.entries(spend).filter(([k])=>k!=='refund')),
  tip_hash:tip.bestblockhash,tip_height:String(tip.blocks),spend_height:String(tip.blocks-tx.confirmations+1)}}:{});
 const omit=v=>Object.fromEntries(Object.entries(v).filter(([k])=>!['watch_cursors','watch_hits','funding_confirmation','htlc_funding_history','secret_scan_cursor','first_redeem_confirmation','htlc_spend_history','settlement_spend_tip_anchor'].includes(k)));
 assert.deepEqual(omit(s),omit(held.state));
}

function verify(p,privateMode) {
 assert.equal(p.status,'passed');assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['bitcoin','purity'].includes(p.first_chain));assert.equal(p.second_chain,p.first_chain==='bitcoin'?'purity':'bitcoin');
 const g=p.writer_race;assert.equal(g.scope,g.takeover_path==='release'?'participant-live-writer-fence-v1':'participant-writer-fence-v1');
 assert.equal(g.dispatch_field,'first_redeem_dispatches');assert.equal(g.mempool_parent,null);assert.equal(g.replaced_mempool_txid,null);
 validateFundingFenceEdge(g,p.trade_id,p.redeem_txid);
 assert.equal(g.held_disk.writer_epoch,g.before_disk.writer_epoch+1);assert.equal(g.recovered_disk.writer_epoch,g.observer_disk.writer_epoch+1);assert.equal(g.confirmed_disk.writer_epoch,g.recovered_disk.writer_epoch);
 for(const disk of [g.before_disk,g.recovered_disk,g.confirmed_disk]){assert.equal(disk.pending,null);assert.equal(disk.actual_digest,disk.current_digest);assert.equal(disk.trades.length,1);assert.equal(disk.trades[0].id,p.trade_id);}
 assert.deepEqual(g.events,g.records.filter(r=>Object.hasOwn(r,'event')));assert.deepEqual(g.events.map(e=>e.event),['agent_started','agent_exited','restarting','agent_started','stopped']);
 assert.equal(g.events[0].pid,g.first_pid);assert.equal(g.events[1].pid,g.first_pid);assert.equal(g.events[1].exit_code,g.first_exit_code);assert.equal(g.events[2].restarts,1);assert.equal(g.events[3].restarts,1);assert.notEqual(g.events[3].pid,g.first_pid);assert.equal(g.events.at(-1).pid,g.events[3].pid);assert.equal(g.all_children_reaped,true);
 assert.equal(g.observer.exit_code,0);assert.equal(g.observer.stderr,'');assert.equal(g.observer.children_reaped,true);assert.equal(g.observer.records.length,2);assert.deepEqual(g.observer.records[0],{fixture_writer_open_ready:g.probe});
 const summary=g.observer.records[1];assert.equal(summary.status,'inspected');assert.equal(summary.trade_id,p.trade_id);assert.equal(summary.recovery_only,false);assert.equal(summary.revision,g.held_disk.trades[0].revision);
 assert.equal(p.preparation_revoked,true);assert.equal(p.wrong_signing_key_kept,true);assert(Number.isSafeInteger(p.quotes_before_race)&&p.quotes_before_race>0);assert.equal(p.quotes_after_race,p.quotes_before_race);
 const expected=status=>[{trade_id:p.trade_id,status}];
 for(const cycle of [p.disabled_before,p.observed_without_signer]){assert.deepEqual(cycle.first_redeem_preparations,[]);assert.deepEqual(cycle.first_redeem_dispatches,[]);}
 assert.deepEqual(p.waiting.first_redeem_preparations,expected('watching'));
 for(const name of ['missing_estimate','fee_capped'])assert.deepEqual(p[name].first_redeem_preparations,expected('local_policy_rejected'));
 assert.deepEqual(p.wrong_key.first_redeem_preparations,expected('preparation_rejected'));assert.deepEqual(p.queued.first_redeem_preparations,expected({queued:p.redeem_txid}));assert.deepEqual(p.queued.first_redeem_dispatches,[]);
 for(const [cycle,status] of [[g.mempool_cycle,'in_mempool'],[g.confirmed_cycle,'confirmed']]){assert.deepEqual(cycle.first_redeem_dispatches,expected(status));assert.deepEqual(cycle.first_redeem_preparations,[]);assert.deepEqual(cycle.first_redeem_replacements,[]);assert.equal(cycle.backend_errors,0);assert.equal(cycle.safety_paused_trades,0);}
 const resumed=g.records.findIndex(r=>r.event==='agent_started'&&r.pid===g.events[3].pid),mem=g.records.findIndex(r=>canonicalize(r)===canonicalize(g.mempool_cycle)),final=g.records.findIndex(r=>canonicalize(r)===canonicalize(g.confirmed_cycle));assert(resumed<mem&&mem<final);
 assert.equal(g.methods.filter(m=>m==='sendrawtransaction').length,g.received_after_recovery);assert(!g.methods.some(m=>['estimatesmartfee','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
 const signed=p.signed_events.map(e=>e.event),accept=signed.find(e=>e.message_type==='ACCEPT'),terms=accept.payload.settlement,agreement=accept.payload.agreement_id;
 assert.equal(terms.trade_id,p.trade_id);assert.equal(digest('Purity/Settlement/v1',terms),agreement);
 for(const event of signed){const {event_id,signature,...body}=event;assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));}
 const paths=Object.fromEntries(Object.entries(p.chains).map(([name,c])=>[name,headers(c)])),fundings={};
 for(const leg of ['first','second']){
  const name=p[leg+'_chain'],c=p.chains[name];assert.equal(c.profile.chain,name);assert.equal(c.profile.network,'regtest');assert.equal(digest('Purity/ChainProfile/v1',c.profile),terms[leg].chain_profile);assert.equal(c.profile.identity.genesis_hash,paths[name][0]);assert.equal(c.profile.identity.anchor_height,'101');assert.equal(c.profile.identity.anchor_hash,paths[name][101]);
  const f=p.funding_transactions[leg],height=paths[name].indexOf(f.blockhash);assert(height>=102);assert.equal(f.txid,p.funding_txids[leg]);assert.equal(f.hex,p.funding_raw[leg]);assert.equal(f.confirmations,c.tip.blocks-height+1);
  assert(block(p.funding_blocks[leg],f.blockhash).some(t=>t.txid===f.txid&&t.raw.toString('hex')===f.hex));fundings[leg]={txid:f.txid,block_hash:f.blockhash,height};
  const input=p.input_transactions[leg],inputTx=block(p.input_blocks[leg],input.blockhash).find(t=>t.txid===input.txid);assert(inputTx);assert.equal(paths[name].indexOf(input.blockhash),1);
  const opposite=name==='bitcoin'?'purity':'bitcoin';assert(p.chains[opposite].tip.blocks>=101);assert.notEqual(block(p.opposite_root_blocks[leg],paths[opposite][1])[0].txid,input.txid);
  const vout=f.vin[0].vout,o=inputTx.outputs[vout],prev={txid:input.txid,vout:String(vout),amount_sat:o.value.readBigUInt64LE().toString(),script_pubkey:o.script.toString('hex')};
  verifyFunding({frozen_funding:{raw_hex:f.hex,txid:f.txid,prevouts:[prev]},funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:f.txid}},BigInt(terms[leg].amount),htlcScript(terms[leg],terms.secret_hash),{feeCap:BigInt(terms[leg].fee_cap),fixedFee:1000n});
 }
 const tx=p.confirmed_transaction,height=paths[p.first_chain].indexOf(tx.blockhash);assert(height>fundings.first.height);assert.equal(tx.txid,p.redeem_txid);assert.equal(tx.confirmations,p.chains[p.first_chain].tip.blocks-height+1);assert(block(p.redeem_block,tx.blockhash).some(t=>t.txid===tx.txid&&t.raw.toString('hex')===tx.hex));
 const redeem=verifyRedeem(tx.hex,terms.first,terms.secret_hash,p.funding_txids.first+':0');assert.equal(redeem.txid,p.redeem_txid);
 assert.deepEqual(p.quote_policy,{target_blocks:2,max_fee_sat:1000,min_net_amount_sat:546,max_quote_age_seconds:30});assert.equal(p.quote_sat_per_kvb,2000);assert(BigInt(redeem.fee)<=1000n);assert(BigInt(terms.first.amount)-BigInt(redeem.fee)>=546n);
 const source=p.source_transaction;assert.equal(source.txid,p.source_txid);assert.equal(source.blockhash,undefined);assert.equal(source.confirmations,undefined);assert.deepEqual(p.source_mempool,[p.source_txid]);
 const second=verifyRedeem(source.hex,terms.second,terms.secret_hash,p.funding_txids.second+':0');assert.equal(second.txid,p.source_txid);assert.equal(second.fee,'500');
 if(privateMode){
  const states=Object.fromEntries(['before_disk','held_disk','waiting_disk','observer_disk','recovered_disk','confirmed_disk'].map(k=>[k,open(g[k],{accept})]));
  const held=states.held_disk;assert.deepEqual(states.waiting_disk,held);assert.deepEqual(states.observer_disk,held);
  const [epoch,rows,actions]=g.held_disk.sealed_rows;assert.deepEqual(g.observer_disk.sealed_rows,[epoch+1,rows,actions]);
  let prior=states.before_disk.state;
  for(const [name,s] of Object.entries(states)){
   validateFundingObservations(s.state,prior,{...p,funding_leg:'second',agreement_id:agreement},paths,fundings,terms);prior=s.state;
   validateParticipantFenceState(s,held,p,agreement,terms,name==='confirmed_disk');
  }
 }
 return {snapshot_decrypts:counts.snapshot_decrypts,event_signature_checks:signed.length,funding_signature_checks:2,redeem_signature_checks:2,header_checks:Object.values(paths).reduce((n,p)=>n+p.length,0)};
}
function project(v){if(Array.isArray(v))return v.map(project);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>!['sealed_rows','private_package','secret','secret_hex'].includes(k)).map(([k,x])=>[k,project(x)]));return v;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{
 const privateMode=process.argv[2]==='--local-input';assert(privateMode||process.argv[2]==='--public-report');const p=JSON.parse(readFileSync(privateMode?0:process.argv[3],'utf8'));reset();const result=verify(p,privateMode);
 const mutations=[v=>v.writer_race.waiting_disk.writer_epoch++,v=>v.writer_race.observer_disk.outbox[0].sent=1,v=>v.writer_race.received_after_recovery++,v=>v.writer_race.first_exit_code=0,v=>v.writer_race.all_children_reaped=false,v=>v.writer_race.methods.push('estimatesmartfee'),v=>v.writer_race.mempool_while_held=['00'.repeat(32)],v=>v.confirmed_transaction.hex=v.confirmed_transaction.hex.slice(0,-2)+'ff',v=>v.source_transaction.hex=v.source_transaction.hex.slice(0,-2)+'ff',v=>v.source_mempool=[],v=>v.preparation_revoked=false,v=>v.wrong_signing_key_kept=false,v=>v.quotes_after_race++,v=>v.quote_policy.max_fee_sat=1];
 if(p.writer_race.takeover_path==='release')mutations.push(v=>v.writer_race.test_killed_old_agent=true,v=>v.writer_race.released_while_old_agent_alive=false,v=>v.writer_race.old_failure_line='unrelated error');
 const publicCount=mutations.length;
 if(privateMode){for(const change of [s=>s.observed_secret.secret_hex='00'.repeat(32),s=>s.observed_secret.spending_txid='00'.repeat(32),s=>s.observed_secret.second_outpoint='00:0',s=>s.recovery_only=true,s=>s.secret_exposure_possible=true,s=>s.queued_first_redeem.raw_hex='00',s=>s.first_redeem_confirmation.block_hash='00'.repeat(32),s=>s.watch_cursors.first.tip_hash='00'.repeat(32),s=>s.observed_secret_source_confirmation={txid:p.source_txid}])mutations.push(v=>reseal(v.writer_race.confirmed_disk,change));mutations.push(v=>reseal(v.writer_race.confirmed_disk,a=>a.raw_hex='00','redeem:'+p.redeem_txid));}
 for(const mutate of mutations){const bad=structuredClone(p);mutate(bad);assert.throws(()=>verify(bad,privateMode));}
 const verification={...result,mode:privateMode?'local-private':'public-projection',tamper_rejections:mutations.length,valid_aead_semantic_rejections:mutations.length-publicCount};
 if(privateMode)process.stdout.write(JSON.stringify({...project(p),verification}));else console.log(JSON.stringify({status:'passed',...verification}));
}catch(e){process.stderr.write('participant writer verification rejected '+String(e.stack).split('\n').filter(l=>/^\s+at /.test(l)).join('\n')+'\n');process.exitCode=1;}

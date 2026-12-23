import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash,createCipheriv} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {decryptXChaCha,hchacha20} from './checkpoint_crypto.mjs';
import {block,headers} from './verify_ancestor_inputs.mjs';
import {verifyFunding,htlcScript,verifyRedeem} from './verify_funding_preparation.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const digest=(tag,v)=>{const t=Buffer.from(hash(Buffer.from(tag)),'hex');return hash(Buffer.concat([t,t,Buffer.from(canonicalize(v))]));};
const observations=['watch_cursors','htlc_spend_history','settlement_spend_tip_anchor','observed_secret','observed_secret_source_confirmation','second_redeem_confirmation'];
const money=['funding_preparation','funding_queue','funding_dispatch_policy','first_redeem_preparation',
 'second_redeem_preparation','second_redeem_dispatch_policy'];
let decrypts=0,headerChecks=0,fundingChecks=0,redeemChecks=0;const events=new Set(),secrets=new Set();
function visit(v,p) {
 if(v===null||typeof v!=='object')return;
 if(v.event_id!==undefined&&v.signature!==undefined) {
  const {event_id,signature,...body}=v;assert.equal(event_id,digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body));
  assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));events.add(event_id);
 }
 if(v.secret_hex!==undefined){assert.match(v.secret_hex,/^[0-9a-f]{64}$/);assert.equal(hash(Buffer.from(v.secret_hex,'hex')),p.accept.payload.settlement.secret_hash);secrets.add(v.secret_hex);}
 for(const child of Object.values(v))visit(child,p);
}
function project(v) {
 if(Array.isArray(v))return v.map(project);
 if(v!==null&&typeof v==='object'){assert(!Object.hasOwn(v,'secret_hex'));return Object.fromEntries(Object.entries(v).filter(([k])=>!['sealed_rows','private_package'].includes(k)).map(([k,x])=>[k,project(x)]));}
 return v;
}
function open(s,key,p) {
 assert.equal(s.pending,null);assert.equal(s.actual_digest,s.current_digest);
 const [epoch,rows,outbox]=s.sealed_rows;assert.equal(epoch,s.writer_epoch);assert.equal(hash(Buffer.from(JSON.stringify(s.sealed_rows))),s.actual_digest);
 assert.deepEqual(s.trades,rows.map(([id,revision,c])=>({id,revision,sealed_digest:hash(Buffer.from(c))})));
 assert.deepEqual(s.outbox,outbox.map(([trade,id,c,sent])=>({trade,id,sent,sealed_digest:hash(Buffer.from(c))})));
 const decode=(aad,c)=>{decrypts++;return JSON.parse(decryptXChaCha(Buffer.alloc(32,key),Buffer.from(JSON.stringify(aad)),Buffer.from(c,'hex')));};
 const states=new Map(rows.map(([id,revision,c])=>[id,decode(['state',id,revision],c)]));
 const actions=outbox.map(([trade,id,c,sent])=>({trade,id,sent,payload:decode(['action',trade,id],c)}));
 for(const state of states.values())visit(state,p);for(const action of actions)visit(action,p);
 const target=states.get(p.trade_id);assert(target);return {target,states,actions};
}
function fixed(state){return Object.fromEntries(Object.entries(state).filter(([k])=>!observations.includes(k)));}
function verifyUnspent(p,privateMode) {
 const r=p.native_unspent_recovery,final=p.native_stale_recovery,terms=p.accept.payload.settlement,creator=p.reverse?1:0;
 assert.equal(r.scope,'native-unspent-recovery-v1');assert.deepEqual(r.source_before,r.source_after);
 assert(Number.isSafeInteger(r.observed_start_utc)&&Number.isSafeInteger(r.observed_end_utc));
 assert(r.observed_start_utc>=Number(p.order.created_at)&&r.observed_end_utc>=r.observed_start_utc);
 assert.deepEqual(r.relay_before,r.relay_after);assert.equal(r.chain_state_preserved,true);
 assert.deepEqual(r.packages.map(v=>[v.age,v.party]),[['unspent_queued',0],['unspent_queued',1]]);
 assert.deepEqual(r.imports.map(v=>[v.age,v.party]),r.packages.map(v=>[v.age,v.party]));
 for(const leg of ['first','second']) {
  const c=r.chains[leg],f=final.chains[leg];assert(c.tip.blocks<f.tip.blocks);
  const path=headers({...f,headers:f.headers.slice(0,c.tip.blocks+1),tip:c.tip});headerChecks+=path.length;
  assert.deepEqual(c.mempool,[]);assert.deepEqual(c.utxo,c.chain_utxo);assert(c.utxo);
  assert.equal(c.utxo.bestblock,c.tip.bestblockhash);assert.equal(c.utxo.coinbase,false);
  assert.equal(c.utxo.confirmations,c.tip.blocks-path.indexOf(f.funding.confirmed.blockhash)+1);
  const value=String(c.utxo.value);assert.match(value,/^[0-9]+(?:\.[0-9]{1,8})?$/);
  const [whole,fraction='']=value.split('.');assert.equal(BigInt(whole)*100000000n+BigInt(fraction.padEnd(8,'0')),BigInt(terms[leg].amount));
  assert.equal(c.utxo.scriptPubKey.hex,'0020'+hash(htlcScript(terms[leg],terms.secret_hash)));
 }
 for(let index=0;index<2;index++) {
  const e=r.packages[index],i=r.imports[index];assert.equal(e.key_byte,41+index);assert.equal(i.key_byte,e.key_byte);
  assert.deepEqual(e.source_before,e.source_after);assert.deepEqual(e.source_before,r.source_before[index]);
  assert.deepEqual(e.copied_disk,e.source_before);assert.deepEqual(e.exported_disk.trades,e.copied_disk.trades);
  assert.deepEqual(e.exported_disk.outbox,e.copied_disk.outbox);assert.equal(e.exported_disk.writer_epoch,e.copied_disk.writer_epoch+1);
  assert.equal(i.imported.recovery_only,true);assert.equal(i.imported.pending_count,0);assert.equal(i.imported.authorization_count,0);
  assert.deepEqual(i.refusals,[{case:'existing_source',exit_code:1,source_unchanged:true,no_new_storage:true,stage:'files_and_keys'},{case:'wrong_backup_key',exit_code:1,source_unchanged:true,no_new_storage:true,stage:'import_validation'}]);
  assert.equal(i.agent_config_unchanged,true);assert.deepEqual(i.quotes,{bitcoin:0,purity:0});assert.deepEqual(i.broadcasts,{bitcoin:0,purity:0});
  assert(Object.keys(i.money_grants).every(k=>money.includes(k)));assert(Object.hasOwn(i.money_grants,'funding_dispatch_policy'));
  assert(Object.hasOwn(i.money_grants,index===creator?'second_redeem_preparation':'first_redeem_preparation'));
  if(index===creator)assert(Object.hasOwn(i.money_grants,'second_redeem_dispatch_policy'));
  assert.deepEqual(i.agent_config_fields,['config_version','journal_key_path','base_asset_profile_path','quote_asset_profile_path','base_dust_sat','quote_dust_sat','max_blocks','interval_ms','bitcoin','purity','journal_path','checkpoint_path',...Object.keys(i.money_grants)]);
  assert.equal(i.cycles.length,2);assert.equal(i.observed_disks.length,2);assert.equal(i.agent_processes.length,2);
  assert.notEqual(i.agent_processes[0].pid,i.agent_processes[1].pid);
  for(const process of i.agent_processes){assert(Number.isSafeInteger(process.pid)&&process.pid>0);assert.equal(process.exit_code,0);assert.equal(process.reaped,true);}
  for(const cycle of i.cycles){assert.equal(cycle.backend_errors,0);assert(cycle.safety_pauses.some(v=>v.trade_id===p.trade_id&&v.reasons.includes('recovery_only')));
   for(const field of ['relay_inbox','relay_outbox','order_negotiations','maker_inventory','maker_cancel_inventory','maker_unreleased_inventory','watch_reviews'])assert.deepEqual(cycle[field],[]);
   for(const field of ['funding_dispatches','first_redeem_dispatches','second_redeem_dispatches','refund_dispatches','cancel_dispatches','cpfp_dispatches'])assert(!cycle[field].some(v=>v.status==='broadcast_accepted'));}
  if(!privateMode)continue;
  const old=open(e.exported_disk,e.key_byte,p),revision=e.exported_disk.trades.find(t=>t.id===p.trade_id).revision;
  assert.equal(e.private_package.trade_id,p.trade_id);assert.equal(e.private_package.version,'1');assert.equal(e.package_sha256,hash(Buffer.from(canonicalize(e.private_package)+'\n')));
  decrypts++;const body=JSON.parse(decryptXChaCha(Buffer.alloc(32,57),Buffer.from(JSON.stringify(['purity-recovery-1',p.trade_id])),Buffer.from(e.private_package.ciphertext,'hex')));
  assert.equal(body.revision,revision);assert.deepEqual(body.state,old.target);
  assert.deepEqual(body.pending,old.actions.filter(a=>a.sent===0).map(({id,payload})=>({id,payload})));
  const leg=index===creator?'first':'second';assert.deepEqual(old.target.frozen_funding,final.chains[leg].funding.record);
  if(index===creator){assert.equal(old.target.secret_exposure_possible,true);assert.equal(old.target.queued_second_redeem.raw_hex,final.chains.second.redeem.hex);
   assert(body.pending.some(a=>a.id==='second-redeem:'+final.chains.second.redeem.txid&&a.payload.type==='BROADCAST_SECOND_REDEEM'&&a.payload.raw_hex===final.chains.second.redeem.hex));}
  else {assert.equal(old.target.observed_secret,undefined);assert.equal(old.target.queued_first_redeem,undefined);}
  const imported=open(i.imported_disk,e.key_byte,p);assert.equal(imported.states.size,1);assert.deepEqual(imported.actions,[]);
  assert.deepEqual(imported.target,{...old.target,recovery_only:true,restored_revision:revision,recovery_pending_actions:body.pending});
  let prior=i.imported_disk;
  for(const disk of i.observed_disks){assert.equal(disk.writer_epoch,prior.writer_epoch+1);const state=open(disk,e.key_byte,p);
   assert.equal(state.states.size,1);assert.deepEqual(state.actions,[]);
   const {watch_cursors:oldCursor,...oldFixed}=imported.target,{watch_cursors:current,...newFixed}=state.target;assert.deepEqual(newFixed,oldFixed);
   assert.deepEqual(Object.keys(current),['first','second']);
   for(const leg of ['first','second']){const cursor=current[leg],c=r.chains[leg];assert.match(cursor.observed_at_utc,/^[1-9][0-9]*$/);
    const observed=BigInt(cursor.observed_at_utc);assert(observed>=BigInt(r.observed_start_utc)&&observed<=BigInt(r.observed_end_utc));
    assert(observed>=BigInt(oldCursor[leg].observed_at_utc));
    assert.deepEqual(cursor,{next_height:String(c.tip.blocks+1),observed_at_utc:cursor.observed_at_utc,tip_hash:c.tip.bestblockhash,tip_height:String(c.tip.blocks)});}
   prior=disk;}
 }
}
function verify(p,privateMode) {
 const r=p.native_stale_recovery,terms=p.accept.payload.settlement;assert.equal(r.scope,'native-stale-recovery-v1');
 assert.deepEqual(p.nodes,{bitcoin:310100,purity:290400});visit(p,p);assert.equal(p.accept.payload.trade_id,p.trade_id);
 assert.equal(p.accept.payload.agreement_id,digest('Purity/Settlement/v1',terms));assert.equal(terms.initiator_party,p.reverse?'taker':'maker');
 assert.deepEqual(r.source_before,r.source_after);assert.deepEqual(r.relay_before,r.relay_after);assert.equal(r.chain_state_preserved,true);
 assert.deepEqual(r.packages.map(v=>[v.age,v.party]),[['pre_reveal',0],['pre_reveal',1],['exposed_queued',0],['exposed_queued',1],['settled',0],['settled',1]]);
 assert.deepEqual(r.imports.map(v=>[v.age,v.party]),r.packages.map(v=>[v.age,v.party]));
 const paths={};for(const leg of ['first','second']){const c=r.chains[leg];paths[leg]=headers(c);headerChecks+=c.headers.length;}
 let chainSecret;
 for(const leg of ['first','second']) {
  const c=r.chains[leg],term=terms[leg],path=paths[leg];
  assert.equal(term.chain_profile,digest('Purity/ChainProfile/v1',c.profile));assert.equal(c.profile.network,'regtest');
  assert.equal(path[0],c.profile.identity.genesis_hash);assert.equal(path[Number(c.profile.identity.anchor_height)],c.profile.identity.anchor_hash);
  const root=block(c.root_block,path[1])[0],funding=c.funding;verifyFunding({frozen_funding:funding.record,funding_input_locators:funding.locators,funding_released:false,pending_funds:0},BigInt(term.amount),htlcScript(term,terms.secret_hash));fundingChecks++;
  assert.equal(funding.locators.inputs.length,1);assert.equal(funding.locators.inputs[0].root_txid,root.txid);assert.equal(funding.locators.inputs[0].intended_root_block,path[1]);
  const locator=funding.locators.inputs[0];assert.equal(locator.root_height,'1');assert.equal(locator.root_vout,'0');assert.deepEqual(locator.steps,[]);assert.equal(locator.outpoint,root.txid+':0');
  assert.deepEqual(funding.record.prevouts,[{txid:root.txid,vout:'0',amount_sat:root.outputs[0].value.readBigUInt64LE().toString(),script_pubkey:root.outputs[0].script.toString('hex')}]);
  const opposite=r.chains[leg==='first'?'second':'first'];assert.equal(funding.locators.inputs[0].opposite_root_block,paths[leg==='first'?'second':'first'][1]);
  assert.notEqual(root.txid,block(opposite.root_block,paths[leg==='first'?'second':'first'][1])[0].txid);
  for(const [record,raw] of [[funding.confirmed,funding.block],[c.redeem,c.redeem_block]]) {
   const height=path.indexOf(record.blockhash);assert(height>0);assert.equal(record.confirmations,c.tip.blocks-height+1);
   assert.equal(block(raw,record.blockhash).find(t=>t.txid===record.txid)?.raw.toString('hex'),record.hex);
  }
  assert.equal(funding.confirmed.hex,funding.record.raw_hex);assert.equal(c.funding_utxo,null);assert.deepEqual(c.mempool,[]);
  assert(c.redeem_utxo);assert.equal(c.redeem_utxo.confirmations,c.redeem.confirmations);
  const secret=verifyRedeem(c.redeem,term,funding.record.txid,terms.secret_hash);redeemChecks++;
  if(chainSecret!==undefined)assert.equal(secret,chainSecret);chainSecret=secret;
 }
 for(let n=0;n<6;n++) {
  const e=r.packages[n],i=r.imports[n],creator=p.reverse?1:0,leg=e.party===creator?'first':'second';
  assert.equal(e.key_byte,41+e.party);assert.equal(i.key_byte,e.key_byte);assert.deepEqual(e.source_before,e.source_after);
  assert.deepEqual(e.copied_disk,e.source_before);assert.deepEqual(e.exported_disk.trades,e.copied_disk.trades);assert.deepEqual(e.exported_disk.outbox,e.copied_disk.outbox);
  assert.equal(e.exported_disk.writer_epoch,e.copied_disk.writer_epoch+1);
  if(e.age==='settled')assert.deepEqual(e.source_before,r.source_before[e.party]);
  else assert(e.source_before.trades.find(t=>t.id===p.trade_id).revision<r.source_before[e.party].trades.find(t=>t.id===p.trade_id).revision);
  assert.equal(i.imported.recovery_only,true);assert.equal(i.imported.pending_count,0);assert.equal(i.imported.authorization_count,0);
  assert.deepEqual(i.refusals,[{case:'existing_source',exit_code:1,source_unchanged:true,no_new_storage:true,stage:'files_and_keys'},{case:'wrong_backup_key',exit_code:1,source_unchanged:true,no_new_storage:true,stage:'import_validation'}]);
  assert.equal(i.agent_config_unchanged,true);assert.deepEqual(i.quotes,{bitcoin:0,purity:0});assert.deepEqual(i.broadcasts,{bitcoin:0,purity:0});
  assert.deepEqual(i.agent_config_fields,['config_version','journal_key_path','base_asset_profile_path','quote_asset_profile_path','base_dust_sat','quote_dust_sat','max_blocks','interval_ms','bitcoin','purity','journal_path','checkpoint_path',...Object.keys(i.money_grants)]);
  assert(Object.keys(i.money_grants).every(k=>money.includes(k)));assert(Object.hasOwn(i.money_grants,'funding_dispatch_policy'));
  assert(Object.hasOwn(i.money_grants,e.party===creator?'second_redeem_preparation':'first_redeem_preparation'));
  assert.equal(i.cycles.length,2);assert.equal(i.observed_disks.length,2);
  assert.equal(i.agent_processes.length,2);assert.notEqual(i.agent_processes[0].pid,i.agent_processes[1].pid);for(const process of i.agent_processes){assert(Number.isSafeInteger(process.pid)&&process.pid>0);assert.equal(process.exit_code,0);assert.equal(process.reaped,true);}
  for(const cycle of i.cycles) {
   assert.equal(cycle.backend_errors,0);assert(cycle.safety_paused_trades>=1);
   assert(cycle.safety_pauses.some(v=>v.trade_id===p.trade_id&&v.reasons.includes('recovery_only')));
   for(const field of ['relay_inbox','relay_outbox','order_negotiations','maker_inventory','maker_cancel_inventory','maker_unreleased_inventory','watch_reviews','cpfp_preparations','cpfp_replacements','first_redeem_replacements','second_redeem_replacements'])assert.deepEqual(cycle[field],[]);
   for(const field of ['funding_dispatches','first_redeem_dispatches','second_redeem_dispatches','refund_dispatches','cancel_dispatches','cpfp_dispatches'])assert(!cycle[field].some(v=>v.status==='broadcast_accepted'));
  }
  if(!privateMode)continue;
  const exported=open(e.exported_disk,e.key_byte,p),old=exported.target,revision=e.exported_disk.trades.find(t=>t.id===p.trade_id).revision;
  assert.deepEqual(old.signed_agreement_transcript.order,p.order);assert.deepEqual(old.signed_agreement_transcript.take,p.take);assert.deepEqual(old.signed_agreement_transcript.accept,p.accept);
  assert.deepEqual(old.frozen_funding,r.chains[leg].funding.record);assert.deepEqual(old.funding_input_locators,r.chains[leg].funding.locators);
  assert.equal(old.funding_released,true);assert.equal(old.ready_sent,true);assert.notEqual(old.recovery_only,true);
  if(e.age==='pre_reveal'){assert.notEqual(old.secret_exposure_possible,true);assert.equal(old.queued_second_redeem,undefined);assert.equal(old.queued_first_redeem,undefined);assert.equal(old.observed_secret,undefined);}
  else if(e.party===creator){assert.equal(old.secret_exposure_possible,true);assert.equal(old.queued_second_redeem.txid,r.chains.second.redeem.txid);}
  else if(e.age==='settled'){assert.equal(old.queued_first_redeem.txid,r.chains.first.redeem.txid);assert(old.observed_secret);}
  else {assert.equal(old.queued_first_redeem,undefined);assert.equal(old.observed_secret,undefined);}
  const pack=e.private_package;assert.deepEqual(Object.keys(pack).sort(),['ciphertext','trade_id','version']);assert.equal(pack.version,'1');assert.equal(pack.trade_id,p.trade_id);
  assert.equal(e.package_sha256,hash(Buffer.from(canonicalize(pack)+'\n')));
  decrypts++;const body=JSON.parse(decryptXChaCha(Buffer.alloc(32,57),Buffer.from(JSON.stringify(['purity-recovery-1',p.trade_id])),Buffer.from(pack.ciphertext,'hex')));
  assert.equal(body.revision,revision);assert.deepEqual(body.state,old);
  assert.deepEqual(body.pending,exported.actions.filter(a=>a.trade===p.trade_id&&a.sent===0).map(({id,payload})=>({id,payload})));
  if(e.age==='exposed_queued'&&e.party===creator)assert(body.pending.some(a=>a.id==='second-redeem:'+r.chains.second.redeem.txid&&a.payload.type==='BROADCAST_SECOND_REDEEM'&&a.payload.raw_hex===r.chains.second.redeem.hex));
  const imported=open(i.imported_disk,e.key_byte,p);assert.equal(imported.states.size,1);assert.deepEqual(imported.actions,[]);
  assert.deepEqual(imported.target,{...old,recovery_only:true,restored_revision:revision,recovery_pending_actions:body.pending});
  let prior=i.imported_disk;
  for(const disk of i.observed_disks) {
   assert.equal(disk.writer_epoch,prior.writer_epoch+1);const observed=open(disk,e.key_byte,p);
   assert.equal(observed.states.size,1);assert.deepEqual(observed.actions,[]);assert.deepEqual(fixed(observed.target),fixed(imported.target));
   for(const leg of ['first','second']){const cursor=observed.target.watch_cursors[leg],c=r.chains[leg];assert.equal(cursor.tip_hash,c.tip.bestblockhash);assert.equal(cursor.tip_height,String(c.tip.blocks));assert.equal(cursor.next_height,String(c.tip.blocks+1));}
   for(const leg of ['first','second']) {
    const c=r.chains[leg],point=c.funding.record.txid+':0';
    assert.deepEqual(observed.target.htlc_spend_history[leg],[{outpoint:point,txid:c.redeem.txid,block_hash:c.redeem.blockhash,refund:false}]);
    const anchor=observed.target.settlement_spend_tip_anchor[leg],height=Number(anchor.tip_height),spend=paths[leg].indexOf(c.redeem.blockhash);
    assert(Number.isSafeInteger(height)&&height>=spend&&height<=c.tip.blocks);
    assert.deepEqual(anchor,{outpoint:point,txid:c.redeem.txid,block_hash:c.redeem.blockhash,tip_hash:paths[leg][height],tip_height:String(height),spend_height:String(spend)});
   }
   if(e.party===creator){
    assert.equal(observed.target.observed_secret,undefined);assert.equal(observed.target.observed_secret_source_confirmation,undefined);
    if(old.queued_second_redeem===undefined)assert.equal(observed.target.second_redeem_confirmation,undefined);
    else if(old.second_redeem_confirmation!==undefined)assert.deepEqual(observed.target.second_redeem_confirmation,old.second_redeem_confirmation);
    else {const c=r.chains.second;assert.deepEqual(observed.target.second_redeem_confirmation,{agreement_id:p.accept.payload.agreement_id,txid:c.redeem.txid,block_hash:c.redeem.blockhash,tip_hash:c.tip.bestblockhash,tip_height:String(c.tip.blocks),confirmations:String(c.redeem.confirmations)});}
   }
   else {
    const second=r.chains.second,secret=observed.target.observed_secret;
    if(old.observed_secret!==undefined)assert.deepEqual(secret,old.observed_secret);
    else assert.deepEqual(secret,{agreement_id:p.accept.payload.agreement_id,second_outpoint:second.funding.record.txid+':0',spending_txid:second.redeem.txid,secret_hex:chainSecret,secret_hash:terms.secret_hash,observed_tip:second.tip.bestblockhash,location:'confirmed'});
    const confirmation=observed.target.observed_secret_source_confirmation;
    if(old.observed_secret_source_confirmation!==undefined)assert.deepEqual(confirmation,old.observed_secret_source_confirmation);
    else assert.deepEqual(confirmation,{agreement_id:p.accept.payload.agreement_id,txid:second.redeem.txid,block_hash:second.redeem.blockhash,tip_hash:second.tip.bestblockhash,tip_height:String(second.tip.blocks),confirmations:String(second.redeem.confirmations)});
   }
   prior=disk;
  }
 }
 if(p.native_unspent_recovery!==undefined)verifyUnspent(p,privateMode);
 if(privateMode){assert.equal(secrets.size,1);assert(secrets.has(chainSecret));for(let index=0;index<2;index++)open(r.source_before[index],41+index,p);}
}
function mutateState(s,key,trade,change) {
 const row=s.sealed_rows[1].find(v=>v[0]===trade),k=Buffer.alloc(32,key),aad=Buffer.from(JSON.stringify(['state',row[0],row[1]])),prior=Buffer.from(row[2],'hex');
 const state=JSON.parse(decryptXChaCha(k,aad,prior));change(state);const cipher=createCipheriv('chacha20-poly1305',hchacha20(k,prior.subarray(0,16)),Buffer.concat([Buffer.alloc(4),prior.subarray(16,24)]),{authTagLength:16});cipher.setAAD(aad);
 row[2]=Buffer.concat([prior.subarray(0,24),cipher.update(Buffer.from(JSON.stringify(state))),cipher.final(),cipher.getAuthTag()]).toString('hex');s.trades.find(v=>v.id===trade).sealed_digest=hash(Buffer.from(row[2]));s.actual_digest=hash(Buffer.from(JSON.stringify(s.sealed_rows)));s.current_digest=s.actual_digest;
}
function publicVerify(result) {
 assert.deepEqual(project(result),result);assert.equal(hash(Buffer.from(JSON.stringify(result.report))),result.verification.public_body_sha256);
 if(result.report.native_unspent_recovery!==undefined){assert.equal(result.verification.unspent_imports,2);assert.equal(result.verification.unspent_native_agent_reopens,4);}
 assert.equal(result.verification.imports,6);assert.equal(result.verification.native_agent_reopens,12);assert.equal(result.verification.private_fields_removed,true);verify(result.report,false);
}
try {
 if(process.argv[2]==='--local-input') {
  const raw=readFileSync(0),p=JSON.parse(raw);verify(p,true);
  const baseline=process.argv.indexOf('--baseline-report');assert(baseline>=0);execFileSync(process.execPath,['tests/regtest/verify_continuous_negotiation.mjs',process.argv[baseline+1]],{stdio:'pipe'});
  const negatives=[['source',x=>x.native_stale_recovery.source_after[0].writer_epoch++],['grant',x=>x.native_stale_recovery.imports[0].agent_config_fields.push('relay_outbox')],['broadcast',x=>x.native_stale_recovery.imports[0].broadcasts.bitcoin=1],['header',x=>x.native_stale_recovery.chains.first.headers[1]='00'.repeat(80)],['package',x=>x.native_stale_recovery.packages[0].private_package.trade_id='00'.repeat(32)],
   ...[['authenticated-recovery-flag',t=>t.recovery_only=false],['authenticated-original-funding',t=>t.frozen_funding.raw_hex='00'],['authenticated-secret',t=>t.initiator_secret.secret_hex='00'.repeat(32)],['authenticated-restore-revision',t=>t.restored_revision++],['authenticated-new-candidate',t=>t.queued_second_redeem={txid:'00'.repeat(32)}],['authenticated-history',t=>t.htlc_spend_history.first[0].refund=true],['authenticated-secret-confirmation',t=>{t.observed_secret_source_confirmation={block_hash:'00'.repeat(32)};}],['authenticated-unrelated',t=>t.unrelated_change=true]].map(([n,change])=>[n,x=>{const index=n==='authenticated-secret-confirmation'?(x.reverse?0:1):(x.reverse?1:0);mutateState(x.native_stale_recovery.imports[index].observed_disks[0],41+index,x.trade_id,change);}])];
  negatives.push(['authenticated-queued-exposure',x=>{const party=x.reverse?1:0,index=2+party;mutateState(x.native_stale_recovery.imports[index].observed_disks[0],41+party,x.trade_id,t=>t.secret_exposure_possible=false);}]);
  negatives.push(['authenticated-redeem-confirmation',x=>{const party=x.reverse?1:0,index=2+party;mutateState(x.native_stale_recovery.imports[index].observed_disks[0],41+party,x.trade_id,t=>t.second_redeem_confirmation.txid='00'.repeat(32));}]);
  if(p.native_unspent_recovery!==undefined)negatives.push(
   ['unspent-utxo',x=>x.native_unspent_recovery.chains.second.utxo=null],
   ['unspent-mempool',x=>x.native_unspent_recovery.chains.second.mempool.push('00'.repeat(32))],
   ['unspent-broadcast',x=>x.native_unspent_recovery.imports[0].broadcasts.bitcoin++],
   ['authenticated-unspent-exposure',x=>{const party=x.reverse?1:0;mutateState(x.native_unspent_recovery.imports[party].observed_disks[0],41+party,x.trade_id,t=>t.secret_exposure_possible=false);} ],
   ['authenticated-unspent-cursor',x=>mutateState(x.native_unspent_recovery.imports[0].observed_disks[0],41,x.trade_id,t=>t.watch_cursors.first.tip_hash='00'.repeat(32))],
   ['authenticated-unspent-clock',x=>mutateState(x.native_unspent_recovery.imports[0].observed_disks[0],41,x.trade_id,t=>t.watch_cursors.first.observed_at_utc=String(x.native_unspent_recovery.observed_end_utc+1))]);
  for(const [,change] of negatives){const x=structuredClone(p);change(x);let rejected=false;try{verify(x,true);}catch{rejected=true;}assert(rejected);}
  decrypts=headerChecks=fundingChecks=redeemChecks=0;events.clear();secrets.clear();verify(p,true);
  const report=project(p);console.log(JSON.stringify({report,verification:{scope:'native-stale-recovery-v1',private_input_sha256:hash(raw),public_body_sha256:hash(Buffer.from(JSON.stringify(report))),imports:6,native_agent_reopens:12,...(p.native_unspent_recovery===undefined?{}:{unspent_imports:2,unspent_native_agent_reopens:4}),snapshot_and_package_decrypts:decrypts,header_pow_checks:headerChecks,funding_signature_checks:fundingChecks,redeem_signature_checks:redeemChecks,unique_signed_events:events.size,random_preimages_checked:secrets.size,private_fields_removed:true,settled_preimage_already_public:true,private_negative_cases_rejected:negatives.map(([n])=>n)}}));
 } else if(process.argv[2]==='--public-report') {
  const result=JSON.parse(readFileSync(process.argv[3]));publicVerify(result);
  const negatives=[['source',x=>x.report.native_stale_recovery.source_after[0].writer_epoch++],['grant',x=>x.report.native_stale_recovery.imports[0].agent_config_fields.push('relay_outbox')],['broadcast',x=>x.report.native_stale_recovery.imports[0].broadcasts.bitcoin=1],['header',x=>x.report.native_stale_recovery.chains.first.headers[1]='00'.repeat(80)]];
  if(result.report.native_unspent_recovery!==undefined)negatives.push(['unspent-utxo',x=>x.report.native_unspent_recovery.chains.second.utxo=null],['unspent-mempool',x=>x.report.native_unspent_recovery.chains.second.mempool.push('00'.repeat(32))],['unspent-broadcast',x=>x.report.native_unspent_recovery.imports[0].broadcasts.bitcoin++]);
  for(const [,change] of negatives){const x=structuredClone(result);change(x);x.verification.public_body_sha256=hash(Buffer.from(JSON.stringify(x.report)));let rejected=false;try{publicVerify(x);}catch{rejected=true;}assert(rejected);}
  console.log(JSON.stringify({scope:'native-stale-recovery-v1',public_negative_cases_rejected:negatives.map(([n])=>n),private_proof:'requires local fixture rerun'}));
 } else throw Error('mode required');
} catch(error){console.error('native stale recovery verification rejected');const frame=error.stack?.split('\n').find(v=>v.trim().startsWith('at '));if(frame)console.error(frame.trim());process.exitCode=1;}

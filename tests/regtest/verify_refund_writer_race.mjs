import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {reset,open,counts,reseal} from './verify_mixed_refund_history.mjs';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';
import {validateFundingFenceEdge,validateFundingObservations} from './verify_funding_writer_race.mjs';
const sha=v=>createHash('sha256').update(v).digest(),hash=v=>sha(v).toString('hex'),double=v=>sha(sha(v));
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const field=b=>{assert(b.length<253);return Buffer.concat([Buffer.from([b.length]),b]);};
const digest=(tag,value)=>{const t=sha(Buffer.from(tag));return hash(Buffer.concat([t,t,Buffer.from(canonicalize(value))]));};

export function validateRefundFenceState(view,held,p,term,feeSat,confirmed) {
 const s=view.state;
 assert(BigInt(p.dispatch_tip.mediantime)>BigInt(term.refund_locktime));
 assert.deepEqual(s.frozen_funding,held.state.frozen_funding);
 assert.equal(s.frozen_funding.txid,p.funding_txid);assert.equal(s.frozen_funding.raw_hex,p.funding_raw);
 assert.equal(s.funding_released,true);assert.notEqual(s.recovery_only,true);assert.notEqual(s.secret_exposure_possible,true);assert.equal(s.observed_secret,undefined);
 assert.deepEqual(s.refund_attempts,held.state.refund_attempts);assert.equal(s.refund_attempts.length,1);
 const c=s.refund_attempts[0];assert.equal(c.txid,p.refund_txid);assert.equal(c.raw_hex,p.confirmed_transaction.hex);
 assert.equal(c.fee_sat,feeSat);assert.equal(c.leg,p.leg);assert.equal(c.outpoint,p.funding_txid+':0');assert.equal(c.previous_txid,null);
 assert.deepEqual(view.actions,held.actions);
 const action=view.actions.find(a=>a.id==='refund:'+p.refund_txid);assert(action);assert.equal(action.sent,0);
 assert.deepEqual(action.payload,{type:'BROADCAST_REFUND',txid:p.refund_txid,raw_hex:p.confirmed_transaction.hex});
 assert.deepEqual(s.refund_confirmed_blocks??{},confirmed?{[p.refund_txid]:p.confirmed_transaction.blockhash}:{});
 const spend={outpoint:p.funding_txid+':0',txid:p.refund_txid,block_hash:p.confirmed_transaction.blockhash,refund:true};
 assert.deepEqual(s.htlc_spend_history??{},confirmed?{[p.leg]:[spend]}:{});
 const tip=confirmed?p.chains[p.chain].tip:null;
 assert.deepEqual(s.settlement_spend_tip_anchor??{},confirmed?{[p.leg]:{
  outpoint:spend.outpoint,txid:spend.txid,block_hash:spend.block_hash,tip_hash:tip.bestblockhash,
  tip_height:String(tip.blocks),spend_height:String(tip.blocks-p.confirmed_transaction.confirmations+1)}}:{});
 const omit=v=>Object.fromEntries(Object.entries(v).filter(([k])=>!['watch_cursors','watch_hits','funding_confirmation','htlc_funding_history','secret_scan_cursor','refund_confirmed_blocks','htlc_spend_history','settlement_spend_tip_anchor'].includes(k)));
 assert.deepEqual(omit(s),omit(held.state));
}

function verify(p,privateMode) {
 assert.equal(p.status,'passed');assert.equal(p.bitcoin_version,310100);assert.equal(p.purity_version,290400);
 assert(['first','second'].includes(p.leg));assert(['bitcoin','purity'].includes(p.first_chain));
 assert.equal(p.chain,p.leg==='first'?p.first_chain:p.first_chain==='bitcoin'?'purity':'bitcoin');
 const g=p.writer_race;assert.equal(g.scope,g.takeover_path==='release'?'refund-live-writer-fence-v1':'refund-writer-fence-v1');
 assert.equal(g.dispatch_field,'refund_dispatches');assert.equal(g.mempool_parent,null);
 assert.equal(p.supervised,null);assert.equal(p.mode,'agent_preparation');assert.equal(p.replacement,null);
 assert.equal(p.preparation_revoked,true);assert.equal(p.wrong_signing_key_kept,true);
 assert(Number.isSafeInteger(p.quotes_before_race)&&p.quotes_before_race>0);
 assert.equal(p.quotes_after_race,p.quotes_before_race);assert.equal(p.quote_queries_after_queue,p.quotes_before_race);
 validateFundingFenceEdge(g,p.trade_id,p.refund_txid);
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
 assert.deepEqual(p.default.refund_preparations,[]);assert.deepEqual(p.default.refund_dispatches,[]);
 assert.deepEqual(p.before_lock.refund_preparations,expected('waiting_for_lock'));
 for(const name of ['missing_estimate','fee_capped'])assert.deepEqual(p[name].refund_preparations,expected('local_policy_rejected'));
 assert.deepEqual(p.wrong_key.refund_preparations,expected('preparation_rejected'));
 assert.deepEqual(p.queued.refund_preparations,expected({queued:p.refund_txid}));assert.deepEqual(p.queued.refund_dispatches,[]);
 for(const [v,status] of [[g.mempool_cycle,'in_mempool'],[g.confirmed_cycle,'confirmed'],[p.restarted,'in_mempool'],[p.in_mempool,'in_mempool'],[p.confirmed,'confirmed']]) {
  assert.deepEqual(v.refund_dispatches,expected(status));assert.deepEqual(v.refund_preparations,[]);assert.deepEqual(v.refund_replacements,[]);
 }
 assert.deepEqual(p.restarted,g.mempool_cycle);assert.deepEqual(p.in_mempool,g.mempool_cycle);
 const resumed=g.records.findIndex(r=>r.event==='agent_started'&&r.pid===g.events[3].pid);
 const pool=g.records.findIndex(r=>canonicalize(r)===canonicalize(g.mempool_cycle));
 const final=g.records.findIndex(r=>canonicalize(r)===canonicalize(g.confirmed_cycle));assert(resumed<pool&&pool<final);
 for(const v of [g.mempool_cycle,g.confirmed_cycle]){assert.equal(v.backend_errors,0);assert.equal(v.safety_paused_trades,0);assert.deepEqual(v.funding_preparations,[]);assert.deepEqual(v.refund_preparations,[]);}
 assert.equal(g.methods.filter(m=>m==='sendrawtransaction').length,g.received_after_recovery);
 assert(!g.methods.some(m=>['estimatesmartfee','signrawtransactionwithkey','signrawtransactionwithwallet','walletprocesspsbt'].includes(m)));
 const signed=p.signed_events.map(e=>e.event),accept=signed.find(e=>e.message_type==='ACCEPT'),terms=accept.payload.settlement;
 assert.equal(terms.trade_id,p.trade_id);assert.equal(digest('Purity/Settlement/v1',terms),accept.payload.agreement_id);
 for(const event of signed){const {event_id,signature,...body}=event;assert.equal(digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body),event_id);assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(body.author_pubkey,'hex')));}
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
 assert.deepEqual(Object.keys(fundings).sort(),p.leg==='first'?['first']:['first','second']);
 assert.deepEqual(p.observed_fundings[p.leg].transaction,p.funding_transaction);assert.equal(p.observed_fundings[p.leg].block,p.funding_block);
 const parent=p.funding_transaction,refund=p.confirmed_transaction;assert.equal(parent.txid,p.funding_txid);assert.equal(parent.hex,p.funding_raw);assert.equal(refund.txid,p.refund_txid);
 assert(parent.confirmations>=1);const height=paths[p.chain].indexOf(refund.blockhash);assert(height>fundings[p.leg].height);
 assert.equal(refund.confirmations,p.chains[p.chain].tip.blocks-height+1);
 assert(block(p.refund_block,refund.blockhash).some(t=>t.txid===refund.txid&&t.raw.toString('hex')===refund.hex));
 const tip=p.dispatch_tip;assert.equal(tip.chain,'regtest');assert(Number.isSafeInteger(tip.blocks)&&tip.blocks>=fundings[p.leg].height&&tip.blocks<height);
 assert.equal(tip.bestblockhash,paths[p.chain][tip.blocks]);assert.equal(BigInt('0x'+tip.chainwork),BigInt(tip.blocks+1)*2n);
 const times=p.chains[p.chain].headers.slice(tip.blocks-10,tip.blocks+1).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
 assert.equal(tip.mediantime,times[5]);const term=terms[p.leg];assert(BigInt(tip.mediantime)>BigInt(term.refund_locktime));
 const input=p.input_transaction,inputTx=block(p.input_block,input.blockhash).find(t=>t.txid===input.txid);assert(inputTx);assert.equal(paths[p.chain].indexOf(input.blockhash),1);
 const other=p.chain==='bitcoin'?'purity':'bitcoin';assert(p.chains[other].tip.blocks>=101);assert.notEqual(block(p.opposite_root_block,paths[other][1])[0].txid,input.txid);
 const vout=parent.vin[0].vout,prevOutput=inputTx.outputs[vout],prev={txid:input.txid,vout:String(vout),amount_sat:prevOutput.value.readBigUInt64LE().toString(),script_pubkey:prevOutput.script.toString('hex')};
 verifyFunding({frozen_funding:{raw_hex:parent.hex,txid:parent.txid,prevouts:[prev]},funding_released:false,pending_funds:0,funding_input_locators:{funding_txid:parent.txid}},BigInt(terms[p.leg].amount),htlcScript(terms[p.leg],terms.secret_hash),{feeCap:BigInt(terms[p.leg].fee_cap),fixedFee:1000n});
 const bytes=Buffer.from(refund.hex,'hex');let offset=0;
 const read=n=>{assert(offset+n<=bytes.length);const b=bytes.subarray(offset,offset+n);offset+=n;return b;};
 const count=()=>{const n=read(1)[0];assert(n<253);return n;};
 const version=read(4);assert.equal(version.readUInt32LE(),2);assert.equal(count(),0);assert.equal(count(),1);assert.equal(count(),1);
 const outpoint=read(36);assert.equal(`${Buffer.from(outpoint.subarray(0,32)).reverse().toString('hex')}:${outpoint.readUInt32LE(32)}`,`${p.funding_txid}:0`);
 assert.equal(count(),0);const sequence=read(4);assert.equal(sequence.readUInt32LE(),0xfffffffd);
 assert.equal(count(),1);const amount=read(8),destination=read(count());assert.equal(destination.toString('hex'),term.refund_script);
 assert.equal(count(),3);const signature=read(count());assert.equal(count(),0);const script=read(count());
 assert.equal(script.toString('hex'),htlcScript(term,terms.secret_hash).toString('hex'));
 const lock=read(4);assert.equal(BigInt(lock.readUInt32LE()),BigInt(term.refund_locktime));assert.equal(offset,bytes.length);
 const output=Buffer.concat([amount,field(destination)]),base=Buffer.concat([version,Buffer.from([1]),outpoint,Buffer.from([0]),sequence,Buffer.from([1]),output,lock]);
 assert.equal(Buffer.from(double(base)).reverse().toString('hex'),p.refund_txid);
 const sighash=double(Buffer.concat([version,double(outpoint),double(sequence),outpoint,field(script),u64(term.amount),sequence,double(output),lock,u32(1)]));
 assert.equal(signature.at(-1),1);assert(secp256k1.verify(signature.subarray(0,-1),sighash,Buffer.from(term.refund_pubkey,'hex'),{prehash:false,lowS:true,format:'der'}),'BIP143 refund signature');
 const fee=BigInt(term.amount)-amount.readBigUInt64LE();assert(fee>0n&&fee<=1000n&&fee<=BigInt(term.fee_cap));assert(amount.readBigUInt64LE()>=BigInt(term.min_net_amount));
 assert.equal(fee,BigInt(Math.ceil((base.length*3+bytes.length+73-signature.length)/4)*2));
 if(privateMode) {
  const states=Object.fromEntries(['before_disk','held_disk','waiting_disk','observer_disk','recovered_disk','confirmed_disk'].map(k=>[k,open(g[k],{accept})]));
  const held=states.held_disk;assert.deepEqual(states.waiting_disk,held);assert.deepEqual(states.observer_disk,held);
  const [epoch,rows,actions]=g.held_disk.sealed_rows;assert.deepEqual(g.observer_disk.sealed_rows,[epoch+1,rows,actions]);
  let prior=states.before_disk.state;
  for(const [name,s] of Object.entries(states)) {
   validateFundingObservations(s.state,prior,{...p,funding_leg:p.leg,agreement_id:accept.payload.agreement_id},paths,fundings,terms);prior=s.state;
   validateRefundFenceState(s,held,p,term,fee.toString(),name==='confirmed_disk');
   const c=s.state.refund_attempts[0];assert.equal(c.agreement_id,accept.payload.agreement_id);
  }
  assert(states.confirmed_disk.state.funding_confirmation);assert(states.confirmed_disk.state.htlc_funding_history[p.leg]);
 }
 return {snapshot_decrypts:counts.snapshot_decrypts,event_signature_checks:signed.length,funding_signature_checks:1,refund_signature_checks:1,header_checks:Object.values(paths).reduce((n,p)=>n+p.length,0)};
}
function project(v){if(Array.isArray(v))return v.map(project);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>!['sealed_rows','private_package','secret'].includes(k)).map(([k,x])=>[k,project(x)]));return v;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try {
 const privateMode=process.argv[2]==='--local-input';assert(privateMode||process.argv[2]==='--public-report');const p=JSON.parse(readFileSync(privateMode?0:process.argv[3],'utf8'));reset();const result=verify(p,privateMode);
 const mutations=[v=>v.writer_race.waiting_disk.writer_epoch++,v=>v.writer_race.observer_disk.outbox[0].sent=1,
  v=>v.writer_race.forwarded_before_kill=2,v=>v.writer_race.received_after_recovery++,v=>v.writer_race.first_exit_code=0,
  v=>v.writer_race.all_children_reaped=false,v=>v.writer_race.observer.records.shift(),v=>v.writer_race.methods.push('estimatesmartfee'),
  v=>v.preparation_revoked=false,v=>v.wrong_signing_key_kept=false,v=>v.quotes_after_race++,v=>v.dispatch_tip.mediantime--,v=>v.confirmed_transaction.hex=v.confirmed_transaction.hex.slice(0,-2)+'ff',v=>v.funding_raw=v.funding_raw.slice(0,-2)+'ff'];
 if(p.writer_race.takeover_path==='release')mutations.push(v=>v.writer_race.test_killed_old_agent=true,v=>v.writer_race.released_while_old_agent_alive=false,v=>v.writer_race.old_failure_line='unrelated error');
 const publicCount=mutations.length;
 if(privateMode) {
  for(const change of [s=>s.refund_attempts[0].raw_hex='00',s=>s.refund_attempts[0].fee_sat='1',s=>s.recovery_only=true,
   s=>s.secret_exposure_possible=true,s=>s.refund_confirmed_blocks[p.refund_txid]='ff'.repeat(32),
   s=>s.watch_cursors[p.leg].tip_hash='ff'.repeat(32),s=>s.funding_confirmation.confirmations='99',s=>s.htlc_spend_history[p.leg][0].refund=false,s=>s.settlement_spend_tip_anchor[p.leg].spend_height='1'])mutations.push(v=>reseal(v.writer_race.confirmed_disk,change));
  mutations.push(v=>reseal(v.writer_race.confirmed_disk,a=>a.raw_hex='00','refund:'+p.refund_txid));
 }
 for(const mutate of mutations){const bad=structuredClone(p);mutate(bad);assert.throws(()=>verify(bad,privateMode));}
 const verification={...result,mode:privateMode?'local-private':'public-projection',tamper_rejections:mutations.length,valid_aead_semantic_rejections:mutations.length-publicCount};
 if(privateMode)process.stdout.write(JSON.stringify({...project(p),verification}));else console.log(JSON.stringify({status:'passed',...verification}));
}catch(e){process.stderr.write('refund writer verification rejected '+String(e.stack).split('\n').filter(l=>/^\s+at /.test(l)).join('\n')+'\n');process.exitCode=1;}

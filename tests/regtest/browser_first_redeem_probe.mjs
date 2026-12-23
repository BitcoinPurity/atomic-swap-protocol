import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {prepareParticipantRedeem,dispatchParticipantRedeem,validateParticipantRedeemHistory} from '../../web/dist/participant-redeem.js';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture=JSON.parse(await readFile(process.argv[2],'utf8')),c=fixture.first_redeem_case,[first,second]=c.candidates,context=JSON.stringify(first.context),actor=first.context.order.author_pubkey,terms=first.context.accept.payload.settlement;
const metaControl=new wasm.BrowserSwapState(context,actor),meta=JSON.parse(metaControl.snapshot());metaControl.free();
let saved={trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:context,local_author_pubkey:actor,local_secret:{secret_hash:terms.secret_hash,secret_hex:'07'.repeat(32)}},runtime:{},outbox:[]},revision=0,granted=false,uploads=0;
const writer={epoch:'1',check:()=>{},read:async()=>({revision:String(revision),snapshot:structuredClone(saved)}),commit:async(expected,next)=>{assert.equal(expected,String(revision));saved=structuredClone(next);return String(++revision);}};
const fetcher=async(url,options)=>{
 const q=JSON.parse(options.body);
 if(['funding_preflight','broadcast'].includes(q.op)){
  assert.equal(granted,true);assert(saved.private_material.first_redeem_attempt_1);assert.equal(saved.state.secret_exposure_possible,true);assert.equal(q.raw,saved.private_material.queued_first_redeem.record.signed_tx_hex);uploads++;
 }
 return fetch(url,{...options,headers:{...options.headers,origin:'http://127.0.0.1:18080'}});
};
const readers=Object.fromEntries(['first','second'].map(name=>[name,new BrowserChainBackend(fixture.chains.find(chain=>chain.config.expected_profile_id===terms[name].chain_profile).config,wasm,fetcher)]));
const own=fixture.chains.find(chain=>chain.config.expected_profile_id===terms.first.chain_profile).review_input,locator={root_height:'2',root_vout:'0',outpoint_txid:own.txid,outpoint_vout:'0',steps:[]};
const request={first_notice:null,funding:first.request,candidate:{signed_tx_hex:first.core.signed_tx_hex,change_pubkey:first.change_pubkey},policy:{max_own_amount:terms.first.amount,min_root_depth:'2',min_first_confirmations:'1',min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'120',min_refund_headroom_seconds:'600'}};
const fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false},policy={first_fee:fees,second_fee:fees,first_node_version:String(fixture.chains.find(chain=>chain.config.expected_profile_id===terms.first.chain_profile).version),second_node_version:String(fixture.chains.find(chain=>chain.config.expected_profile_id===terms.second.chain_profile).version),require_full_rbf:false};
const stop=new AbortController(),watcher=new BrowserSwapWatcher(writer,context,actor,wasm,readers,{interval_ms:1});let round=0,heights,outcome;
const control=async action=>{const response=await fetch(c.control,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(action)});assert.equal(response.status,200);return response.json();};
await watcher.run(async()=>{
 if(++round===1){
  console.error('stage: READY and first funding freeze');
  await watcher.queueLocalReady(JSON.stringify(first.request.initiator_ready));await watcher.recordPeerReady(JSON.stringify(first.request.participant_ready));await watcher.freezeFunding(JSON.stringify(request),[locator]);console.error('stage: both fixture fundings');heights=await control({action:'fund'});return;
 }
 const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(first.context.order),JSON.stringify(first.context.take),JSON.stringify(first.context.accept),JSON.stringify(first.context.asset_limits),String(Math.floor(Date.now()/1000))));
 const firstNotice=second.review_notice,secondNotice=signRiskEvent(firstNotice,b=>{b.author_pubkey=first.context.take.author_pubkey;b.nonce='99'.repeat(32);b.payload.leg='second';b.payload.txid=second.core.txid;b.payload.amount=terms.second.amount;b.payload.script_hash=agreement.second.script_pubkey.slice(4);},2);
 const now=String(Math.floor(Date.now()/1000)),r={min_confirmations:'1',min_chainwork_delta:'1',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'120',require_mempool:false,require_replacement:false};
 const risk={first_notice:firstNotice,second_notice:secondNotice,policy:{first:r,second:{...r},latest_reveal:terms.deadlines.latest_reveal_utc,max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,first_fee_budget:'1000',second_fee_budget:'1000'},utc_lower:now,utc_upper:String(BigInt(now)+2n)},spend={leg:'second',branch:'redeem',funding_txid:second.core.txid,funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:terms.second.min_net_amount};
 console.error('stage: first redeem queue');
 await watcher.queueFirstRedeem(JSON.stringify(risk),JSON.stringify(spend),policy,plan=>{
  for(let n=1;n<=40;n++){const k=new Uint8Array(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===terms.second.redeem_pubkey)return JSON.parse(wasm.sign_swap_spend(context,plan.spend_request_json,plan.template.unsigned_tx_hex,Buffer.from(k).toString('hex'))).signature_hex;}
  throw Error('public fixture signing key unavailable');
 },()=>true);
 const current=String(Math.floor(Date.now()/1000));risk.utc_lower=current;risk.utc_upper=String(BigInt(current)+2n);
 console.error('stage: first redeem dispatch');
 outcome=await watcher.dispatchFirstRedeem(JSON.stringify(risk),policy,approval=>{assert.equal(approval.operation,'BROADCAST_REDEEM');assert(Object.isFrozen(approval.preparation));granted=true;return true;});
 assert.equal(outcome.state,'accepted');assert.equal(saved.runtime.first_redeem_deliveries.length,1);assert.equal(saved.outbox.at(-1).acknowledged,false);assert.equal(saved.state.settled,false);stop.abort();
},stop.signal);
console.error('stage: Core redeem confirmation');
const mempoolFacts={};
if(c.mempool_preimage){
 const participant=first.context.take.author_pubkey,now=String(Math.floor(Date.now()/1000));
 const secondRequest={...request,first_notice:second.review_notice,funding:second.request,candidate:{signed_tx_hex:second.core.signed_tx_hex,change_pubkey:second.change_pubkey},policy:{...request.policy,max_own_amount:terms.second.amount}};
 const firstSpend=htlcObservedSpend(wasm,{context:first.context,candidates:{first:{final:first.core},second:{final:second.core}}},'first','redeem',{sequence:0xfffffffc});
 await control({action:'publish_first_redeem',raw:firstSpend.raw,txid:firstSpend.txid});
 for(const [leg,raw,author,at] of [['first',saved.private_material.frozen_funding.request_json,actor,saved.private_material.frozen_funding.frozen_at_utc],['second',JSON.stringify(secondRequest),participant,now]]){
  let knowledge;const snapshot=await readers[leg].getVerifiedSnapshot();
  const observed=await readers[leg].getMempoolPreimage(snapshot,context,raw,author,at,async record=>{knowledge=structuredClone(record);});
  assert(knowledge);assert.deepEqual(observed,knowledge);assert.equal(knowledge.secret_hex,'07'.repeat(32));assert.equal(knowledge.funds_authorized,false);
  assert.deepEqual(JSON.parse(wasm.validate_browser_mempool_preimage(context,raw,author,at,JSON.stringify(knowledge))),knowledge);
  mempoolFacts[leg]={knowledge_saved:true,history_revalidated:true,mempool_admission:knowledge.mempool_admission,funds_authorized:knowledge.funds_authorized,spending_txid:knowledge.spending_txid,spending_wtxid:knowledge.spending_wtxid,chain_profile:knowledge.chain_profile};
 }
}
let participantResult;
if(c.participant_redeem){
 const participant=first.context.take.author_pubkey,at=first.context.now_utc;
 const secondRequest={...request,first_notice:second.review_notice,funding:second.request,candidate:{signed_tx_hex:second.core.signed_tx_hex,change_pubkey:second.change_pubkey},policy:{...request.policy,max_own_amount:terms.second.amount}},raw=JSON.stringify(secondRequest);
 const sourceReader=readers.second,chain=await sourceReader.getVerifiedSnapshot();let known;
 await sourceReader.getMempoolPreimage(chain,context,raw,participant,at,async fact=>{known=structuredClone(fact);});assert(known);
 const cc=new wasm.BrowserSwapState(context,participant),checkpoint=JSON.parse(cc.snapshot());cc.free();checkpoint.state={...checkpoint.state,ready_sent:true,peer_ready:true,watch_installed:true,funding_released:true};
 const frozen=JSON.parse(wasm.validate_frozen_browser_funding(context,raw,participant,at));
 const recovery={trade_id:checkpoint.trade_id,agreement_id:checkpoint.agreement_id,state:{...checkpoint.state,recovery_only:true},private_material:{signed_context_json:context,local_author_pubkey:participant,frozen_funding:{...frozen,request_json:raw,frozen_at_utc:at},observed_mempool_preimage:known,recovery_origin:{format:'purity-browser-recovery-origin-v1',source_revision:'1',source_epoch:'1',state_digest:'11'.repeat(32)}},runtime:{control:checkpoint,public_mempool_preimage_observed:true,local_ready_json:JSON.stringify(second.request.participant_ready),peer_ready_json:JSON.stringify(second.request.initiator_ready)},outbox:[]};
 let participantRevision=3,attemptBeforeUpload=true;
 const cfg=fixture.chains.find(chain=>chain.config.expected_profile_id===terms.first.chain_profile).config;
 const targetReader=new BrowserChainBackend(cfg,wasm,async(url,options)=>{const q=JSON.parse(options.body);if(['funding_preflight','broadcast'].includes(q.op)){assert.equal(recovery.private_material.participant_redeem_attempts?.length,1);assert.equal(recovery.private_material.participant_redeem_deliveries,undefined);}return fetch(url,{...options,headers:{...options.headers,origin:'http://127.0.0.1:18080'}});});
 const parameters={policy:{min_confirmations:'1',min_chainwork_delta:'1',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_mempool:false,require_replacement:false},clock_uncertainty:'2',allow_refund_race:false,fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:terms.first.min_net_amount};
 console.error('stage: participant first-leg preparation');
 const prepared=await prepareParticipantRedeem(recovery,String(participantRevision),'1',wasm,{backend:targetReader,parameters_json:JSON.stringify(parameters),creation_height:heights.first.height,fee_policy:fees,approve:()=>true,signer:r=>{assert(!JSON.stringify(r).includes('07'.repeat(32)));for(let n=1;n<=40;n++){const k=new Uint8Array(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===r.signing_pubkey)return JSON.parse(wasm.sign_swap_spend(context,r.spend_request_json,r.unsigned_tx_hex,Buffer.from(k).toString('hex'))).signature_hex;}throw Error('public fixture key missing');}},async()=>{});
 await prepared.revalidate();recovery.private_material.participant_redeems=[prepared.candidate];participantRevision++;await validateParticipantRedeemHistory(recovery,wasm,String(participantRevision),'1');
 console.error('stage: participant first-leg dispatch');
 const participantOutcome=await dispatchParticipantRedeem(recovery,String(participantRevision),'1',wasm,{backend:targetReader,fee_policy:fees,max_fee_sat:'1000',approve:()=>true},async()=>{},async(field,value,gate,revalidate)=>{await revalidate();gate();recovery.private_material[field]=[...(recovery.private_material[field]??[]),value];await validateParticipantRedeemHistory(recovery,wasm,String(++participantRevision),'1');});assert.equal(participantOutcome.state,'accepted');
 const participantConfirmed=await control({action:'confirm_participant_redeem',txid:participantOutcome.txid});assert.equal(participantConfirmed.wtxid,prepared.candidate.record.wtxid);
 participantResult={outcome:participantOutcome,confirmed:participantConfirmed,knowledge_saved:true,attempt_before_upload:attemptBeforeUpload,history_revalidated:true,recovery_preserved:recovery.state.recovery_only,outbox_unchanged:recovery.outbox.length===0,settled:recovery.state.settled};
}
const confirmed=await control({action:'confirm_redeem',txid:outcome.txid});assert.equal(confirmed.wtxid,saved.private_material.queued_first_redeem.record.wtxid);
const sent=uploads,cold=new AbortController(),reopened=new BrowserSwapWatcher(writer,context,actor,wasm,readers,{interval_ms:1});
await reopened.run(async status=>{assert.equal(status.recovery_only,true);await assert.rejects(()=>reopened.dispatchFirstRedeem('{}',policy,()=>true));cold.abort();},cold.signal);
assert.equal(uploads,sent);
await writeFile(process.argv[3],JSON.stringify({outcome,confirmed,heights,uploads,...(participantResult?{participant_redeem:participantResult}:{}),...(c.mempool_preimage?{mempool_preimage:mempoolFacts}:{}),no_automatic_resend:true,outbox_unacknowledged:saved.outbox.at(-1).acknowledged===false,settled:saved.state.settled,secret_exposure_possible:saved.state.secret_exposure_possible,configuration:'SELL/maker Initiator',writer:'in-memory Node harness',mainnet_enabled:false},null,2)+'\n');

import {createRequire} from 'node:module';
import {setup} from './browser-funding-fees.mjs';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {mineFundingObservation} from './funding-observation.mjs';
import {recoveryDigest} from './browser-recovery-approval.mjs';
import {hash} from './browser-chain.mjs';
import {cancellationElectrumEnvelope} from './cancellation-review.mjs';
export const cancellationJournalWasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export async function cancellationJournalEnvironment(side='SELL',party='maker'){
 const leg=party==='maker'?'first':'second',p=await setup('CANCEL',side,party,leg),candidate=(await p.run()).candidate,e=p.e,s=structuredClone(p.original);
 s.private_material.funding_fee_candidates=[candidate];s.private_material.funding_fee_termination={format:'purity-browser-funding-fee-termination-v1',candidate_context:candidate.context,reason:candidate.review.termination,terminated_at_utc:candidate.review.reviewed_at_utc};
 s.private_material.recovery_origin={format:'purity-browser-recovery-origin-v1',source_revision:'7',source_epoch:'1',state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',p.original)};
 const control=cancellationJournalWasm.BrowserSwapState.recover(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(s.runtime.control));try{s.runtime.control=JSON.parse(control.snapshot());s.state=s.runtime.control.state;}finally{control.free();}
 s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'FUNDING_TERMINATED',leg:null,round:s.runtime.watch.round,observed_at_utc:e.f.now,tip_hash:null}];
 const mined=mineFundingObservation(e.f,leg,{funding:false,spend:{raw:candidate.record.signed_tx_hex,txid:candidate.record.txid}}),location={height:mined.height,block_hash:hash(e.f.legs[leg].headers.at(-1))};let saved=s,revision='8';
 const writer={...e.writer,read:async()=>({revision,snapshot:structuredClone(saved)}),commit:async()=>{throw Error('read-only source must not commit');}};
 const parameters={chain:{min_confirmations:'1',min_chainwork_delta:'2',max_recent_reorg_depth:'0',max_age:'30'},max_clock_uncertainty:'0',clock_uncertainty_seconds:'0',recent_reorg_depth:'0'};
 const sources=Object.fromEntries(['first','second'].map(name=>[name,cancellationElectrumEnvelope(e.f.legs[name],e.f.now,candidate.record)]));
 const source=(q,name)=>sources[name](q);
 e.onQuery(source);e.calls.length=0;p.calls.length=0;
 return {e,p,leg,candidate,writer,location,parameters,source,saved:()=>structuredClone(saved),replace:v=>saved=structuredClone(v),revision:v=>revision=v,watcher:()=>new BrowserSwapWatcher(writer,saved.private_material.signed_context_json,saved.private_material.local_author_pubkey,cancellationJournalWasm,e.readers,{clock:()=>e.f.now})};
}
export async function cancellationReorgEnvironment(){
 const e=await cancellationJournalEnvironment(),f=e.e.f,leg=e.leg,current=structuredClone(f.legs[leg]),branch=f.legs[leg];branch.headers.pop();branch.blocks.pop();branch.transactions.pop();branch.tipHeight--;
 mineFundingObservation(f,leg);const old=structuredClone(branch),snapshot=e.saved(),frozen=snapshot.private_material.frozen_funding;
 e.e.onQuery(()=>undefined);
 const tip=await e.e.readers[leg].getVerifiedSnapshot();
 const observation=await e.e.readers[leg].getFundingObservation(tip,snapshot.private_material.signed_context_json,frozen.request_json,snapshot.private_material.local_author_pubkey,frozen.frozen_at_utc,snapshot.runtime.watch.legs[leg].script_pubkey,'1');
 snapshot.private_material.funding_confirmation_1={format:'purity-browser-funding-confirmation-v1',observation};snapshot.runtime.funding_observation=observation;snapshot.runtime.funding_confirmation_lost=false;snapshot.runtime.funding_observation_error=null;e.replace(snapshot);f.legs[leg]=current;
 const currentSource=cancellationElectrumEnvelope(current,f.now,e.candidate.record);
 const source=(q,name)=>name===leg?currentSource(q):e.source(q,name);
 e.e.onQuery(source);e.e.calls.length=0;return {...e,old,source};
}

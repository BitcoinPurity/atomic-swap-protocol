import {setup} from './browser-funding-fees.mjs';
import {electrumEvidence,hash,indexedTransaction,profileId} from './browser-chain.mjs';
import {mineFundingObservation} from './funding-observation.mjs';

export function cancellationElectrumEnvelope(branch,now,candidate,contract){
 const hashes=branch.headers.map(hash);
 const {tip}=electrumEvidence(branch.headers,now,[]).electrum;
 const profile=profileId(branch.profile);
 return q=>{
  let result;
  if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:Number(tip.height),bestblockhash:tip.hash};
  else if(q.expected_tip_hash!==tip.hash)throw Error('unexpected cancellation tip');
  else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:tip.height,positions:q.heights.map(height=>({height,block_hash:hashes[Number(height)]}))};
  else if(q.op==='electrum_transaction'&&q.txid===candidate.txid&&branch.transactions[Number(q.height)-1]?.includes(candidate.signed_tx_hex))
   result={format:'regtest-electrum-transaction-v1',tip,transaction:{txid:candidate.txid,wtxid:candidate.wtxid,tx_hex:candidate.signed_tx_hex,
    location:{status:'confirmed',height:q.height,block_hash:hashes[Number(q.height)],confirmations:String(BigInt(tip.height)-BigInt(q.height)+1n)}}};
  else if(contract&&q.script_pubkey===contract.script_pubkey&&q.op==='electrum_script_history')
   result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:q.script_pubkey,from_height:q.from_height,next_height:String(BigInt(tip.height)+1n),transactions:[]};
  else if(contract&&q.script_pubkey===contract.script_pubkey&&q.op==='electrum_outpoint'&&q.txid===contract.txid&&q.vout==='0')
   result={format:'regtest-electrum-outpoint-v1',tip,script_pubkey:q.script_pubkey,txid:q.txid,vout:q.vout,available:false,funding:null,spender:null};
  else throw Error('unexpected cancellation query '+q.op);
  return {version:'experimental-1',network:'regtest',profile,result};
 };
}

export async function cancellationReviewFixture(side='SELL',initiator='maker',coinbasePadding=0){
 const leg=initiator==='maker'?'first':'second',e=await setup('CANCEL',side,initiator,leg),candidate=(await e.run()).candidate,s=e.original.private_material,frozen=s.frozen_funding,b=e.e.f.legs[leg];
 const mined=mineFundingObservation(e.e.f,leg,{funding:false,spend:{raw:candidate.record.signed_tx_hex,txid:candidate.record.txid},coinbasePadding});
 const request={context_json:s.signed_context_json,local_author_pubkey:s.local_author_pubkey,frozen_request_json:frozen.request_json,frozen_at_utc:frozen.frozen_at_utc,candidate:candidate.record,signatures:candidate.signatures};
 const f={leg,now:e.e.f.now,request,profile:b.profile,branch:b,policy:{chain:{min_confirmations:'1',min_chainwork_delta:'2',max_recent_reorg_depth:'0',max_age:'30'},max_clock_uncertainty:'0',clock_uncertainty_seconds:'0',recent_reorg_depth:'0'}};
 setCancellationPosition(f,mined.height);
 return f;
}

function setCancellationPosition(f,height){
 f.evidence=electrumEvidence(f.branch.headers,f.now,[Number(height)]);
 f.inclusion={height,report:{format:'regtest-electrum-transaction-v1',tip:f.evidence.electrum.tip,
  transaction:indexedTransaction(f.evidence,height,f.request.candidate.signed_tx_hex,f.request.candidate.txid)}};
}

export function cancellationHistoryInputs(f){
 const {tip,transaction}=f.inclusion.report;
 const point={tip_hash:tip.hash,tip_height:tip.height,tip_chainwork:tip.chainwork,observed_at_utc:f.evidence.observed_at_utc};
 return {history:{anchors:[{spending_txid:transaction.txid,spending_block:transaction.location.block_hash,
  spending_height:f.inclusion.height,tip:point}],prior_tip:null,prior_tips:[],prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'},
  proofs:[structuredClone(f.evidence)]};
}

export function forkCancellationHistory(f,removed){
 const b=f.branch,height=f.inclusion.height;
 const mine=timestamp=>mineFundingObservation({legs:{[f.leg]:b},candidates:{[f.leg]:{final:f.request.candidate}}},f.leg,{funding:false,timestamp});
 for(let i=0;i<removed;i++)mine();
 setCancellationPosition(f,height);
 const historical=cancellationHistoryInputs(f);
 b.headers.splice(-removed);b.blocks.splice(-removed);b.transactions.splice(-removed);b.tipHeight-=removed;
 for(let i=0;i<removed;i++)mine(Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)+601);
 setCancellationPosition(f,height);
 return {...historical,proofs:[structuredClone(f.evidence)]};
}

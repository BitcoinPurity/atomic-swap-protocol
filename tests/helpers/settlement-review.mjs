import {fundingReviewFixture} from './funding-review.mjs';
import {fundingElectrumProof,mineFundingObservation} from './funding-observation.mjs';
import {htlcObservedSpend} from './htlc-observation.mjs';
import {matureRefund} from './refund-review.mjs';
import {firstRevealInputs} from './first-reveal.mjs';
import {electrumEvidence,hash} from './browser-chain.mjs';

export function settlementFixture(w,side='SELL',party='maker',branches=['redeem','redeem'],options={}){
 const f=fundingReviewFixture(side,party),notices=firstRevealInputs(f).risk;
 const bindings=Object.fromEntries(['first','second'].map(name=>[name,{type:'notice',leg:name,event:notices[name+'_notice']}]));
 const spends={};let now=BigInt(f.now);
 for(const [i,name] of ['first','second'].entries()){
  if(branches[i]==='refund'){matureRefund(f,name,{mature:options.mature!==false});now=now>BigInt(f.now)?now:BigInt(f.now);}
  else mineFundingObservation(f,name);
  spends[name]=htlcObservedSpend(w,f,name,branches[i],options[name]);
  mineFundingObservation(f,name,{funding:false,spend:spends[name]});
 }
 f.now=String(now);
 return {f,bindings,spends,actor:f.context.order.author_pubkey};
}
export function settlementLegProof(w,c,name){
 return fundingElectrumProof(w,c.f,name);
}
export function settlementHistoryProofs(c,history){
 const proofs={};
 for(const name of ['first','second']){
  const b=c.f.legs[name],records=history[name];
  const heights=[...records.anchors.map(anchor=>anchor.tip),...(records.prior_tips??[]),
   ...(records.prior_tip?[records.prior_tip]:[])].map(tip=>Number(tip.tip_height));
  proofs[name]=[electrumEvidence(b.headers,c.f.now,heights)];
 }
 return proofs;
}
export function settlementHistoryInputs(c){
 const history={};
 for(const name of ['first','second']){
  const b=c.f.legs[name],tip=electrumEvidence(b.headers,c.f.now,[]).electrum.tip;
  const height=b.transactions.findIndex(txs=>txs.includes(c.spends[name].raw))+1;
  const anchor={spending_txid:c.spends[name].txid,spending_block:hash(b.headers[height]),spending_height:String(height),
   tip:{tip_hash:tip.hash,tip_height:tip.height,tip_chainwork:tip.chainwork,observed_at_utc:c.f.now}};
  history[name]={anchors:[anchor],prior_tip:null,prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'};
 }
 return {history,proofs:settlementHistoryProofs(c,history)};
}

import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {fundingReviewFixture,newReview,fundingInputProof} from './funding-review.mjs';
import {fundingOutpointArguments,mineFundingObservation} from './funding-observation.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function firstRevealFixture(side='SELL',initiator='maker'){
  const f=fundingReviewFixture(side,initiator),context=JSON.stringify(f.context),actor=f.actor('first'),control=new wasm.BrowserSwapState(context,actor),review=newReview(wasm,f,'first');
  const {built,final,...request}=f.candidates.first;
  let frozen;
  try{review.add_electrum_input(JSON.stringify(fundingInputProof(f,'first')),f.now);control.record_ready_pair(JSON.stringify(request.funding.initiator_ready),JSON.stringify(request.funding.participant_ready),true,f.now);frozen=JSON.parse(control.freeze_funding(review,f.now));}finally{review.free();}
  mineFundingObservation(f,'first');mineFundingObservation(f,'second');
  const inputs=firstRevealInputs(f);
  return {...inputs,f,context,actor,control,frozen,request:JSON.stringify(request),now:f.now,scans:()=>['first','second'].map(name=>wasm.BrowserOutpointScan.from_electrum_unspent(...fundingOutpointArguments(wasm,f,name)))};
}
export function firstRevealInputs(f){
  const context=JSON.stringify(f.context),initiator=f.context.accept.payload.settlement.initiator_party,first=f.candidates.second.first_notice,second=signRiskEvent(first,b=>{b.author_pubkey=f.actor('second');b.nonce='99'.repeat(32);b.payload.leg='second';b.payload.txid=f.candidates.second.final.txid;b.payload.amount=f.context.accept.payload.settlement.second.amount;
    b.payload.script_hash=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.now)).second.script_pubkey.slice(4);
  },initiator==='maker'?2:1);
  const r={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_mempool:false,require_replacement:false};
  const terms=f.context.accept.payload.settlement,risk={first_notice:first,second_notice:second,policy:{first:{...r},second:{...r},latest_reveal:terms.deadlines.latest_reveal_utc,max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,first_fee_budget:'1000',second_fee_budget:'1000'},utc_lower:f.now,utc_upper:String(BigInt(f.now)+2n)};
  const spend={leg:'second',branch:'redeem',funding_txid:f.candidates.second.final.txid,funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'};
  return {risk,spend,sign:plan=>{
    for(let n=1;n<=40;n++){const k=new Uint8Array(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===terms.second.redeem_pubkey)return JSON.parse(wasm.sign_swap_spend(context,JSON.stringify(spend),plan.template.unsigned_tx_hex,Buffer.from(k).toString('hex'))).signature_hex;}
    throw Error('public fixture signing key unavailable');
  }};
}

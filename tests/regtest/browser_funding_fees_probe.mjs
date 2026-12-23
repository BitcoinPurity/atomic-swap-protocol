import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const [mode,source,output]=process.argv.slice(2),input=JSON.parse(readFileSync(source));
if(mode==='prepare'){
 const plans=[];
 for(const c of input.funding_candidates){
  const terms=c.context.accept.payload.settlement,maker=(c.leg==='first')===(terms.initiator_party==='maker'),actor=terms[maker?'maker_pubkey':'taker_pubkey'];
  const request={funding:c.request,candidate:{signed_tx_hex:c.core.signed_tx_hex,change_pubkey:c.change_pubkey},policy:{max_own_amount:'100000000',min_root_depth:'2',min_first_confirmations:'1',min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'120',min_refund_headroom_seconds:'600'},first_notice:c.leg==='second'?c.review_notice:null};
  for(const parameters of [{kind:'CANCEL',fee_sat:'5000',fee_cap:'10000',min_fee_increment_sat:'1000',return_script:c.request.inputs[0].script_pubkey},{kind:'CPFP',fee_sat:'2000',fee_cap:'10000',min_net_amount:'546'}]){
   const args=[JSON.stringify(c.context),JSON.stringify(request),actor,c.context.now_utc,JSON.stringify(parameters)],template=JSON.parse(wasm.build_browser_funding_fee(...args));
   plans.push({side:c.side,initiator:c.initiator,leg:c.leg,kind:parameters.kind,args,template});
  }
 }
 writeFileSync(output,JSON.stringify(plans,null,2)+'\n');
}else if(mode==='finalize'){
 const results=input.map(p=>{
  const candidate=JSON.parse(wasm.finalize_browser_funding_fee(...p.args,p.template.unsigned_tx_hex,JSON.stringify(p.signatures)));
  assert.equal(candidate.signed_tx_hex,p.core_signed_hex);assert.equal(candidate.txid,p.core_txid);assert.equal(candidate.wtxid,p.core_wtxid);
  assert.equal(candidate.vsize,p.core_vsize);assert.equal(candidate.fee_sat,p.template.fee_sat);
  for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])assert.equal(candidate[flag],false);
  return {...p,candidate};
 });
 writeFileSync(output,JSON.stringify(results,null,2)+'\n');
}else throw Error('unknown fee probe mode');

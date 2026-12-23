import {createHash} from 'node:crypto';
import {signetFundingFixture} from './signet-funding-fixture.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
const json=JSON.stringify,seed=new Uint8Array(32).fill(7);
export function signetContractFixture(w,side='SELL',reverse=false,anchor=1792403999){
 const now=String(anchor+1),f=signetFundingFixture(true,side,reverse,anchor),wallet=JSON.parse(w.derive_browser_signet_wallet_public(seed));
 f.bindings={};
 for(const leg of ['first','second']){
  const terms=f.context.accept.payload.settlement[leg],chain=terms.chain_profile===f.identities.profiles.bitcoin.id?'bitcoin':'purity',owner=wallet[chain];
  const request={leg,inputs:[{txid:'42'.repeat(32),vout:'1',amount:String(BigInt(terms.amount)+101000n),script_pubkey:owner.script_pubkey}],change_script:owner.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',initiator_ready:f.initiator_ready,participant_ready:f.participant_ready};
  const built=JSON.parse(w.build_signet_funding_template(chain,json(f.context),json(request),owner.pubkey));
  const signed=JSON.parse(w.sign_signet_funding_template(seed,chain,json(f.context),json(request),built.unsigned_tx_hex));
  const script='0020'+createHash('sha256').update(Buffer.from(w.htlc_script(f.context.accept.payload.settlement.secret_hash,terms.redeem_pubkey,terms.refund_pubkey,Number(terms.refund_locktime)),'hex')).digest('hex');
  const actor=leg==='first'?f.initiator_ready.author_pubkey:f.participant_ready.author_pubkey;
  const event=signRiskEvent(f.first_notice,b=>{b.author_pubkey=actor;Object.assign(b.payload,{leg,txid:signed.txid,vout:'0',amount:terms.amount,script_hash:script.slice(4),ready_events:[f.initiator_ready,f.participant_ready]});},actor===f.context.order.author_pubkey?1:2);
  f.bindings[leg]={chain,actor,signed,script,notice:{type:'notice',leg,event},frozen:{type:'frozen',request_json:json(request),wallet_pubkey:owner.pubkey,signed_tx_hex:signed.signed_tx_hex,frozen_at_utc:now}};
 }
 return f;
}

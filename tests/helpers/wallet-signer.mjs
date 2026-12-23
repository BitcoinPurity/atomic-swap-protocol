import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {fundingReviewFixture} from './funding-review.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const tagged=(tag,data)=>{const t=createHash('sha256').update(tag).digest();return createHash('sha256').update(Buffer.concat([t,t,data])).digest('hex');};
export function signerCase(side='SELL',initiator='maker'){
 const f=fundingReviewFixture(side,initiator),c=structuredClone(f.context),profiles=Object.fromEntries(Object.values(f.legs).map(b=>[b.profile.chain,b.profile]));
 const secretHash=c.accept.payload.settlement.secret_hash,parties={};
 for(const [name,scalar,seed,nonce] of [['maker',1,'11'.repeat(32),'ab'.repeat(32)],['taker',2,'12'.repeat(32),'cd'.repeat(32)]]){
  const role=name===initiator?'Initiator':'Participant',material={format:'purity-wallet-signer-material-v1',identity_key_hex:'00'.repeat(31)+scalar.toString(16).padStart(2,'0'),role,secret_hash:role==='Initiator'?secretHash:null};
  const pub=JSON.parse(w.derive_wallet_signer_public(seed,nonce,JSON.stringify(material)));parties[name]={seed,nonce,material,pub,scalar};
 }
 const asset=id=>Object.entries(profiles).find(([,p])=>tagged('Purity/ChainProfile/v1',Buffer.from(canonicalize(p)))===id)[0];
 c.take=signRiskEvent(c.take,body=>{for(const k of body.payload.keysets){const p=parties.taker.pub[asset(k.chain_profile)];k.redeem_pubkey=p.redeem_pubkey;k.refund_pubkey=p.refund_pubkey;}for(const d of body.payload.destinations){const p=parties.taker.pub[asset(d.chain_profile)];d.payout_script=p.script_pubkey;d.refund_script=p.script_pubkey;}},2);
 const terms=c.accept.payload.settlement;terms.take_id=c.take.event_id;terms.trade_id=tagged('Purity/Trade/v1',Buffer.from(c.order.event_id+c.take.event_id+c.accept.nonce,'hex'));
 for(const leg of ['first','second']){const a=asset(terms[leg].chain_profile),i=parties[initiator].pub[a],p=parties[initiator==='maker'?'taker':'maker'].pub[a];const refund=leg==='first'?i:p,redeem=leg==='first'?p:i;Object.assign(terms[leg],{redeem_pubkey:redeem.redeem_pubkey,refund_pubkey:refund.refund_pubkey,payout_script:redeem.script_pubkey,refund_script:refund.script_pubkey});}
 c.accept=signRiskEvent(c.accept,body=>{body.payload.take_id=c.take.event_id;body.payload.trade_id=terms.trade_id;body.payload.settlement=terms;body.payload.agreement_id=tagged('Purity/Settlement/v1',Buffer.from(canonicalize(terms)));},1);
 const readies=[];for(const key of ['initiator_ready','participant_ready']){const e=f.candidates.first.funding[key],actor=e.payload.sender_role==='Initiator'?initiator:(initiator==='maker'?'taker':'maker');readies.push(signRiskEvent(e,body=>{body.payload.trade_id=terms.trade_id;body.payload.agreement_id=c.accept.payload.agreement_id;},parties[actor].scalar));}
 const cases={};for(const name of ['maker','taker']){const p=parties[name],leg=p.material.role==='Initiator'?'first':'second',a=asset(terms[leg].chain_profile),request=structuredClone(f.candidates[leg].funding);request.inputs.forEach(i=>i.script_pubkey=p.pub[a].script_pubkey);request.change_script=p.pub[a].script_pubkey;request.initiator_ready=readies[0];request.participant_ready=readies[1];const built=JSON.parse(w.build_swap_funding(JSON.stringify(c),JSON.stringify(request)));cases[name]={...p,leg,asset:a,request,built};}
 return {context:c,profiles,cases};
}

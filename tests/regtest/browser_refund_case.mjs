import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {finalizeLiveFunding} from '../helpers/live-funding.mjs';
import {refundRequest} from '../helpers/refund-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),[mode,input,output]=process.argv.slice(2),c=JSON.parse(readFileSync(input));
if(mode==='prepare'){
  const dir=mkdtempSync(join(dirname(output),'public-transcript-'));
  for(const chain of c.chains)writeFileSync(join(dir,chain.chain+'.json'),chain.config.profile_json);
  const r=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...process.env,PURITY_VECTOR_OUTPUT_DIR:dir,PURITY_REGTEST_PROFILE_DIR:dir,PURITY_REGTEST_ANCHOR_UTC:c.anchor_utc,PURITY_REGTEST_BUY_ORDER:c.side==='BUY'?'1':'0',PURITY_REGTEST_REVERSE_LEGS:c.initiator==='taker'?'1':'0'},encoding:'utf8'});assert.equal(r.status,0,'generate public refund transcript');
  const events=JSON.parse(readFileSync(join(dir,'events.json'))).map(x=>x.event),event=t=>events.find(e=>e.message_type===t),order=event('ORDER'),take=event('TAKE'),accept=event('ACCEPT'),context=order.payload.context;
  c.context={order,take,accept,now_utc:String(BigInt(c.anchor_utc)+1n),asset_limits:{...Object.fromEntries(['base_asset_profile','quote_asset_profile','base_chain_profile','quote_chain_profile'].map(k=>[k,context[k]])),base_decimals:'8',quote_decimals:'8',base_max_money:'2100000000000000',quote_max_money:'2100000000000000',base_dust:'546',quote_dust:'546'}};
  c.candidates=['first','second'].map(leg=>{
    const target=c.chains.find(chain=>chain.config.expected_profile_id===accept.payload.settlement[leg].chain_profile).input;
    const request={leg,inputs:[{txid:target.txid,vout:'0',amount:target.amount_sat,script_pubkey:target.script_pubkey}],change_script:target.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',initiator_ready:events.find(e=>e.message_type==='READY'&&e.payload.sender_role==='Initiator'),participant_ready:events.find(e=>e.message_type==='READY'&&e.payload.sender_role==='Participant')};
    return {context:c.context,side:c.side,initiator:c.initiator,leg,request,built:JSON.parse(wasm.build_swap_funding(JSON.stringify(c.context),JSON.stringify(request)))};
  });
  const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(order),JSON.stringify(take),JSON.stringify(accept),JSON.stringify(c.context.asset_limits),c.context.now_utc));
  c.first_notice=signRiskEvent(event('FUNDING_NOTICE'),body=>{body.payload.txid=c.candidates[0].built.txid;body.payload.script_hash=agreement.first.script_pubkey.slice(4);},c.initiator==='maker'?1:2);
}else if(mode==='finalize'){
  const f={context:c.context,candidates:Object.fromEntries(c.candidates.map(candidate=>[candidate.leg,{final:finalizeLiveFunding(candidate,wasm).final}]))},candidate=c.candidates.find(x=>x.leg===c.leg),terms=c.context.accept.payload.settlement;
  if(c.managed_recovery_enabled){
    const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(c.context.order),JSON.stringify(c.context.take),JSON.stringify(c.context.accept),JSON.stringify(c.context.asset_limits),c.context.now_utc));
    c.second_notice=signRiskEvent(c.first_notice,body=>{body.author_pubkey=c.initiator==='maker'?c.context.take.author_pubkey:c.context.order.author_pubkey;body.nonce='99'.repeat(32);body.payload.leg='second';body.payload.txid=f.candidates.second.final.txid;body.payload.amount=terms.second.amount;body.payload.script_hash=agreement.second.script_pubkey.slice(4);},c.initiator==='maker'?2:1);
    c.peer_notice=c.leg==='first'?c.second_notice:c.first_notice;
  }
  c.expected_funding=f.candidates[c.leg].final;c.refund=refundRequest(f,c.leg,{fee_sat:c.replacement_enabled?'500':'1000'});if(c.replacement_enabled)c.replacement=refundRequest(f,c.leg);
  const author=c.leg==='first'?c.initiator:(c.initiator==='maker'?'taker':'maker');c.actor=author==='maker'?c.context.order.author_pubkey:c.context.take.author_pubkey;
  c.request={funding:candidate.request,candidate:{signed_tx_hex:c.expected_funding.signed_tx_hex,change_pubkey:candidate.change_pubkey},policy:{max_own_amount:'100000000',min_root_depth:'2',min_first_confirmations:'1',min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'120',min_refund_headroom_seconds:'600'},first_notice:c.leg==='second'?c.first_notice:null};
  const own=c.chains.find(x=>x.config.expected_profile_id===terms[c.leg].chain_profile);
  c.input_locators=[{root_height:own.input.height,root_vout:'0',outpoint_txid:own.input.txid,outpoint_vout:'0',steps:[]}];c.request_json=JSON.stringify(c.request);
}else throw Error('unknown refund fixture mode');
writeFileSync(output,JSON.stringify(c,null,2)+'\n');

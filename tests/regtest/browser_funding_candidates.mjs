import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {finalizeLiveFunding} from '../helpers/live-funding.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const [mode,manifest,output]=process.argv.slice(2),fixture=JSON.parse(readFileSync(manifest)),results=[];
if(mode==='prepare'||mode==='review-prepare'||mode==='fee-prepare') {
  const reviewing=mode==='review-prepare',anchor=String(Math.floor(Date.now()/1000)-(reviewing?10:0));
  const reviewSide=process.env.PURITY_LIVE_REVIEW_SIDE??'SELL',reviewInitiator=process.env.PURITY_LIVE_REVIEW_INITIATOR??'maker';
  assert(['BUY','SELL'].includes(reviewSide)&&['maker','taker'].includes(reviewInitiator),'explicit live review configuration');
  for(const side of reviewing?[reviewSide]:['SELL','BUY'])for(const initiator of reviewing?[reviewInitiator]:['maker','taker']) {
    const directory=mkdtempSync(join(dirname(output),`funding-${side}-${initiator}-`));
    for(const chain of fixture.chains)writeFileSync(join(directory,`${chain.chain}.json`),chain.config.profile_json);
    const generated=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...process.env,PURITY_VECTOR_OUTPUT_DIR:directory,
      PURITY_REGTEST_PROFILE_DIR:directory,PURITY_REGTEST_ANCHOR_UTC:anchor,
      PURITY_REGTEST_BUY_ORDER:side==='BUY'?'1':'0',PURITY_REGTEST_REVERSE_LEGS:initiator==='taker'?'1':'0'},encoding:'utf8'});
    assert.equal(generated.status,0,'public live funding transcript generation');
    const events=JSON.parse(readFileSync(join(directory,'events.json'))).map(v=>v.event),event=type=>events.find(e=>e.message_type===type);
    const order=event('ORDER'),take=event('TAKE'),accept=event('ACCEPT'),c=order.payload.context;
    const context={order,take,accept,now_utc:String(BigInt(anchor)+1n),asset_limits:{...Object.fromEntries(['base_asset_profile','quote_asset_profile','base_chain_profile','quote_chain_profile'].map(k=>[k,c[k]])),
      base_decimals:'8',quote_decimals:'8',base_max_money:'2100000000000000',quote_max_money:'2100000000000000',base_dust:'546',quote_dust:'546'}};
    for(const leg of ['first','second']) {
      const chain=fixture.chains.find(c=>c.config.expected_profile_id===accept.payload.settlement[leg].chain_profile),target=reviewing?chain.review_input:chain.descendant;
      const request={leg,inputs:[{txid:target.txid,vout:'0',amount:target.amount_sat,script_pubkey:target.script_pubkey}],
        change_script:target.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',
        initiator_ready:events.find(e=>e.message_type==='READY'&&e.payload.sender_role==='Initiator'),
        participant_ready:events.find(e=>e.message_type==='READY'&&e.payload.sender_role==='Participant')};
      const built=JSON.parse(wasm.build_swap_funding(JSON.stringify(context),JSON.stringify(request)));
      results.push({side,initiator,leg,context,request,built});
    }
    if(reviewing||mode==='fee-prepare'){const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(order),JSON.stringify(take),JSON.stringify(accept),JSON.stringify(context.asset_limits),context.now_utc));
      results.at(-1).review_notice=signRiskEvent(event('FUNDING_NOTICE'),body=>{body.payload.txid=results.at(-2).built.txid;body.payload.script_hash=agreement.first.script_pubkey.slice(4);},initiator==='maker'?1:2);
    }
  }
} else if(mode==='verify') {
  for(const candidate of fixture.funding_candidates)results.push(finalizeLiveFunding(candidate,wasm));
} else throw Error('unknown funding fixture mode');
writeFileSync(output,JSON.stringify(results,null,2)+'\n');

import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {environment as fundingEnvironment} from './browser-funding-runtime.mjs';
import {recoveryIndex} from './recovery-index.mjs';
import {refundRequest} from './refund-review.mjs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export const feePolicy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};

export function environment(side='SELL',role='maker',leg='first'){
  const e=fundingEnvironment(side,role,leg);
  let rate=null,reply=null,hook=()=>{};
  const sent=[];
  e.onQuery(async(q,name)=>{
    await hook(q,name);
    if(q.op==='electrum_fee'){
      const envelope=recoveryIndex(wasm,e.f.legs[name],e.f.now,[],q);
      envelope.result.estimate=rate===null?null:{blocks:q.blocks,sat_per_kvb:rate};
      return envelope;
    }
    if(q.op==='electrum_refund_broadcast'||q.op==='electrum_funding_broadcast'){
      const refund=q.op==='electrum_refund_broadcast';
      const expected=refund?refundRequest(e.f,leg).expected:e.f.candidates[leg].final;
      assert.equal(q.txid,expected.txid);
      assert.equal(q.raw,refund?expected.raw:expected.signed_tx_hex);
      e.broadcasts.push(q);sent.push({name,q,snapshot:e.saved()});
      if(refund&&reply instanceof Error)throw reply;
      return {version:'experimental-1',profile:e.f.context.accept.payload.settlement[name].chain_profile,network:'regtest',
        result:refund&&reply?{txid:q.txid,...reply}:{state:'accepted',txid:q.txid}};
    }
  });
  return {...e,sent,rate:v=>rate=v,reply:v=>reply=v,onRead:h=>hook=h};
}

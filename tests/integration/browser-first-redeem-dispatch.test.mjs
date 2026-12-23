import test from 'node:test';
import assert from 'node:assert/strict';
import {setup} from '../helpers/browser-first-redeem-runtime.mjs';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {createRequire} from 'node:module';
import {hash,profileId} from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof BrowserSwapWatcher.prototype.dispatchFirstRedeem,'function','fresh approved first-redeem dispatch is required'));
test('first reveal on configured Electrum keeps the private preimage local until the approved broadcast',async()=>{
  const x=setup(),stop=new AbortController(),calls=[];let round=0,uploads=0,granted=false;
  await x.w.run(async()=>{
    if(++round===1){
      await x.stage();
      x.e.onQuery((q,name)=>{
        calls.push(q.op);
        const branch=x.e.f.legs[name],hashes=branch.headers.map(hash),height=String(branch.tipHeight),funding=x.e.f.candidates[name].final;
        const times=branch.headers.slice(-11).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68));
        const tip={hash:hashes.at(-1),height,mtp:String([...times].sort((a,b)=>a-b)[5]),block_time:String(times.at(-1)),
          chainwork:(BigInt(height)*2n+2n).toString(16).padStart(64,'0'),observed_at_utc:x.e.f.now};
        let result;
        if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:branch.tipHeight,bestblockhash:tip.hash};
        else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:height,positions:q.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};
        else if(q.op==='electrum_script_history')result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:q.script_pubkey,from_height:q.from_height,
          next_height:String(BigInt(height)+1n),transactions:[{txid:funding.txid,height,block_hash:tip.hash,tx_hex:funding.signed_tx_hex}]};
        else if(q.op==='electrum_outpoint'){
          assert.deepEqual([q.txid,q.vout],[funding.txid,'0']);
          result={format:'regtest-electrum-outpoint-v1',tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,available:true,
            funding:{txid:funding.txid,wtxid:funding.wtxid,tx_hex:funding.signed_tx_hex,location:{status:'confirmed',height,block_hash:tip.hash,confirmations:'1'}},
            spender:null,spend_parent_mtp:null};
        }else if(q.op==='electrum_fee')result={format:'regtest-electrum-fee-v1',tip,requested_blocks:q.blocks,estimate:{blocks:q.blocks,sat_per_kvb:'1000'}};
        else if(q.op==='electrum_redeem_broadcast'){
          const saved=x.e.saved();assert(granted);assert.equal(name,'second');assert(saved.private_material.first_redeem_attempt_1);
          assert.equal(q.raw,saved.private_material.queued_first_redeem.record.signed_tx_hex);uploads++;
          result={state:'unknown',txid:q.txid};
        }else assert.fail(`unexpected ${q.op}`);
        if(q.op!=='electrum_redeem_broadcast')assert.equal(q.raw,undefined);
        return {version:'experimental-1',network:'regtest',profile:profileId(branch.profile),result};
      });
      return;
    }
    await x.queue();
    assert.equal(uploads,0);
    await assert.rejects(()=>x.dispatch(()=>false),/approval declined/);
    assert.equal(uploads,0);
    const result=await x.dispatch(()=>{granted=true;return true;});
    assert.equal(result.state,'unknown');
    const saved=await x.e.writer.read();
    assert.equal(saved.snapshot.private_material.first_reveal_exposure.initial_outpoints.first.source,'electrum_outpoint_hint');
    const history=JSON.parse(wasm.validate_browser_first_reveal_history(JSON.stringify(saved.snapshot),saved.revision,x.e.writer.epoch));
    assert.equal(history.attempt_count,'1');
    await assert.rejects(()=>x.dispatch(()=>assert.fail('duplicate approval')),/already attempted/);
    assert.equal(uploads,1);
    assert(!calls.some(op=>['block','header','funding_preflight','broadcast'].includes(op)));
    stop.abort();
  },stop.signal);
});
test('all four configurations dispatch only exact queued redeem after fresh grant and durable attempt',async()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const outcome of ['accepted','rejected','unknown']){
  const x=setup(side,role),stop=new AbortController();let round=0;
  await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();x.mode(outcome);const id=x.e.saved().private_material.queued_first_redeem.record.txid,result=await x.dispatch();assert.equal(result.state,outcome==='rejected'?'unknown':outcome);assert.equal(result.txid,id);const saved=x.e.saved();assert(saved.private_material.first_redeem_attempt_1);assert.equal(saved.runtime.first_redeem_deliveries.length,1);assert.deepEqual(saved.runtime.first_redeem_deliveries[0].result,result);assert.equal(saved.outbox.at(-1).acknowledged,false);assert.equal(saved.state.settled,false);assert.equal(saved.state.secret_exposure_possible,true);stop.abort();},stop.signal);
  assert.equal(x.e.broadcasts.length,2);assert(x.uploads()>=1);
 }
});
test('deny, malformed consent and unavailable UTXO never upload private witness or persist a send attempt',async()=>{
 for(const mode of ['deny','malformed','unavailable']){
  const x=setup(),stop=new AbortController();let round=0;
  await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();const before=x.e.saved();x.mode(mode);await assert.rejects(()=>x.dispatch(()=>mode==='deny'?false:mode==='malformed'?'yes':true));assert.deepEqual(x.e.saved(),before);assert.equal(x.uploads(),0);stop.abort();},stop.signal);
 }
});
test('send-attempt storage failure prevents any raw upload, while delivery failure retains an unresolved attempt',async()=>{
 for(const mode of ['attempt','delivery']){
  const x=setup(),stop=new AbortController();let round=0;
  await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();x.e.fail(s=>mode==='attempt'?Boolean(s.private_material.first_redeem_attempt_1):Boolean(s.runtime.first_redeem_deliveries?.length));await assert.rejects(()=>x.dispatch());const saved=x.e.saved();assert.equal(Boolean(saved.private_material.first_redeem_attempt_1),mode==='delivery');assert.equal(saved.runtime.first_redeem_deliveries?.length??0,0);assert.equal(saved.state.secret_exposure_possible,true);assert.equal(saved.state.settled,false);if(mode==='attempt')assert.equal(x.uploads(),0);stop.abort();},stop.signal);
 }
});
test('cold reopen after uncertain delivery observes without automatic signing, upload or resending',async()=>{
 const x=setup(),stop=new AbortController();let round=0;
 await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();x.mode('unknown');await x.dispatch();stop.abort();},stop.signal);
 const saved=x.e.saved(),sent=x.e.broadcasts.length,uploaded=x.uploads(),cold=new AbortController(),reopened=x.e.watcher();
 await reopened.run(async status=>{assert.equal(status.recovery_only,true);assert.deepEqual(x.e.saved().private_material,saved.private_material);await assert.rejects(()=>reopened.dispatchFirstRedeem('{}',x.policy,()=>true));cold.abort();},cold.signal);
 assert.equal(x.e.broadcasts.length,sent);assert.equal(x.uploads(),uploaded);
});
test('approval-time writer, UTC and cancellation changes stop before any private network upload',async()=>{
 for(const mode of ['revision','expired','cancel']){
  const x=setup(),stop=new AbortController();let round=0;
  await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();await assert.rejects(()=>x.dispatch(async()=>{if(mode==='revision'){const c=await x.e.writer.read();await x.e.writer.commit(c.revision,c.snapshot);}if(mode==='expired')x.e.f.now=String(BigInt(x.e.f.now)+3n);if(mode==='cancel')stop.abort();return true;}));assert.equal(x.uploads(),0);assert.equal(x.e.saved().private_material.first_redeem_attempt_1,undefined);assert.equal(x.e.saved().state.secret_exposure_possible,true);stop.abort();},stop.signal);
 }
});
test('late consent after cancellation cannot revive a suspended send scope',async()=>{
 const x=setup(),stop=new AbortController();let round=0,resume;
 await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();const timer=setTimeout(()=>stop.abort(),10);try{await assert.rejects(()=>x.dispatch(()=>new Promise(resolve=>{resume=resolve;})));}finally{clearTimeout(timer);}assert.equal(typeof resume,'function');resume(true);await new Promise(resolve=>setTimeout(resolve,0));assert.equal(x.uploads(),0);assert.equal(x.e.saved().private_material.first_redeem_attempt_1,undefined);},stop.signal);
});

test('a source tip advance during an already submitted protective redeem retains the original delivery',async()=>{
 const x=setup(),stop=new AbortController();let round=0;
 await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();x.mode('first-tip-during-broadcast');const result=await x.dispatch();assert.equal(result.state,'accepted');assert.equal(result.txid,x.e.saved().private_material.queued_first_redeem.record.txid);assert.equal(x.e.broadcasts.length,2);assert.equal(x.e.saved().runtime.first_redeem_deliveries.length,1);assert.equal(x.e.saved().state.settled,false);assert.equal(x.e.saved().state.secret_exposure_possible,true);stop.abort();},stop.signal);
});
test('target-chain change after saving the attempt preserves exposure and unresolved attempt without an unchecked broadcast',async()=>{
 const x=setup(),stop=new AbortController();let round=0;
 await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();x.mode('second-tip-after-attempt');await assert.rejects(()=>x.dispatch());const saved=x.e.saved();assert(saved.private_material.first_redeem_attempt_1);assert.equal(saved.runtime.first_redeem_deliveries?.length??0,0);assert.equal(saved.state.secret_exposure_possible,true);assert.equal(saved.outbox.at(-1).acknowledged,false);assert.equal(x.e.broadcasts.length,1);assert.equal(x.uploads(),0);stop.abort();},stop.signal);
});

test('writer revision change after durable attempt prevents disclosure to Electrum',async()=>{
 const x=setup(),stop=new AbortController();let round=0;
 await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();x.mode('revision-after-attempt');await assert.rejects(()=>x.dispatch());assert.equal(x.uploads(),0);assert(x.e.saved().private_material.first_redeem_attempt_1);assert.equal(x.e.saved().runtime.first_redeem_deliveries?.length??0,0);stop.abort();},stop.signal);
});
test('fee estimate increase after saving the attempt stops broadcast and retains the unresolved attempt',async()=>{
 const x=setup(),stop=new AbortController();let round=0;
 await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();x.mode('fee-spike-after-attempt');await assert.rejects(()=>x.dispatch());assert.equal(x.uploads(),0);assert.equal(x.e.broadcasts.length,1);assert(x.e.saved().private_material.first_redeem_attempt_1);assert.equal(x.e.saved().runtime.first_redeem_deliveries?.length??0,0);stop.abort();},stop.signal);
});
test('cold recovery rejects changed send lineage and exact transaction bindings without uploads',async()=>{
 const x=setup(),stop=new AbortController();let round=0;
 await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();x.mode('unknown');await x.dispatch();stop.abort();},stop.signal);
 const baseline=x.e.saved(),uploads=x.uploads();
 for(const mutate of [s=>s.private_material.first_redeem_attempt_1.action_id='wrong',s=>s.private_material.first_redeem_attempt_1.index='2',s=>s.private_material.first_redeem_attempt_2=structuredClone(s.private_material.first_redeem_attempt_1),s=>s.private_material.first_redeem_attempt_1.preparation.signature.template.unsigned_tx_hex='00',s=>s.private_material.first_redeem_attempt_1.outpoints.second.mempool_utxo=null,s=>s.runtime.first_redeem_deliveries[0].result.txid='00'.repeat(32),s=>s.runtime.first_redeem_deliveries[0].index='2',s=>s.runtime.first_redeem_deliveries[0].result.funds_authorized=true,s=>s.private_material.first_redeem_attempt_1.preparation.signature.extra='unknown',s=>s.private_material.first_redeem_attempt_1.preparation.signature.funds_authorized=true,s=>s.private_material.first_redeem_attempt_1.preparation.signature.prepared_at_utc='0',s=>s.private_material.first_redeem_attempt_1.outpoints.extra={},s=>s.private_material.first_redeem_attempt_1.preparation.signature.risk.extra='unknown',s=>s.private_material.first_redeem_attempt_1.preparation.signature.risk.policy.extra='unknown']){
  const changed=structuredClone(baseline);mutate(changed);x.e.replace(changed);const cold=new AbortController();let callback=false;await assert.rejects(()=>x.e.watcher().run(()=>{callback=true;cold.abort();},cold.signal));assert.equal(callback,false,'corrupted recovery must fail before callback');assert.equal(x.uploads(),uploads);
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {firstRevealInputs} from '../helpers/first-reveal.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const assemble=wasm.BrowserRevealPlan.prototype.assemble_exposed;
test.afterEach(()=>{wasm.BrowserRevealPlan.prototype.assemble_exposed=assemble;});
const fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false};
test.beforeEach(()=>assert.equal(typeof BrowserSwapWatcher.prototype.queueFirstRedeem,'function','durable first exposure and redeem queue required'));
function setup(side='SELL',role='maker'){
  const e=environment(side,role),w=e.watcher(),policy={first_fee:fees,second_fee:fees,first_node_version:null,second_node_version:null,require_full_rbf:false};let fault='',signed=0,approved=0,assemblies=0;
  wasm.BrowserRevealPlan.prototype.assemble_exposed=function(...args){assemblies++;assert.equal(e.saved().state.secret_exposure_possible,true);assert(e.saved().private_material.first_reveal_exposure);return assemble.apply(this,args);};
  e.onQuery((q,name)=>{
    if(q.op==='electrum_fee'&&fault==='first-fee'&&name==='first'){
      const response=recoveryIndex(wasm,e.f.legs[name],e.f.now,[],q);
      response.result.estimate={blocks:q.blocks,sat_per_kvb:'1000000'};
      return response;
    }
    if(q.op==='electrum_outpoint'&&fault){
      const response=recoveryIndex(wasm,e.f.legs[name],e.f.now,[],q);
      if((fault==='unavailable'&&name==='second')||(fault==='availability-changed'&&name==='first'))response.result.available=false;
      if(fault==='wrong-witness'&&name==='first')response.result.funding.wtxid='ff'.repeat(32);
      if(fault==='wrong-funding'&&name==='first')response.result.funding.tx_hex+='00';
      return response;
    }
  });
  return {e,w,policy,fault:v=>fault=v,signed:()=>signed,approved:()=>approved,assemblies:()=>assemblies,
    async stage(){await e.stage(w);mineFundingObservation(e.f,'first');mineFundingObservation(e.f,'second');const c=await e.writer.read();c.snapshot.private_material.local_secret={secret_hash:e.f.context.accept.payload.settlement.secret_hash,secret_hex:'07'.repeat(32)};await e.writer.commit(c.revision,c.snapshot);},
    queue:async(onSign=()=>{},approve=()=>true)=>{
      const input=firstRevealInputs(e.f);
      return w.queueFirstRedeem(JSON.stringify(input.risk),JSON.stringify(input.spend),policy,async(plan,assessment)=>{signed++;assert.equal('secret_hex' in plan,false);assert.equal(e.saved().state.secret_exposure_possible,false);assert.equal(assessment.secret_exposure_authorized,false);await onSign();return input.sign(plan);},async request=>{approved++;assert.equal(request.operation,'REVEAL_SECRET');assert(Object.isFrozen(request));return approve(request);});
    }};
}
test('all four configurations persist exposure before actual witness and queue one exact redeem without network exposure',async()=>{
  for(const side of ['BUY','SELL'])for(const role of ['maker','taker']){
    const x=setup(side,role),stop=new AbortController();let round=0,markerSeen=false;
    const commit=x.e.writer.commit;x.e.writer.commit=async(r,next)=>{
      if(next.private_material.first_reveal_exposure&&!next.private_material.queued_first_redeem){assert.equal(next.state.secret_exposure_possible,true);assert.equal(next.outbox.filter(a=>a.kind==='BROADCAST_REDEEM').length,0);markerSeen=true;}
      if(next.private_material.queued_first_redeem){assert(markerSeen);assert.equal(x.e.saved().state.secret_exposure_possible,true);assert(x.e.saved().private_material.first_reveal_exposure);}
      return commit(r,next);
    };
    await x.w.run(async()=>{if(++round===1){await x.stage();return;}const id=await x.queue();const saved=x.e.saved(),record=saved.private_material.queued_first_redeem.record;assert.equal(id,'redeem:'+record.txid);assert(record.signed_tx_hex.includes('07'.repeat(32)));assert.equal(saved.outbox.at(-1).payload.raw_hex,record.signed_tx_hex);assert.equal(saved.outbox.at(-1).acknowledged,false);assert.equal(saved.state.settled,false);stop.abort();},stop.signal);
    assert.equal(x.e.broadcasts.length,1);assert.equal(x.signed(),1);assert.equal(x.approved(),1);assert.equal(x.assemblies(),1);assert(x.e.calls.filter(c=>!['broadcast','funding_preflight','electrum_funding_broadcast'].includes(c.q.op)).every(c=>!('raw' in c.q)));
    const saved=x.e.saved(),calls=x.e.calls.length,catalogue=await x.e.watcher().getRecoveryCandidateCatalogue();assert.equal(x.e.calls.length,calls);assert.deepEqual(catalogue.first.candidates.map(c=>c.kind),['BROADCAST_FUNDING']);assert.deepEqual(catalogue.second.candidates.map(c=>c.kind),['BROADCAST_REDEEM']);assert.equal(catalogue.second.candidates[0].raw_hex,saved.private_material.queued_first_redeem.record.signed_tx_hex);assert.deepEqual(x.e.saved(),saved);
    const reopen=x.e.watcher(),cold=new AbortController();await reopen.run(async status=>{assert.equal(status.recovery_only,true);assert.deepEqual(x.e.saved().private_material,saved.private_material);await assert.rejects(()=>reopen.queueFirstRedeem('{}','{}',x.policy,()=>{throw Error('no recovery signer');},()=>true));cold.abort();},cold.signal);
  }
});
test('invalid indexed output, replacement or first fee policy and signer-window changes cannot persist exposure',async()=>{
  for(const mode of ['unavailable','wrong-funding','wrong-witness','rbf','first-fee','availability-changed','expired','deny']){
    const x=setup(),stop=new AbortController();let round=0;
    await x.w.run(async()=>{if(++round===1){await x.stage();return;}
      const before=x.e.saved();if(mode==='rbf')x.policy.require_full_rbf=true;
      if(!['availability-changed','expired','deny'].includes(mode))x.fault(mode);
      await assert.rejects(()=>x.queue(()=>{if(mode==='availability-changed')x.fault('availability-changed');if(mode==='expired')x.e.f.now=String(BigInt(x.e.f.now)+3n);},()=>mode!=='deny'));
      assert.deepEqual(x.e.saved(),before);assert.equal(x.e.saved().state.secret_exposure_possible,false);assert.equal(x.e.broadcasts.length,1);if(!['availability-changed','expired','deny'].includes(mode))assert.equal(x.signed(),0);stop.abort();
    },stop.signal);
  }
});
test('storage or cancellation at either boundary preserves only already committed exposure and never broadcasts a redeem',async()=>{
  for(const mode of ['marker-fail','marker-cancel','marker-outpoint-change','queue-fail','queue-cancel']){
    const x=setup(),stop=new AbortController();let round=0;
    await x.w.run(async()=>{if(++round===1){await x.stage();return;}
      const before=x.e.saved(),commit=x.e.writer.commit;
      x.e.writer.commit=async(r,next)=>{
        if(next.private_material.first_reveal_exposure&&!next.private_material.queued_first_redeem&&mode==='marker-fail')throw Error('storage failed');
        if(next.private_material.queued_first_redeem&&mode==='queue-fail')throw Error('storage failed');
        const rev=await commit(r,next);if(mode==='marker-outpoint-change'&&next.private_material.first_reveal_exposure)x.fault('availability-changed');if(mode==='marker-cancel'&&next.private_material.first_reveal_exposure||mode==='queue-cancel'&&next.private_material.queued_first_redeem)stop.abort();return rev;
      };
      await assert.rejects(()=>x.queue());const saved=x.e.saved();if(mode==='marker-fail')assert.deepEqual(saved,before);else{assert.equal(saved.state.secret_exposure_possible,true);assert(saved.private_material.first_reveal_exposure);assert.equal(Boolean(saved.private_material.queued_first_redeem),mode==='queue-cancel');}
      assert.equal(x.assemblies(),mode.startsWith('queue-')?1:0);assert.equal(x.w.active,false);assert.equal(x.e.broadcasts.length,1);stop.abort();
    },stop.signal);
  }
});
test('exposure or exact redeem history corruption rejects cold recovery before chain I/O',async()=>{
  const x=setup(),stop=new AbortController();let round=0;await x.w.run(async()=>{if(++round===1){await x.stage();return;}await x.queue();stop.abort();},stop.signal);const saved=x.e.saved();
  for(const change of [s=>s.state.secret_exposure_possible=false,s=>s.private_material.first_reveal_exposure.record.frozen_first_txid='ab'.repeat(32),s=>s.private_material.queued_first_redeem.record.signed_tx_hex='00',s=>s.outbox.at(-1).payload.raw_hex='00',s=>delete s.private_material.first_reveal_exposure,
    s=>s.private_material.first_reveal_exposure.preparation.signature.extra=true,
    s=>s.private_material.first_reveal_exposure.preparation.required_fee_sat='0',
    s=>s.private_material.first_reveal_exposure.preparation.fee_policy.min_sat_per_kvb='1',
    s=>s.private_material.first_reveal_exposure.first_fee_hint.extra=true,
    s=>s.private_material.first_reveal_exposure.preparation.final_node_hint.extra=true]){
    const bad=structuredClone(saved);change(bad);x.e.replace(bad);x.e.calls.length=0;
    const cold=new AbortController(),timer=setTimeout(()=>cold.abort(),100);
    try{await assert.rejects(()=>x.e.watcher().run(()=>cold.abort(),cold.signal));}finally{clearTimeout(timer);}
    assert.equal(x.e.calls.length,0);assert.deepEqual(x.e.saved(),bad);
  }
});
test('a later preparation clock does not invalidate already frozen first funding',async()=>{
  const x=setup(),stop=new AbortController();let round=0;
  await x.w.run(async()=>{if(++round===1){await x.stage();x.e.f.now=String(BigInt(x.e.f.now)+1n);return;}
    const id=await x.queue();assert.equal(id,'redeem:'+x.e.saved().private_material.queued_first_redeem.record.txid);assert.equal(x.e.saved().state.secret_exposure_possible,true);stop.abort();
  },stop.signal);
});
test('a wrong local preimage fails before signer, approval or exposure persistence',async()=>{
  const x=setup(),stop=new AbortController();let round=0;
  await x.w.run(async()=>{if(++round===1){await x.stage();const c=await x.e.writer.read();c.snapshot.private_material.local_secret.secret_hex='00'.repeat(32);await x.e.writer.commit(c.revision,c.snapshot);return;}
    const before=x.e.saved();await assert.rejects(()=>x.queue(),/secret|preimage/);assert.deepEqual(x.e.saved(),before);assert.equal(x.signed(),0);assert.equal(x.approved(),0);stop.abort();
  },stop.signal);
});
test('writer revisions are checked before signer and approval as well as before exposure',async()=>{
  for(const mode of ['before-sign','after-sign','after-approval']){
    const x=setup(),stop=new AbortController();let round=0,changed=false;
    const change=async()=>{const c=await x.e.writer.read();await x.e.writer.commit(c.revision,c.snapshot);changed=true;};
    await x.w.run(async()=>{if(++round===1){await x.stage();return;}
      const before=x.e.saved();
      if(mode==='before-sign')x.e.onRead(async q=>{if(q.op==='electrum_outpoint'&&!changed)await change();});
      await assert.rejects(()=>x.queue(async()=>{if(mode==='after-sign')await change();},async()=>{if(mode==='after-approval')await change();return true;}));
      assert(changed);assert.deepEqual(x.e.saved(),before);assert.equal(x.signed(),mode==='before-sign'?0:1);assert.equal(x.approved(),mode==='after-approval'?1:0);assert.equal(x.assemblies(),0);assert.equal(x.e.broadcasts.length,1);stop.abort();
    },stop.signal);
  }
});
test('hung, expired and non-boolean approval cannot persist exposure',async()=>{
  for(const mode of ['hung','expired','non-boolean']){
    const x=setup(),stop=new AbortController();let round=0,late;
    await x.w.run(async()=>{if(++round===1){await x.stage();return;}
      const before=x.e.saved();
      await assert.rejects(()=>x.queue(()=>{},()=>{
        if(mode==='hung'){setTimeout(()=>stop.abort(),20);return new Promise(resolve=>{late=resolve;});}
        if(mode==='expired'){x.e.f.now=String(BigInt(x.e.f.now)+3n);return true;}
        return 'yes';
      }));
      if(late){late(true);await new Promise(resolve=>setTimeout(resolve,0));}
      assert.deepEqual(x.e.saved(),before);assert.equal(x.signed(),1);assert.equal(x.approved(),1);assert.equal(x.assemblies(),0);assert.equal(x.e.broadcasts.length,1);stop.abort();
    },stop.signal);
  }
});

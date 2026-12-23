import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {environment,fees,wasm} from '../helpers/initiator-reader.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {participantSnapshot} from '../helpers/participant-reader.mjs';

test('Electrum public redemption stages and submits either leg without reading blocks or exposing raw preflight',async()=>{
  for(const initiator of [false,true]){
    const {x}=environment('SELL','maker',initiator?'confirmed':'mempool',initiator),name=initiator?'second':'first',branch=x.f.legs[name];
    const funding=x.f.candidates[name].final,height=String(branch.tipHeight),hashes=branch.headers.map(hash);
    const times=branch.headers.slice(-11).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68));
    const tip={hash:hashes.at(-1),height,mtp:String([...times].sort((a,b)=>a-b)[Math.floor(times.length/2)]),block_time:String(times.at(-1)),
      chainwork:(BigInt(height)*2n+2n).toString(16).padStart(64,'0'),observed_at_utc:x.f.now};
    let raw,prepared=false,available=true,requests=0;
    const reader=new BrowserChainBackend(readerConfig(branch),wasm,async(_url,opts)=>{
      const q=JSON.parse(opts.body);let result;
      if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:branch.tipHeight,bestblockhash:tip.hash};
      else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:height,positions:q.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};
      else if(q.op==='electrum_outpoint'){
        assert.deepEqual([q.txid,q.vout],[funding.txid,'0']);
        result={format:'regtest-electrum-outpoint-v1',tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,available,
          funding:{txid:funding.txid,wtxid:funding.wtxid,tx_hex:funding.signed_tx_hex,location:{status:'confirmed',
            height:'102',block_hash:hashes[102],confirmations:String(branch.tipHeight-101)}},spender:null,spend_parent_mtp:null};
      }else if(q.op==='electrum_fee'){
        assert.equal(q.raw,undefined);
        result={format:'regtest-electrum-fee-v1',tip,requested_blocks:q.blocks,estimate:{blocks:q.blocks,sat_per_kvb:'1000'}};
      }else if(q.op==='electrum_redeem_broadcast'){
        assert(prepared);assert.equal(q.raw,raw.signed_tx_hex);requests++;
        result={state:'unknown',txid:raw.txid};
      }else assert.fail(`unexpected request ${q.op}`);
      return Response.json({version:'experimental-1',network:'regtest',profile:profileId(branch.profile),result});
    },()=>x.f.now);
    const snapshot=await reader.getVerifiedSnapshot(),common=[snapshot,x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge)];
    const review=(parameters,consume)=>initiator
      ? reader.withCheckedInitiatorRedeem(...common,JSON.stringify(x.notice),JSON.stringify(parameters),'102',fees,consume)
      : reader.withCheckedParticipantRedeem(...common,JSON.stringify(parameters),'102',fees,consume);
    await assert.rejects(()=>review({...x.parameters,policy:{...x.parameters.policy,require_replacement:true}},()=>assert.fail('unsupported replacement policy')));
    raw=await review(x.parameters,async(handle,assessment,recheck)=>{
      assert.equal(assessment.node_hint.source,'electrum_outpoint_hint');
      assert.equal(assessment.fee_hint.source,'electrum_fee_quote');
      assert.equal(assessment.plan.target.funding_txid,funding.txid);
      await recheck();
      return JSON.parse(handle.assemble(x.sign(assessment.plan),x.f.now));
    });
    const submit=initiator?reader.dispatchInitiatorRedeem.bind(reader):reader.dispatchParticipantRedeem.bind(reader);
    await assert.rejects(()=>submit(snapshot,raw,fees,null,false,async()=>{prepared=true;available=false;},async()=>{},()=>{}));
    assert.equal(requests,0);
    available=true;prepared=false;
    assert.deepEqual(await submit(snapshot,raw,fees,null,false,async()=>{prepared=true;},async()=>{},()=>{}),{state:'unknown',txid:raw.txid});
    assert.equal(requests,1);
    if(!initiator){
      const {prepareParticipantRedeem,dispatchParticipantRedeem,validateParticipantRedeemHistory}=await import('../../web/dist/participant-redeem.js');
      const state=participantSnapshot(wasm,x);
      const result=await prepareParticipantRedeem(state,'3','1',wasm,{backend:reader,parameters_json:JSON.stringify(x.parameters),
        creation_height:'102',fee_policy:fees,clock:()=>x.f.now,approve:()=>true,signer:r=>x.sign({
          template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json,
        })},async()=>{});
      state.private_material.participant_redeems=[result.candidate];
      raw=result.candidate.record;prepared=false;let revision=4;
      const dispatch=()=>dispatchParticipantRedeem(state,String(revision),'1',wasm,{backend:reader,fee_policy:fees,
        max_fee_sat:'1000',clock:()=>x.f.now,approve:()=>true},async()=>{},async(field,value,gate,check)=>{
        await check();gate();state.private_material[field]=[...(state.private_material[field]??[]),value];
        await validateParticipantRedeemHistory(state,wasm,String(++revision),'1');
        const native=JSON.parse(wasm.validate_browser_participant_redeem_history(JSON.stringify(state),String(revision),'1'));
        assert.equal(native.attempt_count,'1');
        if(field==='participant_redeem_attempts')prepared=true;
      });
      assert.deepEqual(await dispatch(),{state:'unknown',txid:raw.txid});
      await assert.rejects(dispatch,/already attempted/);
      assert.equal(requests,2);
    }
  }
});
test('owned Initiator second-target scope is secret-free and reusable after source disappearance in every role',async()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const e=environment(side,role,kind);e.x.f.legs.first.blocks=[];e.x.f.legs.first.headers=[];let escaped;
  const result=await e.prepare(async(h,a,check)=>{escaped=h;assert(Object.isFrozen(a));assert.equal(a.plan.target.funding_txid,e.x.f.candidates.second.final.txid);assert.equal(a.plan.format,'purity-browser-initiator-redeem-plan-v1');assert(!JSON.stringify(a).includes('07'.repeat(32)));await check();return JSON.parse(h.finish(e.x.f.now));});
  assert.equal(result.funds_authorized,false);assert.throws(()=>escaped.finish(e.x.f.now));assert(!e.calls.some(q=>'raw' in q));assert(e.calls.some(q=>q.op==='electrum_outpoint'));
 }
});
test('target policy failure and cancellation cannot leak raw or escape Native authority',async()=>{
 for(const mode of ['missing','wrong-witness','fee-spike','no-rbf']){const e=environment();e.mode(mode);if(mode==='no-rbf')e.x.parameters.policy.require_replacement=true;let called=false;await assert.rejects(e.prepare(()=>{called=true;}));assert.equal(called,false);assert(!e.calls.some(q=>'raw' in q));}
 assert.equal(typeof BrowserChainBackend.prototype.withCheckedInitiatorRedeem,'function');
 const e=environment(),stop=new AbortController();let entered=false,escaped;e.onRead(q=>{if(entered&&q.op==='tip')stop.abort();});
 await assert.rejects(e.prepare(async(h,a,check)=>{escaped=h;entered=true;await check();},stop.signal));assert.throws(()=>escaped.finish(e.x.f.now));assert(!e.calls.some(q=>'raw' in q));
});

test('nonfunction consumer refuses before target scan or hints',async()=>{
 assert.equal(typeof BrowserChainBackend.prototype.withCheckedInitiatorRedeem,'function');
 const e=environment(),snapshot=await e.backend.getVerifiedSnapshot(),before=e.calls.length;
 await assert.rejects(e.backend.withCheckedInitiatorRedeem(snapshot,e.x.context,e.x.raw,e.x.actor,e.x.at,JSON.stringify(e.x.knowledge),JSON.stringify(e.x.notice),JSON.stringify(e.x.parameters),'102',fees,null));
 assert.equal(e.calls.length,before);
});
test('foreign snapshot ownership and expired callbacks cannot read or revive a second-leg scope',async()=>{
 assert.equal(typeof BrowserChainBackend.prototype.withCheckedInitiatorRedeem,'function');
 const e=environment(),other=environment(),foreign=await other.backend.getVerifiedSnapshot(),before=e.calls.length;
 await assert.rejects(e.backend.withCheckedInitiatorRedeem(foreign,e.x.context,e.x.raw,e.x.actor,e.x.at,JSON.stringify(e.x.knowledge),JSON.stringify(e.x.notice),JSON.stringify(e.x.parameters),'102',fees,()=>{}));assert.equal(e.calls.length,before);
 let escaped;await assert.rejects(e.prepare(h=>{escaped=h;e.x.f.now=String(BigInt(e.x.f.now)+31n);assert.throws(()=>h.finish(e.x.f.now));}));assert.throws(()=>escaped.finish(e.x.f.now));assert(!e.calls.some(q=>'raw' in q));
});

test('the shared reader preserves Participant first-target semantics in all eight configurations',async()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed']){
  const e=environment(side,role,kind,false);e.x.f.legs.second.blocks=[];e.x.f.legs.second.headers=[];
  await e.prepare(async(h,a,check)=>{assert.equal(a.plan.format,'purity-browser-participant-redeem-plan-v1');assert.equal(a.plan.target.funding_txid,e.x.f.candidates.first.final.txid);assert.equal(a.plan.first_notice_event_id,e.x.notice.event_id);assert(!JSON.stringify(a).includes('07'.repeat(32)));await check();assert.equal(JSON.parse(h.finish(e.x.f.now)).funds_authorized,false);});
  assert(!e.calls.some(q=>'raw' in q));
 }
});

test('Initiator target dispatch cannot upload before its exact attempt-save barrier',async()=>{
 const e=environment();let record;
 await e.prepare((h,a)=>{record=JSON.parse(h.assemble(e.x.sign(a.plan),e.x.f.now));});e.setRecord(record);const snapshot=await e.backend.getVerifiedSnapshot();
 assert.equal(typeof e.backend.dispatchInitiatorRedeem,'function');
 const version=null;
 await assert.rejects(e.backend.dispatchInitiatorRedeem(snapshot,record,fees,version,false,async()=>{throw Error('durable save refused');},async()=>{},()=>{}));assert(!e.calls.some(q=>'raw' in q));
 let saved=false,rechecks=0;e.onRead(q=>{if('raw' in q)assert(saved);});
 const result=await e.backend.dispatchInitiatorRedeem(snapshot,record,fees,version,false,async()=>{saved=true;},async()=>{rechecks++;},()=>{});
 assert.deepEqual(result,{state:'accepted',txid:record.txid});assert.equal(rechecks,1);assert.equal(e.calls.filter(q=>q.op==='funding_preflight').length,0);assert.equal(e.calls.filter(q=>q.op==='electrum_redeem_broadcast').length,1);
});

test('a fixed Initiator reader refuses a mismatched Native role format before its consumer',async()=>{
 assert.equal(typeof BrowserChainBackend.prototype.withCheckedInitiatorRedeem,'function');
 class WrongFormat {
  constructor(...args){this.inner=new wasm.BrowserInitiatorRedeemPlan(...args);}
  finish(now){const p=JSON.parse(this.inner.finish(now));p.format='purity-browser-participant-redeem-plan-v1';return JSON.stringify(p);}
  verify_signature(...args){return this.inner.verify_signature(...args);}
  assemble(...args){return this.inner.assemble(...args);}
  free(){this.inner.free();}
 }
 const verifier={...wasm,BrowserInitiatorRedeemPlan:WrongFormat},e=environment('SELL','maker','mempool',true,verifier);let called=false;
 await assert.rejects(e.prepare(()=>{called=true;}));assert.equal(called,false);assert(!e.calls.some(q=>'raw' in q));
});

test('signed notice, original READY identities and creation UTC are checked before additional target IO',async()=>{
 assert.equal(typeof BrowserChainBackend.prototype.withCheckedInitiatorRedeem,'function');
 for(const mode of ['signature','ready','future']){
  const e=environment(),x=e.x;
  if(mode==='signature')x.notice.signature=x.notice.signature.slice(0,-2)+(x.notice.signature.endsWith('00')?'01':'00');
  if(mode==='ready'){const r=signRiskEvent(x.notice.payload.ready_events[1],v=>{v.nonce='0a'.repeat(32);},2);x.notice=signRiskEvent(x.notice,v=>{v.payload.ready_events[1]=r;},2);assert.equal(JSON.parse(wasm.validate_event(JSON.stringify(x.notice),x.at)).event_id,x.notice.event_id);}
  if(mode==='future')x.notice=signRiskEvent(x.notice,v=>{v.created_at=String(BigInt(x.f.now)+1n);},2);
  const snap=await e.backend.getVerifiedSnapshot(),before=e.calls.length;
  await assert.rejects(e.backend.withCheckedInitiatorRedeem(snap,x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(x.notice),JSON.stringify(x.parameters),'102',fees,()=>{}));assert.equal(e.calls.length,before);
 }
});
test('missing notice verifier and forged record authority fail before target IO or upload',async()=>{
 assert.equal(typeof BrowserChainBackend.prototype.withCheckedInitiatorRedeem,'function');assert.equal(typeof BrowserChainBackend.prototype.dispatchInitiatorRedeem,'function');
 const absent=environment('SELL','maker','mempool',true,{...wasm,validate_browser_funding_notice:undefined}),x=absent.x,snap=await absent.backend.getVerifiedSnapshot(),before=absent.calls.length;
 await assert.rejects(absent.backend.withCheckedInitiatorRedeem(snap,x.context,x.raw,x.actor,x.at,JSON.stringify(x.knowledge),JSON.stringify(x.notice),JSON.stringify(x.parameters),'102',fees,()=>{}));assert.equal(absent.calls.length,before);
 const e=environment(),record=await e.prepare((h,a)=>JSON.parse(h.assemble(e.x.sign(a.plan),e.x.f.now))),current=await e.backend.getVerifiedSnapshot(),start=e.calls.length;
 for(const mutate of [r=>r.format='purity-browser-participant-redeem-v1',r=>r.plan.format='purity-browser-participant-redeem-plan-v1',r=>r.funds_authorized=true,r=>r.plan.broadcast_authorized=true,r=>r.secret_exposure_authorized=true]){const bad=structuredClone(record);mutate(bad);await assert.rejects(e.backend.dispatchInitiatorRedeem(current,bad,fees,null,false,async()=>{},async()=>{},()=>{}));assert.equal(e.calls.length,start);}
});
test('target change or fee spike after the durable attempt prevents Initiator broadcast and keeps its saved attempt unresolved',async()=>{
 assert.equal(typeof BrowserChainBackend.prototype.withCheckedInitiatorRedeem,'function');assert.equal(typeof BrowserChainBackend.prototype.dispatchInitiatorRedeem,'function');
 for(const fault of ['tip','fee']){
  const e=environment(),record=await e.prepare((h,a)=>JSON.parse(h.assemble(e.x.sign(a.plan),e.x.f.now)));e.setRecord(record);const snap=await e.backend.getVerifiedSnapshot();let saved=false;
  e.onRead(q=>{if('raw' in q)assert.fail('signed transaction reached the service');});
  await assert.rejects(e.backend.dispatchInitiatorRedeem(snap,record,fees,null,false,async()=>{saved=true;if(fault==='tip')mineFundingObservation(e.x.f,'second',{funding:false});else e.mode('fee-spike');},async()=>{},()=>{}));assert(saved);assert(!e.calls.some(q=>'raw' in q));
 }
});

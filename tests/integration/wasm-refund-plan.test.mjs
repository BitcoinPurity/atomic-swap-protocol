import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {fundingReviewFixture,appendFundingModel} from '../helpers/funding-review.mjs';
import {fundingElectrumSource,mineFundingObservation} from '../helpers/funding-observation.mjs';
import {matureRefund} from '../helpers/refund-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fees={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'90000'};
function plan(f,leg,params=JSON.stringify(fees),options={}){
  const {built,final,...frozen}=f.candidates[leg],source=fundingElectrumSource(wasm,f,leg,options);
  return wasm.BrowserRefundPlan.from_electrum(JSON.stringify(f.context),JSON.stringify(frozen),f.actor(leg),
    f.context.now_utc,params,JSON.stringify(source),f.now);
}
test.beforeEach(()=>assert.equal(typeof wasm.BrowserRefundPlan,'function','actual native unsigned refund plan export'));
test('unsigned refund plan binds exact mature owned funding and independent transaction/sighash for eight configurations',()=>{
  for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const leg of ['first','second']){
    const f=fundingReviewFixture(side,initiator);if(leg==='second')appendFundingModel(f);matureRefund(f,leg);
    const review=plan(f,leg);
    try{
      const p=JSON.parse(review.finish(f.now)),terms=f.context.accept.payload.settlement[leg];
      const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(Number(n));return b;},u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
      const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
      const prevout=Buffer.concat([Buffer.from(f.candidates[leg].final.txid,'hex').reverse(),u32(0)]),sequence=u32(0xfffffffd),destination=Buffer.from(terms.refund_script,'hex');
      const output=Buffer.concat([u64(BigInt(terms.amount)-1000n),Buffer.from([destination.length]),destination]),lock=u32(terms.refund_locktime);
      const unsigned=Buffer.concat([u32(2),Buffer.from([1]),prevout,Buffer.from([0]),sequence,Buffer.from([1]),output,lock]);
      const a=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.context.now_utc));
      const script=Buffer.from(a[leg].witness_script,'hex'),sighash=double(Buffer.concat([u32(2),double(prevout),double(sequence),prevout,Buffer.from([script.length]),script,u64(terms.amount),sequence,double(output),lock,u32(1)]));
      assert.equal(p.template.unsigned_tx_hex,unsigned.toString('hex'));assert.equal(p.template.sighash,sighash.toString('hex'));
      assert.equal(p.template.txid,Buffer.from(double(unsigned)).reverse().toString('hex'));assert.equal(p.template.signing_pubkey,terms.refund_pubkey);
      assert.equal(p.template.branch,'refund');assert.equal(p.format,'purity-browser-refund-plan-v1');
      assert.equal(p.funding_observation.txid,f.candidates[leg].final.txid);assert.equal(p.funding_observation.local_author_pubkey,f.actor(leg));
      assert.equal(p.tip_mtp,String(BigInt(terms.refund_locktime)+1n));assert.equal(p.expires_at_utc,String(BigInt(f.now)+30n));
      assert.equal(p.parameters_json,JSON.stringify(fees));assert.equal(p.funds_authorized,false);assert.equal(p.broadcast_authorized,false);assert.equal(p.secret_exposure_authorized,false);
      assert.ok(!/"(?:secret_hex|private_key|signature_hex|signed_tx_hex)"/.test(JSON.stringify(p)));
      assert.deepEqual(JSON.parse(p.spend_request_json),{leg,branch:'refund',funding_txid:f.candidates[leg].final.txid,funding_vout:'0',...fees});
    }finally{review.free();}
  }
});
test('unsigned plan rejects equal-MTP, missing/spent/wrong-witness funding and incomplete scan',()=>{
  for(const mode of ['equal','missing','spent','witness','incomplete']){
    const f=fundingReviewFixture();
    if(mode==='spent')mineFundingObservation(f,'first',{spend:true});
    if(mode==='witness')mineFundingObservation(f,'first',{wrongWitness:true});
    matureRefund(f,'first',{mature:mode!=='equal',include:!['missing','spent','witness'].includes(mode)});
    assert.throws(()=>plan(f,'first',JSON.stringify(fees),{complete:mode!=='incomplete'}),mode);
  }
});
test('caller cannot change branch/destination/outpoint or supply secrets, signatures, ambiguous or invalid fee values',()=>{
  const f=fundingReviewFixture();matureRefund(f,'first');
  for(const mutate of [p=>p.branch='redeem',p=>p.leg='second',p=>p.funding_txid='00'.repeat(32),p=>p.destination='00',p=>p.secret_hex='forbidden',p=>p.private_key='forbidden',p=>p.signature_hex='forbidden',p=>p.fee_sat='0',p=>p.fee_sat='1001',p=>p.fee_sat=1000,p=>p.fee_sat='01000',p=>p.fee_sat='18446744073709551616',p=>p.local_fee_cap='999',p=>p.local_min_net_amount=f.context.accept.payload.settlement.first.amount]){
    const bad={...fees};mutate(bad);assert.throws(()=>plan(f,'first',JSON.stringify(bad)));
  }
  assert.throws(()=>plan(f,'first','{"fee_sat":"1000","fee_sat":"1000","local_fee_cap":"1000","local_min_net_amount":"90000"}'));
});
test('unsigned plan stays bound to authentic actor, frozen history and the selected chain',()=>{
  const f=fundingReviewFixture();matureRefund(f,'first');const {built,final,...frozen}=f.candidates.first;
  const source=JSON.stringify(fundingElectrumSource(wasm,f,'first'));
  for(const [actor,request,at] of [[f.actor('second'),frozen,f.context.now_utc],[f.actor('first'),{...frozen,candidate:{...frozen.candidate,signed_tx_hex:'00'}},f.context.now_utc],[f.actor('first'),frozen,'0']]){
    assert.throws(()=>wasm.BrowserRefundPlan.from_electrum(JSON.stringify(f.context),JSON.stringify(request),actor,at,JSON.stringify(fees),source,f.now));
  }
  assert.throws(()=>wasm.BrowserRefundPlan.from_electrum(JSON.stringify(f.context),JSON.stringify(frozen),f.actor('first'),f.context.now_utc,JSON.stringify(fees),'{}',f.now));
});
test('unsigned plan is immutable, UTC-bounded and unusable after its native scope is freed',()=>{
  const f=fundingReviewFixture();matureRefund(f,'first');const review=plan(f,'first'),p=JSON.parse(review.finish(f.now));
  p.template.unsigned_tx_hex='00';assert.notEqual(JSON.parse(review.finish(f.now)).template.unsigned_tx_hex,'00');
  assert.throws(()=>review.finish(String(BigInt(f.now)-1n)));
  assert.doesNotThrow(()=>review.finish(String(BigInt(f.now)+30n)));assert.throws(()=>review.finish(String(BigInt(f.now)+31n)));
  review.free();assert.throws(()=>review.finish(f.now));
});

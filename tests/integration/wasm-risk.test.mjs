import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { indexedSignetEvidenceFixture,signetEvidenceFixture } from '../helpers/signet-evidence-fixture.mjs';
import { riskFixture,scans,signRiskEvent } from '../helpers/reveal-risk.mjs';
import { signetFundingFixture } from '../helpers/signet-funding-fixture.mjs';
import { hash } from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=['SELL','BUY'].flatMap(side=>['maker','taker'].map(role=>riskFixture(side,role)));
function evaluate(c,request=c.request,pair=scans(wasm,c)) {
  assert.equal(typeof wasm.assess_swap_reveal,'function','risk export');
  try{return JSON.parse(wasm.assess_swap_reveal(JSON.stringify(c.context),JSON.stringify(request),...pair));}
  finally{pair.forEach(scan=>scan.free());}
}
test.beforeEach(()=>assert.equal(typeof wasm.assess_swap_reveal,'function','compiled risk export required'));
test('Signet reveal review requires both notice-bound outputs on fresh complete paths',()=>{
  const now='1792404000',f=signetFundingFixture(true,'SELL',false,Number(now)-1),c=f.context;
  const terms=c.accept.payload.settlement,market=JSON.parse(wasm.public_signet_market_profile());
  const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(c.order),JSON.stringify(c.take),
    JSON.stringify(c.accept),JSON.stringify(c.asset_limits),now));
  const notice=(leg,key)=>signRiskEvent(f.first_notice,body=>{
    body.author_pubkey=(key===1?c.order:c.take).author_pubkey;
    body.created_at=now;
    body.expires_at=String(Number(now)+30);
    Object.assign(body.payload,{leg,txid:(key===1?'41':'42').repeat(32),vout:'0',amount:terms[leg].amount,
      script_hash:agreement[leg].script_pubkey.slice(4),ready_events:[f.initiator_ready,f.participant_ready]});
  },key);
  const request=structuredClone(cases[0].request);
  Object.assign(request,{first_notice:notice('first',1),second_notice:notice('second',2),utc_lower:now,utc_upper:now});
  Object.assign(request.policy,{latest_reveal:terms.deadlines.latest_reveal_utc,max_first_amount:terms.first.amount,max_second_amount:terms.second.amount});
  const evidence={review:request,first_funding_wtxid:'51'.repeat(32),second_funding_wtxid:'52'.repeat(32)};
  const paths=[],active=[];
  const u32=value=>{const raw=Buffer.alloc(4);raw.writeUInt32LE(value);return raw;};
  const funded=leg=>{
    const amount=Buffer.alloc(8),script=Buffer.from(agreement[leg].script_pubkey,'hex');
    amount.writeBigUInt64LE(BigInt(terms[leg].amount));
    const tx=Buffer.concat([u32(2),Buffer.from([1]),Buffer.alloc(32,leg==='first'?41:42),u32(0),Buffer.from([0]),u32(0xffffffff),
      Buffer.from([1]),amount,Buffer.from([script.length]),script,u32(0)]).toString('hex');
    const chain=Object.keys(market.profiles).find(name=>market.profiles[name].id===terms[leg].chain_profile);
    const [activation,next]=signetEvidenceFixture(chain).rows.map(row=>row.header_hex);
    // The funding block carries the difficulty of a recorded Bitcoin mainnet block.
    const block=Buffer.from(next,'hex');
    block.writeUInt32LE(0x1702353d,72);
    const path=wasm.BrowserSignetHeaderPath.from_electrum_headers(chain,activation+block.toString('hex'));
    paths.push(path);
    const typed=path.start_script_scan(agreement[leg].script_pubkey,'327022','7200',now);
    active.push(typed);
    typed.load_electrum_history(JSON.stringify([{txid:hash(tx),height:'327023',block_hash:hash(block.toString('hex')),tx_hex:tx}]));
    return {typed,txid:hash(tx),notice:signRiskEvent(notice(leg,leg==='first'?1:2),body=>{body.payload.txid=hash(tx);},leg==='first'?1:2)};
  };
  const scan=(leg,{complete=true,observed=now}={})=>{
    const chain=Object.keys(market.profiles).find(name=>market.profiles[name].id===terms[leg].chain_profile);
    const {index,headers}=indexedSignetEvidenceFixture(chain,327022,agreement[leg].script_pubkey);
    const path=wasm.BrowserSignetHeaderPath.from_electrum_headers(chain,headers);
    paths.push(path);
    const typed=path.start_script_scan(agreement[leg].script_pubkey,'327022','7200',observed);
    active.push(typed);
    if(complete)typed.load_electrum_history(JSON.stringify(index.transactions.map(row=>({...row,height:String(row.height)}))));
    return typed;
  };
  const assess=(first,second,input=evidence)=>wasm.assess_signet_swap_reveal(JSON.stringify(c),JSON.stringify(input),first,second);
  try{
    const first=scan('first'),second=scan('second');
    assert.throws(()=>assess(first,second),/Signet funding not on the fully scanned path/);
    assert.throws(()=>assess(scan('first',{complete:false}),second),/incomplete or stale Signet reveal scan/);
    assert.throws(()=>assess(scan('first',{observed:String(Number(now)+1)}),second),/incomplete or stale Signet reveal scan/);
    assert.throws(()=>assess(second,first),/invalid or unsupported browser reveal risk/);
    assert.throws(()=>assess(first,second,{...evidence,first_funding_wtxid:'00'}));
    const weakened=structuredClone(evidence);weakened.review.policy.first.min_confirmations='0';
    assert.throws(()=>assess(first,second,weakened),/invalid or unsupported browser reveal risk/);

    const own=funded('first'),peer=funded('second'),work=(1n<<256n)/((0x02353dn<<160n)+1n);
    const input=minimum=>{
      const value={review:structuredClone(request),first_funding_wtxid:own.txid,second_funding_wtxid:peer.txid};
      Object.assign(value.review,{first_notice:own.notice,second_notice:peer.notice});
      value.review.policy.first.min_chainwork_delta=value.review.policy.second.min_chainwork_delta=String(minimum);
      return value;
    };
    const accepted=JSON.parse(assess(own.typed,peer.typed,input(work)));
    assert.equal(accepted.first.chainwork_delta,String(work));
    assert.equal(accepted.second.chainwork_delta,String(work));
    for(const minimum of [work+1n,3n*work,1n<<128n,`0${work}`])
      assert.throws(()=>assess(own.typed,peer.typed,input(minimum)),/invalid or unsupported browser reveal risk/);
  }finally{active.forEach(value=>value.free());paths.forEach(value=>value.free());}
});
test('WASM derives both exact HTLC risk inputs from completed owned scans in all four roles',()=>{
  for(const c of cases){const r=evaluate(c);assert.equal(r.trade_id,c.context.accept.payload.settlement.trade_id);assert.equal(r.agreement_id,c.context.accept.payload.agreement_id);assert.equal(r.decision,'passes_declared_fixed_path_assumptions');assert.equal(r.funds_authorized,false);assert.equal(r.secret_exposure_authorized,false);assert.equal(r.mempool_status,'unknown');assert.equal(r.utxo_status,'unknown');
    for(const name of ['first','second']){assert.equal(r[name].funding_txid,c.legs[name].request.txid);assert.equal(r[name].tip_hash,hash(c.legs[name].evidence.headers.at(-1)));assert.equal(r[name].confirmations,'2');assert.equal(r[name].chainwork_delta,'4');assert.equal(r[name].refund_locktime,c.context.accept.payload.settlement[name].refund_locktime);assert.equal(r[name].observed_at_utc,'1800000001');}
    assert.equal(r.utc_lower,'1800000000');assert.equal(r.utc_upper,'1800000002');}
});
test('WASM refuses incomplete, consumed, wrong-value, wrong-role or forged scan proofs',()=>{
  assert.throws(()=>evaluate(cases[0],cases[0].request,scans(wasm,cases[0],{complete:false})));
  assert.throws(()=>evaluate(riskFixture('SELL','maker',{spent:true})));
  assert.throws(()=>evaluate(riskFixture('SELL','maker',{wrongAmount:true})));
  assert.throws(()=>evaluate(riskFixture('SELL','maker',{wrongScript:true})));
  const pair=scans(wasm,cases[0]);assert.throws(()=>evaluate(cases[0],cases[0].request,pair.reverse()));
  assert.throws(()=>wasm.assess_swap_reveal(JSON.stringify(cases[0].context),JSON.stringify(cases[0].request),{},{}));
});
test('WASM refuses weakening each signed risk floor and unknown mempool or RBF capability',()=>{
  for(const field of ['min_confirmations','mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin']){const q=structuredClone(cases[0].request);q.policy.first[field]='0';assert.throws(()=>evaluate(cases[0],q),field);}
  for(const field of ['require_mempool','require_replacement']){const q=structuredClone(cases[0].request);q.policy.second[field]=true;assert.throws(()=>evaluate(cases[0],q),field);}
});
test('WASM enforces UTC uncertainty, age, latest reveal, MTP and both lock-gap budgets',()=>{
  assert.throws(()=>evaluate(riskFixture('SELL','maker',{mtpNearRefund:true})));
  for(const change of [q=>q.utc_lower='1800000003',q=>q.utc_upper='1800000004',q=>q.policy.first.confirmation_budget='7000',q=>q.policy.second.mtp_lag='7000',q=>q.policy.first.mtp_advance='7000',q=>q.policy.latest_reveal='1800001001',q=>q.policy.max_clock_uncertainty='3',q=>q.policy.first.confirmation_budget='18446744073709551615',q=>q.policy.second.min_chainwork_delta='5',q=>q.policy.first.min_confirmations='3']){const q=structuredClone(cases[0].request);change(q);assert.throws(()=>evaluate(cases[0],q));}
  const stale=structuredClone(cases[0]);stale.context.now_utc='1800000041';stale.request.utc_lower='1800000040';stale.request.utc_upper='1800000042';
  const old=scans(wasm,cases[0]);assert.throws(()=>evaluate(stale,stale.request,old),/stale/);
  const late=structuredClone(cases[0]);late.context.now_utc='1800001000';late.request.utc_lower='1800000999';late.request.utc_upper='1800001001';
  for(const l of Object.values(late.legs))l.evidence.observed_at_utc='1800001000';assert.throws(()=>evaluate(late));
});
test('WASM binds notice signatures, exact outpoints, READY linkage and original expiry',()=>{
  const c=cases[0];
  for(const change of [b=>b.payload.txid='ab'.repeat(32),b=>b.payload.vout='1',b=>b.payload.amount='1',b=>b.payload.script_hash='ab'.repeat(32),b=>b.payload.agreement_id='ab'.repeat(32),b=>b.payload.ready_events.reverse(),b=>b.network_context='ab'.repeat(32),b=>b.created_at='1800000400']){const q=structuredClone(c.request);q.first_notice=signRiskEvent(q.first_notice,change);assert.throws(()=>evaluate(c,q));}
  const q=structuredClone(c.request);q.first_notice.signature='00'.repeat(64);assert.throws(()=>evaluate(c,q));
});
test('transport expiry preserves funded-trade observation and expiry cannot outlive scan or local risk limits',()=>{
  const c=structuredClone(cases[0]);c.context.now_utc='1800000301';c.request.utc_lower='1800000300';c.request.utc_upper='1800000302';
  for(const leg of Object.values(c.legs))leg.evidence.observed_at_utc=c.context.now_utc;
  c.request.policy.first.max_age='60';c.request.policy.second.max_age='60';
  let r=evaluate(c);assert.equal(r.expires_at_utc,'1800000331');assert.equal(r.first.notice_event_id,c.request.first_notice.event_id);assert.equal(r.secret_exposure_authorized,false);
  c.request.policy.second.max_age='5';r=evaluate(c);assert.equal(r.expires_at_utc,'1800000306');
  c.request.policy.latest_reveal='1800000304';r=evaluate(c);assert.equal(r.expires_at_utc,'1800000303');
});
test('WASM refuses numeric ambiguity, unknown fields, peer authority flags and excessive amounts or fees',()=>{
  for(const change of [q=>q.policy.first.max_age=30,q=>q.policy.first.max_age='030',q=>q.policy.first.max_age='18446744073709551616',q=>q.policy.first.min_confirmations='4294967296',q=>q.policy.unspent=true,q=>q.policy.first.mempool=true,q=>q.utc_upper=1800000002,q=>q.policy.first_fee_budget='1001',q=>q.policy.second_fee_budget='0',q=>q.policy.max_first_amount='99999999']){const q=structuredClone(cases[0].request);change(q);assert.throws(()=>evaluate(cases[0],q));}
});

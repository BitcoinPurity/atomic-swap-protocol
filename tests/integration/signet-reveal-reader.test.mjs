import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';
import {useSignetDemoWallets} from '../../web/dist/signet-demo-state.js';
useSignetDemoWallets();

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const activation=JSON.parse(readFileSync(new URL('../../specs/chain-profiles/signet-activation-coinbases.json',import.meta.url)));
const checkpoint=JSON.parse(readFileSync(new URL('../../specs/chain-profiles/signet-header-checkpoint.json',import.meta.url))).recent_header_hex;
const market=JSON.parse(wasm.public_signet_market_profile());
const chains=['bitcoin','purity'],names=['first','second'],now='1792404000',height='327022';
const ids={trade_id:'11'.repeat(32),agreement_id:'12'.repeat(32)};
const context={accept:{event_id:'13'.repeat(32),payload:{...ids,settlement:Object.fromEntries(names.map((name,i)=>[
  name,{chain_profile:market.profiles[chains[i]].id,amount:'100000',refund_locktime:String(1792500000-i*1000)},
]))}}};
const notices=names.map((leg,i)=>({event_id:String(i+2).repeat(64),
  payload:{...ids,leg,txid:String(i+4).repeat(64),vout:'0',script_hash:String(i+6).repeat(64)}}));
const request={review:{first_notice:notices[0],second_notice:notices[1],utc_lower:now,utc_upper:String(Number(now)+2),
  policy:{first:{},second:{},first_fee_budget:'1000',second_fee_budget:'1000',latest_reveal:'1792404100'}},
first_funding_wtxid:'88'.repeat(32),second_funding_wtxid:'99'.repeat(32)};
const sha256=bytes=>createHash('sha256').update(bytes).digest();
const fundingRaw=notices.map(({payload})=>'0200000001'+'21'.repeat(32)+'0000000000ffffffff01a086010000000000220020'+payload.script_hash+'00000000');
const fundingIds=fundingRaw.map(raw=>sha256(sha256(Buffer.from(raw,'hex'))).reverse().toString('hex'));

async function pair({afterEval,beforeBlock,driftAfterEval=false,missing=false,indexed=false,demo=false,spent=false,work}={}){
  const reads=[],released=[],opened=[],readers=[];
  let evaluated=0,clock=now;
  class Path {
    static from_electrum_headers(chain,raw){
      const path=new Path();
      path.chain=chain;
      path.inner=wasm.BrowserSignetHeaderPath.from_electrum_headers(chain,raw);
      return path;
    }
    static from_electrum_window(chain,height,raw){
      const path=new Path();
      path.chain=chain;
      path.inner=wasm.BrowserSignetHeaderPath.from_electrum_window(chain,height,raw);
      return path;
    }
    tip(){return this.inner.tip();}
    verified_block_hash(...args){return this.inner.verified_block_hash(...args);}
    work_from(...args){return work?.toString(16).padStart(64,'0')??this.inner.work_from(...args);}
    start_script_scan(script,start,age,observed){
      assert.equal(observed,now);
      const inner=this.inner.start_script_scan(script,start,age,observed),chain=this.chain;
      opened.push(chain);
      return {inner,load_electrum_history:raw=>{
        if (!demo) return inner.load_electrum_history(raw);
        const i=chains.indexOf(chain);
        assert.deepEqual(JSON.parse(raw),[{txid:fundingIds[i],height,block_hash:activation[chain].block_hash,tx_hex:fundingRaw[i]}]);
        inner.load_electrum_history(raw);
      },finish:at=>inner.finish(at),
        free(){released.push(chain);inner.free();}};
    }
    free(){this.inner.free();}
  }
  let snapshots;
  const verifier={BrowserSignetHeaderPath:Path,inspect_electrum_script_history:wasm.inspect_electrum_script_history,assess_signet_swap_reveal(ctx,raw,...scans){
    assert.deepEqual(JSON.parse(ctx),{...context,now_utc:clock});
    const input=JSON.parse(raw),review=input.review;
    const result={format:'purity-signet-reveal-review-v1',network:'signet',decision:'passes_declared_fixed_path_assumptions',
      ...ids,accept_event_id:context.accept.event_id,policy:review.policy,utc_lower:review.utc_lower,utc_upper:review.utc_upper,
      checked_at_utc:review.utc_upper,expires_at_utc:'1792404020',fee_assumption:'declared-budget-only',
      utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false,secret_exposure_authorized:false};
    for(const [i,name] of names.entries()){
      const scan=JSON.parse(scans[i].finish(clock)),snap=snapshots[i],notice=review[name+'_notice'],terms=context.accept.payload.settlement[name];
      assert.equal(scan.tip_hash,snap.tip_hash);
      if(demo)assert.equal(scan.matches[0].wtxid,input[name+'_funding_wtxid']);
      result[name]={chain_profile:terms.chain_profile,tip_hash:snap.tip_hash,tip_height:snap.height,tip_chainwork:snap.segment_work,
        mtp:snap.mtp,observed_at_utc:snap.observed_at_utc,funding_txid:notice.payload.txid,funding_wtxid:input[name+'_funding_wtxid'],
        funding_vout:'0',funding_block:snap.tip_hash,funding_height:height,amount_sat:terms.amount,script_pubkey:scan.script_pubkey,
        confirmations:'1',chainwork_delta:String(work===undefined?BigInt('0x'+snap.segment_work):work<2n**64n?work:2n**64n-1n),
        refund_locktime:terms.refund_locktime,declared_fee_budget:'1000',notice_event_id:notice.event_id};
    }
    evaluated++;
    return JSON.stringify(afterEval?.(result,value=>{clock=value;})??result);
  }};
  try{
    for(const chain of chains){
      const {block_hash,header_hex}=activation[chain];
      readers.push(new BrowserSignetReader({chain,electrum:true,max_tip_age_seconds:'7200',demo_trust_electrum:demo},verifier,
        async(url,init)=>{
          const q=JSON.parse(init.body),frame={chain,activation_block_hash:block_hash,tip_height:Number(height),tip_hash:block_hash};
          reads.push({chain,q,url});
          if(url==='/electrum/signet/window')return Response.json({...frame,headers_hex:checkpoint.join('')+header_hex});
          if(demo&&url==='/electrum/signet/raw')return Response.json({...frame,txid:q.txid,tx_hex:fundingRaw[chains.indexOf(chain)]});
          if(demo&&url==='/electrum/signet/status'){
            assert.equal(q.vout,0);
            clock='1792404008';
            return Response.json({...frame,txid:q.txid,scripthash:q.scripthash,height:Number(height),block_hash,
              mempool:false,vout:0,available:!spent||chain==='bitcoin'});
          }
          if(url==='/electrum/signet/headers'&&q.tip_only)return Response.json({...frame,
            tip_hash:driftAfterEval&&evaluated&&chain==='bitcoin'?'ff'.repeat(32):block_hash,
            headers_hex:null});
          assert.equal(url,'/electrum/signet/history');
          assert.equal(q.height,Number(height));
          beforeBlock?.(chain,value=>{clock=value;});
          if(missing&&chain==='purity')return new Response(null,{status:502});
          return Response.json({...frame,height:Number(height),scripthash:q.scripthash,transactions:[]});
        },()=>clock));
    }
    snapshots=await Promise.all(readers.map(reader=>indexed?reader.getWatchSnapshot(height):reader.getVerifiedSnapshot()));
    reads.length=0;
    const assessment=structuredClone(request);
    if(demo)for(const [i,name] of names.entries()){
      assessment.review[name+'_notice'].payload.txid=fundingIds[i];
      assessment[name+'_funding_wtxid']=fundingIds[i];
    }
    const assess=(options={})=>readers[0].assessSwapReveal(options.first??snapshots[0],options.other??readers[1],options.second??snapshots[1],
      JSON.stringify(context),JSON.stringify(assessment),options.heights??{first:height,second:height},options.signal);
    return {assess,readers,snapshots,reads,opened,released,setClock:value=>{clock=value;},
      close:()=>readers.forEach(reader=>reader.close())};
  }catch(error){readers.forEach(reader=>reader.close());throw error;}
}

test('Signet demo checks both exact funding outpoints before starting the signed clock window',async()=>{
  const p=await pair({demo:true});
  try{
    const review=await p.assess();
    assert.equal(review.utc_lower,'1792404008');
    assert.equal(review.utc_upper,'1792404010');
    assert.deepEqual(p.reads.map(({url})=>url).sort(),[
      '/electrum/signet/raw','/electrum/signet/raw','/electrum/signet/status','/electrum/signet/status',
    ]);
    assert.equal(p.released.length,2);
  }finally{p.close();}
  const spent=await pair({demo:true,spent:true});
  try{await assert.rejects(spent.assess(),/unspent/);}finally{spent.close();}
});

for(const indexed of [false,true])test(`Signet dual reveal ${indexed?'uses bounded watch positions and':'reads pin both scans,'} verifies bindings and keeps locators local`,async()=>{
  const p=await pair({indexed});
  try{
    const result=await p.assess();
    assert.equal(result.first.funding_wtxid,request.first_funding_wtxid);
    assert.equal(result.secret_exposure_authorized,false);
    assert([result,result.first,result.second,result.policy,result.policy.first].every(Object.isFrozen));
    assert.deepEqual(p.opened,chains);
    assert.deepEqual(p.released,[...chains].reverse());
    assert.deepEqual(p.reads.filter(({url})=>url==='/electrum/signet/history').map(({chain})=>chain).sort(),chains);
    for(const {q} of p.reads)for(const notice of notices)assert(!JSON.stringify(q).includes(notice.payload.txid));
    for(const chain of chains)assert.equal(p.reads.filter(row=>row.chain===chain&&row.url==='/electrum/signet/headers').length,2);
  }finally{p.close();}
});

test('a reveal review accepts the capped work of mainnet-sized blocks',async()=>{
  // One recorded Bitcoin mainnet block already has more work than the reported u64 can hold.
  for(const work of [2n**64n-1n,2n**64n,547530165750508549308877n]){
    const p=await pair({work});
    try{assert.equal((await p.assess()).first.chainwork_delta,String(2n**64n-1n));}finally{p.close();}
    const wrong=await pair({work,afterEval:r=>({...r,first:{...r.first,chainwork_delta:String(2n**64n-2n)}})});
    try{await assert.rejects(wrong.assess(),/binding/);}finally{wrong.close();}
  }
});

test('Signet reveal reader rejects foreign, same-chain and out-of-path inputs before network reads',async()=>{
  const p=await pair();
  try{
    await assert.rejects(p.assess({first:{...p.snapshots[0]}}),/snapshot/);
    await assert.rejects(p.assess({other:p.readers[0],second:p.snapshots[0]}),/distinct/);
    await assert.rejects(p.assess({heights:{first:'327021',second:height}}),/height/);
    p.setClock('1792404003');
    await assert.rejects(p.assess(),/UTC window/);
    assert.equal(p.reads.length,0);
  }finally{p.close();}
});

test('long contract histories do not use up the signed clock window',async()=>{
  let waiting=0;
  const p=await pair({beforeBlock:(_,clock)=>{waiting++;clock('1792404008');}});
  try{
    const review=await p.assess();
    assert.equal(waiting,2);
    assert.deepEqual([review.utc_lower,review.utc_upper],['1792404008','1792404010']);
  }finally{p.close();}
});

test('Signet reveal readers free both scans on failed reads, clock drift, cancellation and changed tip',async()=>{
  const cancel=new AbortController();
  for(const [config,signal,pattern] of [
    [{missing:true},undefined,/Electrum history/],
    [{beforeBlock:(chain,clock)=>{if(chain==='purity')clock('1792403999');}},undefined,/clock/],
    [{afterEval:(_,clock)=>{clock('1792404003');}},undefined,/UTC window/],
    [{afterEval:()=>{cancel.abort();}},cancel.signal,/cancelled/],
    [{driftAfterEval:true},undefined,/tip changed/],
    [{afterEval:r=>({...r,second:{...r.second,funding_wtxid:'ee'.repeat(32)}})},undefined,/binding/],
  ]){
    const p=await pair(config);
    try{
      await assert.rejects(p.assess({signal}),pattern);
      assert.deepEqual(p.opened,config.missing||config.beforeBlock ? [] : chains);
      assert.deepEqual(p.released,[...p.opened].reverse());
    }finally{p.close();}
  }
});

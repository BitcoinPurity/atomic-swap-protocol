import {contractElectrumEnvelope} from '../helpers/funding-observation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
import {settlementFixture,settlementHistoryInputs} from '../helpers/settlement-review.mjs';
import {branchEnvelope,readerConfig} from '../helpers/isolation-reader.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.withSettlementReview,'function','compiled paired reader'));
test('settlement refuses legacy snapshots before fetching any blocks or transactions',async()=>{
 await assert.rejects(()=>setup('SELL','maker',undefined,true),/requires Electrum/);
});
test('Electrum settlement verifies both confirmed spends against the agreement and refund maturity without blocks',async()=>{
  for(const refund of [false,true]){
    const branch=refund?'refund':'redeem',c=settlementFixture(w,'SELL','maker',[branch,branch]),calls=[];
    let eligible=true;
    const readers=Object.fromEntries(['first','second'].map(name=>{
      const b=c.f.legs[name],funding=c.f.candidates[name].final,spend=c.spends[name],hashes=b.headers.map(hash),height=String(b.tipHeight);
      const mtp=at=>{const times=b.headers.slice(Math.max(0,at-10),at+1).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)).sort((a,b)=>a-b);return String(times[Math.floor(times.length/2)]);};
      const tip={hash:hashes.at(-1),height,mtp:mtp(b.tipHeight),block_time:String(Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)),
        chainwork:(BigInt(height)*2n+2n).toString(16).padStart(64,'0'),observed_at_utc:c.f.now};
      const fundingHeight=b.transactions.findIndex(row=>row.includes(funding.signed_tx_hex))+1;
      const indexed=(txid,raw,at)=>({txid,wtxid:hash(raw),tx_hex:raw,location:{status:'confirmed',block_hash:hashes[at],
        height:String(at),confirmations:String(b.tipHeight-at+1)}});
      return [name,new BrowserChainBackend(readerConfig(b),w,async(_url,options)=>{
        const q=JSON.parse(options.body);calls.push(q.op);let result;
        if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:b.tipHeight,bestblockhash:tip.hash};
        else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:height,positions:q.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};
        else if(q.op==='electrum_script_history')result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:q.script_pubkey,from_height:q.from_height,
          next_height:String(b.tipHeight+1),transactions:[{txid:funding.txid,tx_hex:funding.signed_tx_hex,height:String(fundingHeight),block_hash:hashes[fundingHeight]},
            {txid:spend.txid,tx_hex:spend.raw,height,block_hash:tip.hash}]};
        else if(q.op==='electrum_outpoint'){
          assert.deepEqual([q.txid,q.vout],[funding.txid,'0']);
          result={format:'regtest-electrum-outpoint-v1',tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,available:false,
            funding:indexed(funding.txid,funding.signed_tx_hex,fundingHeight),spender:indexed(spend.txid,spend.raw,b.tipHeight),
            spend_parent_mtp:eligible?mtp(b.tipHeight-1):c.f.context.accept.payload.settlement[name].refund_locktime};
        }else assert.fail(`unexpected settlement query ${q.op}`);
        return Response.json({version:'experimental-1',network:'regtest',profile:profileId(b.profile),result});
      },()=>c.f.now)];
    }));
    const snapshots=await Promise.all(Object.values(readers).map(reader=>reader.getVerifiedSnapshot()));
    const terms=c.f.context.accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'};
    const bindings=Object.fromEntries(Object.entries(c.bindings).map(([name,binding])=>[name,JSON.stringify(binding)]));
    const read=history=>readers.first.withSettlementReview(snapshots[0],readers.second,snapshots[1],JSON.stringify(c.f.context),c.actor,
      bindings,{first:'1',second:'1'},{policy:{first:chain,second:chain,max_clock_uncertainty:'2',max_first_amount:terms.first.amount,
        max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'},(_review,result)=>result,undefined,history);
    const result=await read();
    assert.equal(result.outcome,refund?'refunded':'redeemed');
    assert.equal(result.first.spend.txid,c.spends.first.txid);
    assert.equal(result.second.spend.txid,c.spends.second.txid);
    assert.equal(result.inventory_release_authorized,false);
    const {history}=settlementHistoryInputs(c);
    const prior=c.f.legs.first.headers.slice(0,-1);
    history.first.prior_tip={tip_hash:hash(prior.at(-1)),tip_height:String(prior.length-1),
      tip_chainwork:(BigInt(prior.length)*2n).toString(16).padStart(64,'0'),observed_at_utc:c.f.now};
    const reviewed=await read(history);
    assert.equal(reviewed.reorg_history,'verified_supplied_recorded_paths');
    assert.equal(reviewed.first_verified_reorg_floor,'0');
    const displaced=structuredClone(history);
    displaced.first.prior_tip.tip_hash='ab'.repeat(32);
    await assert.rejects(()=>read(displaced));
    const differentSpend=structuredClone(history);
    differentSpend.first.anchors[0].spending_txid='ab'.repeat(32);
    await assert.rejects(()=>read(differentSpend));
    if(refund){eligible=false;await assert.rejects(read);}
    assert(calls.every(op=>['tip','electrum_positions','electrum_script_history','electrum_outpoint'].includes(op)));
  }
});
async function setup(side='SELL',party='maker',branches=['redeem','redeem'],legacy=false){
 const c=settlementFixture(w,side,party,branches),{f}=c,bindings=Object.fromEntries(Object.entries(c.bindings).map(([name,binding])=>[name,JSON.stringify(binding)]));
 const signed=JSON.parse(w.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.context.now_utc));
 const calls=[],counts={legs:0,leg_frees:0,reviews:0,review_frees:0};let hook=async(_q,_n,v)=>v;
 const native={...w,create_browser_electrum_settlement_leg(...a){const p=w.create_browser_electrum_settlement_leg(...a);counts.legs++;const free=p.free.bind(p);p.free=()=>{counts.leg_frees++;free();};return p;},BrowserSettlementReview:class extends w.BrowserSettlementReview{constructor(...a){super(...a);counts.reviews++;}free(){counts.review_frees++;super.free();}}};
 const readers=Object.fromEntries(['first','second'].map(n=>[n,new BrowserChainBackend(readerConfig(f.legs[n]),native,async(_url,o)=>{
  const q=JSON.parse(o.body);calls.push({name:n,...q});
  if(legacy)assert.equal(q.op,'tip');
  const envelope=legacy?branchEnvelope(f.legs[n])(q):contractElectrumEnvelope(w,f.legs[n],f.now,{script_pubkey:signed[n].script_pubkey,txid:f.candidates[n].final.txid},q);
  const value=await hook(q,n,envelope,o.signal);
  return new Response(typeof value==='string'?value:JSON.stringify(value),{headers:{'content-type':'application/json'}});
 },()=>f.now)]));
 const snapshots={first:await readers.first.getVerifiedSnapshot(),second:await readers.second.getVerifiedSnapshot()};calls.length=0;
 const t=f.context.accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'},parameters={policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:t.first.amount,max_second_amount:t.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'};
 return {f,readers,snapshots,bindings,counts,calls,parameters,native,onRead:h=>hook=h,read(consume=(_r,s)=>s,signal,history){return readers.first.withSettlementReview(snapshots.first,readers.second,snapshots.second,JSON.stringify(f.context),f.context.order.author_pubkey,bindings,{first:'1',second:'1'},parameters,consume,signal,history);}};
}
test('paired native Electrum reads verify confirmed redeem/refund in all side and role combinations without uploads',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){
  const e=await setup(side,party,[branch,branch]);let borrowed;
  const r=await e.read((p,s)=>{borrowed=p;assert(Object.isFrozen(s.first.spend));return s;});
  assert.equal(r.outcome,branch==='redeem'?'redeemed':'refunded');assert.equal(r.inventory_release_authorized,false);assert.equal(r.reorg_history,'caller_must_verify');
  assert.deepEqual(e.counts,{legs:2,leg_frees:2,reviews:1,review_frees:1});assert.throws(()=>borrowed.finish(e.f.now));
  assert.equal(e.calls.filter(q=>q.op==='electrum_outpoint').length,2);assert(e.calls.every(q=>['tip','electrum_positions','electrum_outpoint','electrum_script_history'].includes(q.op)));assert(e.calls.every(q=>!Object.hasOwn(q,'raw')));
 }
});
test('invalid binding and foreign snapshot fail before any endpoint request',async()=>{
 for(const mode of ['signature','leg','snapshot']){
  const e=await setup();if(mode==='signature'){const b=JSON.parse(e.bindings.first);b.event.signature='00'.repeat(64);e.bindings.first=JSON.stringify(b);}if(mode==='leg')e.bindings.first=e.bindings.second;if(mode==='snapshot')e.snapshots.first={...e.snapshots.first};
  await assert.rejects(e.read());assert.deepEqual(e.calls,[]);assert.equal(e.counts.legs,0);
 }
});
test('settlement queries both independent chains while the first outpoint request is pending',async()=>{
 const e=await setup(),stop=new AbortController();
 let release,firstPending=false,secondStarted=false;
 const firstBlock=new Promise(resolve=>{release=resolve;});
 const fallback=setTimeout(()=>{release();stop.abort();},1500);
 e.onRead(async(q,n,v)=>{
  if(q.op==='electrum_outpoint'&&n==='first'&&!firstPending){firstPending=true;await firstBlock;}
  if(q.op==='electrum_outpoint'&&n==='second'&&!secondStarted){secondStarted=true;assert.equal(firstPending,true);release();}
  return v;
 });
 try{
  const result=await e.read(undefined,stop.signal);
  assert.equal(result.outcome,'redeemed');assert.equal(secondStarted,true);
  assert.equal(e.calls.filter(q=>q.op==='electrum_outpoint').length,2);
  assert.equal(e.counts.legs,2);assert.equal(e.counts.leg_frees,2);
 }finally{clearTimeout(fallback);release();}
});

test('settlement looks up the script history and outpoint concurrently before creating the proof',async()=>{
 const e=await setup(),stop=new AbortController();
 let release,started=false,overlapped=false;
 const pending=new Promise(resolve=>{release=resolve;});
 const fallback=setTimeout(()=>{stop.abort();release();},1500);
 e.onRead(async(q,n,v)=>{
  if(n==='first'&&q.op==='electrum_script_history'){started=true;await pending;}
  if(n==='first'&&q.op==='electrum_outpoint'){overlapped=started;release();}
  return v;
 });
 try{
  assert.equal((await e.read(undefined,stop.signal)).outcome,'redeemed');
  assert.equal(overlapped,true);
  assert.equal(e.counts.legs,e.counts.leg_frees);
 }finally{clearTimeout(fallback);release();}
});

test('failed Electrum read cancels the other chain request and releases all handles',async()=>{
 const e=await setup(),stop=new AbortController();let started,failed=false,cancelled=false,consumed=false;
 const waiting=new Promise(resolve=>{started=resolve;});
 const fallback=setTimeout(()=>{started();stop.abort();},1500);
 e.onRead(async(q,n,v,signal)=>{
  if(q.op!=='electrum_outpoint')return v;
  if(n==='first'){await waiting;if(stop.signal.aborted)throw Error('serial scan');failed=true;throw Error('first chain failed');}
  await new Promise((_,reject)=>{
   const cancel=()=>{cancelled=true;reject(Error('peer request cancelled'));};
   if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true});
   started();
  });
 });
 try{
  await assert.rejects(e.read(()=>{consumed=true;},stop.signal),/first chain failed/);
  assert.equal(failed,true);assert.equal(cancelled,true);assert.equal(consumed,false);
  assert.equal(e.counts.legs,0);assert.equal(e.counts.leg_frees,0);
 }finally{clearTimeout(fallback);started();}
});

test('both Electrum readers debit the same cumulative response budget',async()=>{
 const e=await setup(),reads={first:0,second:0};let consumed=false;
 e.onRead(async(q,n,v)=>{
  if(['electrum_script_history','electrum_outpoint'].includes(q.op)){reads[n]++;return JSON.stringify(v)+' '.repeat(q.op==='electrum_script_history'?7_000_000:11_000_000);}
  return v;
 });
 await assert.rejects(e.read(()=>{consumed=true;}),/cumulative recovery read budget exceeded/);
 assert.ok(reads.first>0&&reads.second>0);assert.equal(consumed,false);
 assert.equal(e.counts.legs,e.counts.leg_frees);
});
test('changes to either current tip, wrong witness, mixed branches and callback failure free every native proof',async()=>{
 for(const mode of ['first_tip','second_tip','witness','mixed','callback','cancel']){
  const e=await setup('SELL','maker',mode==='mixed'?['redeem','refund']:undefined),stop=new AbortController();let consumed=0;
  e.onRead(async(q,n,v)=>{if(n==='second'&&q.op==='electrum_outpoint'){if(mode==='first_tip')mineFundingObservation(e.f,'first',{funding:false});if(mode==='second_tip')mineFundingObservation(e.f,'second',{funding:false});if(mode==='witness')v.result.spender.tx_hex+='00';if(mode==='cancel')stop.abort();}return v;});
  await assert.rejects(e.read(()=>{consumed++;if(mode==='callback')throw Error('application declined');},stop.signal));
  assert.equal(consumed,mode==='callback'?1:0);assert.equal(e.counts.legs,e.counts.leg_frees);assert.equal(e.counts.reviews,e.counts.review_frees);
 }
});
test('immutable policy, monotonic clocks and callback tip recheck preserve the read-only scope',async()=>{
 for(const mode of ['policy','rewind','after_callback']){
  const e=await setup();const original=structuredClone(e.parameters);
  e.onRead(async(q,n,v)=>{if(n==='second'&&q.op==='electrum_outpoint'){if(mode==='policy')e.parameters.policy.second.min_confirmations='999';if(mode==='rewind')e.f.now=String(BigInt(e.f.now)-1n);}return v;});
  if(mode==='policy'){const r=await e.read();assert.deepEqual(r.policy,original.policy);}else await assert.rejects(e.read(()=>{if(mode==='after_callback')mineFundingObservation(e.f,'first',{funding:false});}));
  assert.equal(e.counts.legs,e.counts.leg_frees);assert.equal(e.counts.reviews,e.counts.review_frees);
 }
});
test('expiry immediately after a leg is constructed cannot leak its native handle',async()=>{
 const e=await setup(),create=e.native.create_browser_electrum_settlement_leg;
 e.native.create_browser_electrum_settlement_leg=(...a)=>{const p=create(...a);e.f.now=String(BigInt(e.f.now)+31n);return p;};
 await assert.rejects(e.read());assert.equal(e.counts.legs,1);assert.equal(e.counts.leg_frees,1);assert.equal(e.counts.legs,e.counts.leg_frees);
});

async function recorded(e){
 const s=await e.read(),history={};
 for(const n of ['first','second']){const tip=e.snapshots[n].tip,spend=s[n].spend;
  history[n]={anchors:[{spending_txid:spend.txid,spending_block:spend.block_hash,spending_height:spend.height,
   tip:{tip_hash:tip.tip_hash,tip_height:tip.height,tip_chainwork:tip.chainwork,observed_at_utc:tip.observed_at_utc}}],prior_tip:null,prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'};
 }e.calls.length=0;return history;
}
test('reader checks recorded transaction positions before its immutable callback without uploading local history',async()=>{
 const e=await setup(),history=await recorded(e);let borrowed;
 const s=await e.read((p,s)=>{borrowed=p;assert.equal(s.reorg_history,'verified_supplied_recorded_paths');assert(Object.isFrozen(s));return s;},undefined,history);
 assert.equal(s.first_verified_reorg_floor,'0');assert.equal(s.history_scope,'supplied_records_only');assert.equal(s.inventory_release_authorized,false);
 assert(e.calls.every(q=>['tip','electrum_positions','electrum_script_history','electrum_outpoint'].includes(q.op)&&!Object.hasOwn(q,'raw')&&!Object.hasOwn(q,'history')));assert.throws(()=>borrowed.finish(e.f.now));
});
test('reader rejects an old branch even with an increased reorg budget before callback',async()=>{
 const e=await setup();for(let i=0;i<3;i++)mineFundingObservation(e.f,'first',{funding:false});e.snapshots.first=await e.readers.first.getVerifiedSnapshot();
 const history=await recorded(e),b=e.f.legs.first;const height=b.tipHeight-3;
 b.headers=b.headers.slice(0,height+1);b.blocks=b.blocks.slice(0,height);b.transactions=b.transactions.slice(0,height);b.tipHeight=height;
 mineFundingObservation(e.f,'first',{funding:false,timestamp:Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)+601});
 for(let i=0;i<3;i++)mineFundingObservation(e.f,'first',{funding:false});e.snapshots.first=await e.readers.first.getVerifiedSnapshot();
 let called=0;await assert.rejects(e.read(()=>called++,undefined,history));assert.equal(called,0);
 e.parameters.first_recent_reorg_depth='3';e.parameters.policy.first.max_recent_reorg_depth='3';await assert.rejects(e.read(()=>called++,undefined,history));assert.equal(called,0);assert(!e.calls.some(q=>['header','block'].includes(q.op)));
 assert.equal(e.counts.legs,e.counts.leg_frees);assert.equal(e.counts.reviews,e.counts.review_frees);
});
test('missing historical position, altered anchor, cancellation and current tip changes yield no history callback',async()=>{
 for(const mode of ['missing','corrupt','cancel','tip']){
  const e=await setup(),history=await recorded(e),stop=new AbortController();let called=0;
  const historicalHeight=history.first.anchors[0].tip.tip_height;
  mineFundingObservation(e.f,'first',{funding:false});e.snapshots.first=await e.readers.first.getVerifiedSnapshot();
  e.onRead(async(q,n,v)=>{
   if(n==='first'&&q.op==='electrum_positions'&&q.heights.includes(historicalHeight)){
    if(mode==='missing')v.result.positions.pop();
    if(mode==='corrupt')v.result.positions.find(row=>row.height===historicalHeight).block_hash='bb'.repeat(32);
    if(mode==='cancel')stop.abort();
    if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});
   }
   return v;
  });
  await assert.rejects(e.read(()=>called++,stop.signal,history));assert.equal(called,0);assert.equal(e.counts.legs,e.counts.leg_frees);assert.equal(e.counts.reviews,e.counts.review_frees);
 }
});
test('reader clones recorded history before I/O and retains native digest against callback replacement',async()=>{
 const e=await setup(),history=await recorded(e);e.onRead(async(q,n,v)=>{if(n==='first'&&q.op==='tip')history.first.anchors=[];return v;});
 const s=await e.read(undefined,undefined,history);assert.equal(s.reorg_history,'verified_supplied_recorded_paths');assert.equal(history.first.anchors.length,0);
});

test('reader includes all independent prior paths and multiple observations of the same spend',async()=>{
 const e=await setup(),history=await recorded(e);mineFundingObservation(e.f,'first',{funding:false});e.snapshots.first=await e.readers.first.getVerifiedSnapshot();
 const t=e.snapshots.first.tip,newTip={tip_hash:t.tip_hash,tip_height:t.height,tip_chainwork:t.chainwork,observed_at_utc:t.observed_at_utc};history.first.prior_tips=[newTip];
 const first=await e.read(undefined,undefined,history);assert.equal(first.first_verified_reorg_floor,'0');history.first.anchors.push({...history.first.anchors[0],tip:newTip});
 const r=await e.read(undefined,undefined,history);assert.equal(r.first_verified_reorg_floor,'0');assert.equal(r.reorg_history,'verified_supplied_recorded_paths');assert.equal(e.counts.reviews,e.counts.review_frees);
});

test('settlement rereads both exact spends and checks the live tips on each review',async()=>{
 const e=await setup(),first=await e.read();e.calls.length=0;
 const second=await e.read();
 assert.deepEqual(second,first);
 assert.equal(e.calls.filter(q=>q.op==='block').length,0);
 assert.deepEqual(e.calls.filter(q=>q.op==='electrum_outpoint').map(q=>q.name).sort(),['first','second']);
 assert.ok(['first','second'].every(name=>e.calls.filter(q=>q.op==='tip'&&q.name===name).length>=3));
 assert.deepEqual(e.counts,{legs:4,leg_frees:4,reviews:2,review_frees:2});
 mineFundingObservation(e.f,'second',{funding:false});e.calls.length=0;
 await assert.rejects(e.read(()=>assert.fail('old tip cannot reach the consumer')),/tip changed/);
 assert.ok(e.calls.every(q=>q.op==='tip'));
});

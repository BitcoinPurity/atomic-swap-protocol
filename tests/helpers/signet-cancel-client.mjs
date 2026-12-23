export async function exerciseSignetCancelClient(Reader,wasm,chain,window,hashes,c){
 const ok=(value,message)=>{if(!value)throw Error(message);};
 let mode='stable',uploads=0,callbacks=0;
 const frame={chain,activation_block_hash:hashes[0],tip_hash:hashes[2],tip_height:327024};
 const fetcher=async(url,init)=>{
  const q=JSON.parse(init.body);
  if(url==='/electrum/signet/window')return Response.json({...frame,headers_hex:window});
  if(url==='/electrum/signet/headers'&&q.tip_only)return Response.json({...frame,headers_hex:null});
  if(url==='/electrum/signet/raw')return Response.json({...frame,txid:c.txid,tx_hex:c.signed_tx_hex});
  if(url==='/electrum/signet/position')return Response.json({...frame,txid:c.txid,scripthash:q.scripthash,
   height:null,block_hash:null,mempool:mode!=='pool-missing'});
  ok(url==='/electrum/signet/broadcast','unexpected cancellation query');
  ok(q.raw===c.signed_tx_hex&&q.txid===c.txid&&q.tip_hash===frame.tip_hash&&q.height===frame.tip_height,'wrong cancellation scope uploaded');
  uploads++;
  if(mode==='network')throw Error('fixture response lost after upload');
  const changes={'bad-txid':{txid:'ef'.repeat(32)},'bad-tip':{tip_hash:'ff'.repeat(32)},
   'bad-chain':{chain:chain==='bitcoin'?'purity':'bitcoin'},'bad-activation':{activation_block_hash:'ff'.repeat(32)}};
  return Response.json({...frame,txid:c.txid,state:mode==='unknown'?'unknown':'accepted',...changes[mode]});
 };
 const reader=new Reader({chain,max_tip_age_seconds:'200000'},wasm,fetcher,()=> '1792500000');
 const rejected=async invoke=>{try{await invoke();return false;}catch{return true;}};
 try{
  const tip=await reader.getVerifiedSnapshot(),endpoint=reader.electrumEndpoint;
  const request={raw:c.signed_tx_hex,txid:c.txid,wtxid:c.wtxid,vsize:c.vsize,fee_sat:c.fee_sat};
  ok(c.signed_tx_hex.length>2000,'fixture must exceed the HTLC-only limit');
  const approve=scope=>{callbacks++;ok(Object.isFrozen(scope)&&!Object.hasOwn(scope,'raw')&&scope.txid===c.txid&&scope.wtxid===c.wtxid,'disclosure scope mismatch');};
  const noChange=()=>{};
  const submit=(approval=approve,signal,guard=noChange)=>reader.broadcastFundingCancel(tip,endpoint,request,approval,signal,guard);
  ok(await rejected(()=>reader.preflightFundingCancel(tip,endpoint,{...request,blocks:'6'},approve)),'preflight still reachable');
  ok(await rejected(()=>reader.getFundingCancelPackageHint(tip,endpoint,c.txid)),'unsupported package still reachable');
  for(const mutation of [{raw:c.signed_tx_hex.toUpperCase()},{raw:'00'.repeat(400001)},{txid:'ac'.repeat(32)},{wtxid:'ac'.repeat(32)},{fee_sat:'0'}])
   ok(await rejected(()=>reader.broadcastFundingCancel(tip,endpoint,{...request,...mutation},approve,undefined,noChange)),'invalid request disclosed');
  ok(await rejected(()=>reader.broadcastFundingCancel(tip,'https://retired.example/query',request,approve,undefined,noChange)),'retired endpoint accepted');
  ok(await rejected(()=>reader.broadcastFundingCancel(tip,endpoint,request,approve)),'missing approval guard accepted');
  ok(await rejected(()=>submit(()=>{throw Error('declined');})),'declined callback accepted');
  const aborted=new AbortController();aborted.abort();
  ok(await rejected(()=>submit(approve,aborted.signal)),'cancelled request accepted');
  ok(uploads===0&&callbacks===0,'invalid or cancelled request disclosed');
  let enter,release;const entered=new Promise(r=>enter=r),barrier=new Promise(r=>release=r);
  const pending=submit(async scope=>{approve(scope);enter();await barrier;});
  await entered;ok(uploads===0,'uploaded before disclosure callback completed');release();
  const broadcast=await pending;
  ok(broadcast.source==='signet_electrum_funding_cancel_submission'&&broadcast.state==='accepted'&&Object.isFrozen(broadcast),'broadcast mismatch');
  ok(broadcast.funds_authorized===false&&broadcast.broadcast_authorized===false,'broadcast granted authorization');
  const during=new AbortController();let enterAbort,resumeAbort;const abortEntered=new Promise(r=>enterAbort=r),abortBarrier=new Promise(r=>resumeAbort=r),beforeAbort=uploads;
  const interrupted=submit(async scope=>{approve(scope);enterAbort();await abortBarrier;},during.signal);
  await abortEntered;during.abort();ok(await rejected(()=>interrupted),'pending callback cancellation accepted');
  resumeAbort();await Promise.resolve();ok(uploads===beforeAbort,'cancelled callback disclosed raw after resuming');
  const baseline=uploads;
  ok(await rejected(()=>submit(approve,undefined,()=>{throw Error('stale approval');})),'invalidated approval accepted');
  ok(uploads===baseline,'invalidated approval disclosed raw');
  for(const fault of ['bad-txid','bad-tip','bad-chain','bad-activation','unknown','network']){
   mode=fault;const before=uploads,result=await submit();
   ok(result.state==='unknown'&&uploads===before+1,'uncertain broadcast retried or reported success '+fault);
  }
  mode='stable';const pool=await reader.getFundingCancelMempoolHint(tip,endpoint,c.txid);
  ok(pool.wtxid===c.wtxid&&!Object.hasOwn(pool,'raw')&&Object.isFrozen(pool)&&pool.mempool_sequence===null,'mempool binding mismatch');
  mode='pool-missing';const missing=await reader.getFundingCancelMempoolHint(tip,endpoint,c.txid);
  ok(missing.wtxid===null&&missing.funds_authorized===false&&missing.broadcast_authorized===false,'missing mempool became authorization');
  return {chain,above_htlc_limit:true,no_raw_in_hints:true,no_automatic_retry:true};
 }finally{reader.close();}
}

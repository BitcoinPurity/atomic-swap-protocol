import {signetNegotiation} from './signet-negotiation.mjs';
import {loadTradingPage} from './browser-load-navigation.mjs';

export async function installSignetFundingUI(page,{side='SELL',initiator='maker',party='maker',ready=true,submitFirstFunding=false,inputSource='ordinary',demoElectrum=false}={}){
 const f=signetNegotiation(side,initiator);await loadTradingPage(page);
 const source=await page.evaluate(async({f,initiator,party,ready,submitFirstFunding,inputSource,demoElectrum})=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
  const unlock=new Uint8Array(32).fill(42),wallets={};for(const p of ['maker','taker'])wallets[p]=await W.restore(f.backups[p],new Uint8Array(32).fill(41),unlock,w);
  const market=JSON.parse(w.public_signet_market_profile()),terms=f.contexts.maker.accept.payload.settlement;
  const order=await wallets.maker.stageMakerOrder('a1'.repeat(32),initiator==='maker'?'Initiator':'Participant',{side:f.contexts.maker.order.payload.side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:f.contexts.maker.order.expires_at},()=>true);
  const take=await wallets.taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',{observed_revision:'0',fill_amount:'100000000',expires_at:f.contexts.maker.take.expires_at,constraints:f.contexts.maker.take.payload.constraints},()=>true);
  const accepted=await wallets.maker.stageMakerAccept('a1'.repeat(32),'a2'.repeat(32),take.event_json,{expires_at:f.contexts.maker.accept.expires_at,reservation_deadline:f.contexts.maker.accept.payload.reservation_deadline,first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines},()=>true);
  await wallets.taker.bindTakerAccept('b1'.repeat(32),accepted.event_json,()=>true);
  const contexts={maker:JSON.parse(accepted.context_json),taker:JSON.parse((await wallets.taker.getTakerTake('b1'.repeat(32))).binding.context_json)},trade=contexts.maker.accept.payload.trade_id;
  const policy={max_own_amount:'1000000000000',min_root_depth:'100',min_first_confirmations:'2',min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'30',min_refund_headroom_seconds:'60'};
  const inputPolicy={min_input_depth:'2',intended_min_depth:'100',opposite_min_depth:'6'},fees={fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'10000'};
  const inputs={},funds={},tips={},readers={},calls={proofs:0,preflight:0,broadcast:0},mode={broadcast:'accepted',proof:'good',work:'f'.repeat(64)};
  const rootHeight=inputSource==='ordinary'?'327022':'327023',coinbaseInput=inputSource==='coinbase';
  const creationHeight=inputSource==='ordinary'?'327029':coinbaseInput?rootHeight:'327123';
  for(const p of ['maker','taker']){
   const identity=await wallets[p].getPublic(),leg=p===initiator?'first':'second',t=contexts[p].accept.payload.settlement[leg],chain=t.chain_profile===market.profiles.bitcoin.id?'bitcoin':'purity',txid=(p==='maker'?'31':'32').repeat(32);
   inputs[txid]={party:p,chain,txid,vout:'0',amount_sat:String(BigInt(t.amount)+101000n),script_pubkey:identity[chain].script_pubkey,creation_height:creationHeight,creation_block_hash:'33'.repeat(32),is_coinbase:coinbaseInput,confirmations:String(327131-Number(creationHeight)),chain_status:'no_confirmed_spend',spend:null};
  }
  const locator=p=>({root_height:rootHeight,root_vout:'0',outpoint_txid:(p==='maker'?'31':'32').repeat(32),outpoint_vout:'0',ancestry:coinbaseInput?[]:[{height:creationHeight,txid:(p==='maker'?'31':'32').repeat(32),next_vout:'0'}]});
  const identity=await wallets.maker.getPublic();let currentHeight='327130';const tipTimes=new Map();
  for(const chain of ['bitcoin','purity']){
   readers[chain]={
    async getVerifiedSnapshot(signal){signal?.throwIfAborted();const observed=Math.floor(Date.now()/1000);if(!tipTimes.has(currentHeight))tipTimes.set(currentHeight,observed-100);return tips[chain]={network:'signet',chain,activation_block_hash:identity[chain].activation_block_hash,height:currentHeight,tip_hash:(currentHeight==='327130'?(chain==='bitcoin'?'11':'22'):(chain==='bitcoin'?'55':'66')).repeat(32),mtp:String(tipTimes.get(currentHeight)),observed_at_utc:String(observed),sources:['https://'+chain+'.example/query','https://second-'+chain+'.example/query'],funds_authorized:false};},
    assertCurrentSnapshot(tip){if(tips[chain]!==tip)throw Error('model tip changed');},async recheckVerifiedTip(tip,signal){signal?.throwIfAborted();this.assertCurrentSnapshot(tip);},
    getVerifiedBlockHash(tip,height){this.assertCurrentSnapshot(tip);return height===tip.height?tip.tip_hash:height==='327130'?(chain==='bitcoin'?'11':'22').repeat(32):height==='327131'?'44'.repeat(32):'33'.repeat(32);},
    getVerifiedWorkFrom(tip){this.assertCurrentSnapshot(tip);return mode.work;},
    async discoverConfirmedScript(tip,script,start,signal){signal?.throwIfAborted();this.assertCurrentSnapshot(tip);return {network:'signet',chain,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,matches:Object.values(funds).filter(v=>v.chain===chain&&v.script_pubkey===script),utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false};},
    async verifyIsolatedInput(tip,otherReader,other,request,limits,signal){signal?.throwIfAborted();this.assertCurrentSnapshot(tip);otherReader.assertCurrentSnapshot(other);calls.proofs++;const i=inputs[request.outpoint_txid];if(!i||i.chain!==chain||mode.proof!=='good')throw Error('model input unavailable');return {format:'purity-signet-input-isolation-v1',network:'signet',intended_chain:chain,opposite_chain:other.chain,intended_tip:tip.tip_hash,opposite_tip:other.tip_hash,root_height:request.root_height,intended_root_block:'aa'.repeat(32),opposite_root_block:'bb'.repeat(32),root_txid:coinbaseInput?i.txid:'cc'.repeat(32),opposite_coinbase_txid:'dd'.repeat(32),outpoint_txid:i.txid,outpoint_vout:i.vout,creation_height:i.creation_height,creation_block:i.creation_block_hash,amount_sat:i.amount_sat,script_pubkey:i.script_pubkey,utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false};},
    async getConfirmedOutpoint(tip,script,height,txid,vout,signal){signal?.throwIfAborted();this.assertCurrentSnapshot(tip);const i=inputs[txid]??funds[txid];if(!i||i.chain!==chain||i.script_pubkey!==script||i.creation_height!==height||i.vout!==vout)throw Error('model outpoint mismatch');return {network:'signet',chain,tip_hash:tip.tip_hash,tip_height:tip.height,output:{...i,confirmations:String(BigInt(tip.height)-BigInt(i.creation_height)+1n)},funds_authorized:false,utxo_status:'unknown',mempool_status:'unknown'};},
    async getOutpointStatusHints(tip,txid,vout,signal){signal?.throwIfAborted();this.assertCurrentSnapshot(tip);const i=inputs[txid]??funds[txid];if(!i||i.chain!==chain||i.vout!==vout)throw Error('model hint mismatch');const coin={amount_sat:i.amount_sat,script_pubkey:i.script_pubkey,confirmations:String(BigInt(tip.height)-BigInt(i.creation_height)+1n),coinbase:i.is_coinbase};return tip.sources.map(endpoint=>({source:(demoElectrum||endpoint===mode.publicEndpoint)?'signet_public_outpoint_hint':'signet_core_outpoint_hint',endpoint,txid,vout,tip_hash:tip.tip_hash,tip_height:tip.height,chain_utxo:coin,mempool_utxo:coin,spending_txid:null,mempool_sequence:demoElectrum||endpoint===mode.publicEndpoint?null:'1',funds_authorized:false,broadcast_authorized:false}));},
    async preflightFunding(tip,endpoint,request,save,signal){signal?.throwIfAborted();this.assertCurrentSnapshot(tip);const {raw,blocks,...tx}=request,scope={...tx,endpoint,chain,tip_hash:tip.tip_hash,tip_height:tip.height};await save({...scope,blocks});calls.preflight++;return {source:endpoint===mode.publicEndpoint?'signet_public_funding_policy_hint':'signet_core_policy_hint',...scope,requested_blocks:blocks,estimate:{blocks,sat_per_kvb:'1000'},mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false};},
    async broadcastFunding(tip,endpoint,request,save,signal){signal?.throwIfAborted();this.assertCurrentSnapshot(tip);const {raw,...tx}=request,scope={...tx,endpoint,chain,tip_hash:tip.tip_hash,tip_height:tip.height};await save(scope);calls.broadcast++;if(mode.broadcast==='unknown')throw Error('model response lost after durable attempt');return {source:demoElectrum?'signet_electrum_funding_submission':endpoint===mode.publicEndpoint?'signet_public_funding_submission':'signet_core_funding_submission',...scope,state:'accepted',funds_authorized:false,broadcast_authorized:false};},
    async getFundingMempoolHint(tip,endpoint,txid,signal){signal?.throwIfAborted();this.assertCurrentSnapshot(tip);return {source:demoElectrum?'signet_public_funding_mempool_hint':'signet_core_funding_mempool_hint',endpoint,txid,wtxid:null,tip_hash:tip.tip_hash,tip_height:tip.height,mempool_sequence:demoElectrum?null:'1',funds_authorized:false,broadcast_authorized:false};},
   };
  }
  if(demoElectrum){
   const {PUBLIC_SIGNET_ELECTRUM}=await import('/dist/signet-electrum.js');
   for(const [chain,reader] of Object.entries(readers)){
    const url=PUBLIC_SIGNET_ELECTRUM[chain], snapshot=reader.getVerifiedSnapshot.bind(reader);
    reader.electrumEndpoint=url;reader.demoTrustElectrum=true;
    reader.getVerifiedSnapshot=async(...args)=>Object.assign(await snapshot(...args),{sources:[url]});
    reader.getPublicWalletCoins=async(tip,wallet)=>Object.values(inputs).filter(i=>i.chain===chain&&i.script_pubkey===wallet.script_pubkey)
      .map(i=>({...i,height:i.creation_height,block_hash:i.creation_block_hash}));
    reader.getIndexedTransactionPosition=async()=>({height:null,block_hash:null,mempool:false});
   }
  }
  const watches={};for(const p of ['maker','taker'])watches[p]=await wallets[p].installSwapWatch(f.nonces[p],contexts[p],readers);
  if(ready){
  for(const p of ['maker','taker'])await wallets[p].stageSwapReady(trade,readers,'300');
  for(const p of ['maker','taker']){const outer=await wallets[p].prepareSwapReadyPrivate(trade);await wallets[p==='maker'?'taker':'maker'].recordSwapPeerReady(trade,outer.outer_event_json);}
  }
  const prepare=async p=>{const watch=watches[p],own=await wallets[p].getSwapReady(trade),peer=await wallets[p].getSwapPeerReady(trade);const pair=p===initiator?[JSON.parse(own.event_json),JSON.parse(peer.inner_event_json)]:[JSON.parse(peer.inner_event_json),JSON.parse(own.event_json)];return wallets[p].prepareFunding(watch.ownership[watch.ownership.local_leg].chain,readers,[locator(p)],inputPolicy,{context:contexts[p],leg:watch.ownership.local_leg,...fees,initiator_ready:pair[0],participant_ready:pair[1]});};
  if(ready&&party!==initiator){const first=wallets[initiator],preview=await prepare(initiator);await first.freezeFunding(preview);const signed=await first.stageFundingSignature(preview,policy,()=>true);await first.observeSwapWatch(trade,readers);const notice=await first.stageSwapFundingNotice(trade,'300');
   if(submitFirstFunding){
    const endpoint='https://'+signed.template.chain+'.example/query';
    const preflight=await first.preflightSwapFunding(trade,readers,endpoint,'2',policy,()=>true);
    if(preflight?.status!=='allowed')throw Error('missing first funding preflight');
    const broadcast=await first.broadcastSwapFunding(trade,readers,endpoint,preflight.attempt_id,policy,()=>true);
    if(broadcast?.status!=='accepted')throw Error('missing accepted first funding broadcast');
   }
   await wallets[party].recordSwapPeerFundingNotice(trade,notice.inner_event_json);currentHeight='327132';funds[signed.template.txid]={chain:signed.template.chain,txid:signed.template.txid,wtxid:signed.wtxid,vout:'0',amount_sat:signed.template.htlc_amount,script_pubkey:watches[initiator].ownership.first.script_pubkey,creation_height:'327131',creation_block_hash:'44'.repeat(32),confirmations:'2',is_coinbase:false,chain_status:'no_confirmed_spend',spend:null};}
  const wallet=wallets[party],watch=watches[party];window.fundingHarness={wallet,wallets,watch,trade,readers,contexts,calls,mode,funds,locator:locator(party),inputPolicy,policy,fees,party,initiator,unlock,w,W,owner:wallet,active:null};
  return {trade,wallet_id:wallet.id,role:watch.ownership.role,chain:watch.ownership[watch.ownership.local_leg].chain,fees,policy,inputPolicy,locators:[locator(party)],peer_height:!ready||party===initiator?'':'327131'};
 },{f,initiator,party,ready,submitFirstFunding,inputSource,demoElectrum});
 return source;
}

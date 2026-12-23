import {signetNegotiation} from './signet-negotiation.mjs';
import {signetEvidenceFixture,evidenceNow,checkpointHeaderWindow} from './signet-evidence-fixture.mjs';
import {loadTradingPage} from './browser-load-navigation.mjs';

export async function installWalletSettlement(page,{side='SELL',initiator='maker',party='maker',native=false,inputCount=1,undisclosed=false,unfundedParticipant=false}={}){
 let f;const clock=Date.now;try{Date.now=()=>Number(evidenceNow)*1000;f=signetNegotiation(side,initiator);}finally{Date.now=clock;}
 const fixtures=Object.fromEntries(['bitcoin','purity'].map(chain=>{
  const height=chain==='bitcoin'?327022:327023,{rows,hashes}=signetEvidenceFixture(chain,height);
  return [chain,{height,rows:rows.map(row=>({header_hex:row.header_hex})),hashes}];
 }));
 await loadTradingPage(page);await page.clock.setFixedTime(new Date(Number(evidenceNow)*1000));
 await page.evaluate(async({f,fixtures,side,initiator,party,native,inputCount,undisclosed,unfundedParticipant,checkpointHeaderWindow})=>{
  const [{BrowserSignetWallet:W},w,{BrowserSignetReader:Reader},{canonicalJson}]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/signet-reader.js'),import('/dist/canonical.js')]);await w.default();
  if(typeof W.prototype.reviewSwapSettlement!=='function')throw Error('missing wallet dual-chain settlement');
  const flags={funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false},mode={branch:'redeem',bad:null,onProof:null,onFinish:null},calls=[],resources={created:0,freed:0,spends:0,spendFree:0};
  class ModeledSettlement {
   constructor(raw,a,b,ah,bh,at){
    resources.created++;this.at=at;const request=JSON.parse(raw);calls.push(request);const first=JSON.parse(a.review_contract(request.context_json,request.actor,canonicalJson(request.bindings.first),at)),second=JSON.parse(b.review_contract(request.context_json,request.actor,canonicalJson(request.bindings.second),at)),history={first:JSON.parse(ah.finish(at)),second:JSON.parse(bh.finish(at))};
    this.value={format:'purity-signet-settlement-review-v1',network:'signet',request_id:'77'.repeat(32),trade_id:first.binding.trade_id,agreement_id:first.binding.agreement_id,accept_event_id:first.binding.accept_event_id,local_author_pubkey:request.actor,outcome:mode.branch==='refund'?'refunded':'redeemed',first,second,history,policy:request.policy,utc_lower:request.utc_lower,utc_upper:request.utc_upper,first_verified_reorg_floor:history.first.conservative_reorg_depth,second_verified_reorg_floor:history.second.conservative_reorg_depth,decision:'passes_declared_signet_settlement_assumptions',checked_at_utc:at,expires_at_utc:String([BigInt(first.expires_at_utc),BigInt(second.expires_at_utc),BigInt(history.first.expires_at_utc),BigInt(history.second.expires_at_utc),BigInt(first.observed_at_utc)+BigInt(request.policy.first.max_age),BigInt(second.observed_at_utc)+BigInt(request.policy.second.max_age)].reduce((a,b)=>a<b?a:b)),source_authenticated:false,history_completeness_proved:false,...flags};
   }
   finish(at){mode.onFinish?.();const s=structuredClone(this.value);s.checked_at_utc=at;s.utc_lower=String(BigInt(at)-(BigInt(this.value.utc_upper)-BigInt(this.value.utc_lower)));s.utc_upper=at;if(mode.bad==='point')s.second.funding_txid='ff'.repeat(32);if(mode.bad==='history')s.history.first.tip_hash='ff'.repeat(32);if(mode.bad==='policy')s.policy.first.min_confirmations='0';if(mode.bad==='outcome')s.outcome='refunded';if(mode.bad==='flags')s.receipt_authorized=true;if(mode.bad==='expiry')s.expires_at_utc=String(BigInt(s.expires_at_utc)+1n);if(mode.bad==='raw')s.preimage='00';return canonicalJson(s);}
   free(){resources.freed++;}
  }
  const provider={...w,BrowserSignetSettlementReview:native?w.BrowserSignetSettlementReview:ModeledSettlement},unlock=new Uint8Array(32).fill(42),wallets={};
  for(const p of ['maker','taker'])wallets[p]=await W.restore(f.backups[p],new Uint8Array(32).fill(41),unlock,provider);
  const terms=f.contexts.maker.accept.payload.settlement,order=await wallets.maker.stageMakerOrder('a1'.repeat(32),initiator==='maker'?'Initiator':'Participant',{side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:f.contexts.maker.order.expires_at},()=>true),take=await wallets.taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',{observed_revision:'0',fill_amount:'100000000',expires_at:f.contexts.maker.take.expires_at,constraints:f.contexts.maker.take.payload.constraints},()=>true),accept=await wallets.maker.stageMakerAccept('a1'.repeat(32),'a2'.repeat(32),take.event_json,{expires_at:f.contexts.maker.accept.expires_at,reservation_deadline:f.contexts.maker.accept.payload.reservation_deadline,first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines},()=>true);
  await wallets.taker.bindTakerAccept('b1'.repeat(32),accept.event_json,()=>true);
  const contexts={maker:JSON.parse(accept.context_json),taker:JSON.parse((await wallets.taker.getTakerTake('b1'.repeat(32))).binding.context_json)},trade=contexts.maker.accept.payload.trade_id,readers={},states={};
  for(const chain of ['bitcoin','purity']){
   const x=fixtures[chain],state=states[chain]={stale:false,onBlock:null};
   readers[chain]=new Reader({chain,electrum:true,max_tip_age_seconds:'7200',timeout_ms:10000},w,async(url,init)=>{
    const q=JSON.parse(init.body),tip_height=state.tip?.height??x.height,tip_hash=state.tip?.hash??x.hashes[x.height-327022];
    const frame={chain,activation_block_hash:x.hashes[0],tip_height,tip_hash};
    if(url==='/electrum/signet/window')return Response.json({...frame,headers_hex:[...checkpointHeaderWindow,...(state.tip?.headers??x.rows.slice(0,x.height-327021).map(r=>r.header_hex))].slice(-12).join('')});
    if(url==='/electrum/signet/headers'){
     if(state.windowOnly&&!q.tip_only)throw Error('full Electrum header history requested by settlement');
     if(state.stale&&q.known_tip)throw Error('modeled current tip disappeared');
     return Response.json({...frame,headers_start:327022,headers_hex:q.known_tip===tip_hash?null:x.rows.slice(0,x.height-327021).map(r=>r.header_hex).join('')});
    }
    if(url!=='/electrum/signet/history')throw Error('unexpected Electrum query');
    await state.onBlock?.();
    const transactions = state.confirmFunding && state.fundingTransaction ? [state.fundingTransaction] : [];
    if(state.spendingTransaction)transactions.push(state.spendingTransaction);
    return Response.json({...frame,scripthash:q.scripthash,height:q.height,transactions});
   },()=>String(Math.floor(Date.now()/1000)));
  }
  const watches={};for(const p of ['maker','taker'])watches[p]=await wallets[p].installSwapWatch(f.nonces[p],contexts[p],readers);
  for(const p of ['maker','taker'])await wallets[p].stageSwapReady(trade,readers,'300');
  for(const p of ['maker','taker'])await wallets[p==='maker'?'taker':'maker'].recordSwapPeerReady(trade,(await wallets[p].prepareSwapReadyPrivate(trade)).outer_event_json);
  const bytes=s=>Uint8Array.from(s.match(/../g),v=>parseInt(v,16)),hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join(''),domain='Purity/SignetWallet/v1',format='purity-signet-wallet-frozen-funding-v1',fundings={},notices={};
  const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
  try{for(const p of unfundedParticipant?[initiator]:['maker','taker']){
   const wallet=wallets[p],watch=watches[p],leg=watch.ownership.local_leg,chain=watch.ownership[leg].chain,identity=await wallet.getPublic(),backup=f.backups[p],seedKey=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(41),'HKDF',false,['deriveKey']),backupKey=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(backup.id),info:new TextEncoder().encode(domain+'/'+backup.format)},seedKey,{name:'AES-GCM',length:256},false,['decrypt']),seed=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(backup.iv),additionalData:new TextEncoder().encode(JSON.stringify([domain,backup.format,backup.id,backup.bitcoin_anchor,backup.purity_anchor]))},backupKey,bytes(backup.ciphertext)));
   try{
    const own=JSON.parse((await wallet.getSwapReady(trade)).event_json),peer=JSON.parse((await wallet.getSwapPeerReady(trade)).inner_event_json),pair=p===initiator?[own,peer]:[peer,own],request={leg,inputs:[{txid:(p==='maker'?'42':'43').repeat(32),vout:'1',amount:String(BigInt(watch.ownership[leg].amount_sat)+101000n),script_pubkey:identity[chain].script_pubkey}],change_script:identity[chain].script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',initiator_ready:pair[0],participant_ready:pair[1]};if(inputCount>1){for(let i=1;i<inputCount;i++)request.inputs.push({...request.inputs[0],txid:(100+i).toString(16).padStart(64,'0')});}const context_json=JSON.stringify(contexts[p]),request_json=JSON.stringify(request),template=JSON.parse(w.build_signet_funding_template(chain,context_json,request_json,identity[chain].pubkey)),signed=JSON.parse(w.sign_signet_funding_template(seed,chain,context_json,request_json,template.unsigned_tx_hex)),now=String(Math.floor(Date.now()/1000));
    const base=await crypto.subtle.importKey('raw',unlock,'HKDF',false,['deriveKey']),key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(wallet.id),info:new TextEncoder().encode(domain+'/'+format)},base,{name:'AES-GCM',length:256},false,['encrypt']),suffix=wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson([trade,leg])))),metadata={format:'purity-signet-wallet-signed-funding-v1',wallet_id:wallet.id,template,wtxid:signed.wtxid,vsize:signed.vsize,signed_at_utc:now,funds_authorized:false,signing_authorized:false,broadcast_authorized:false},rows=[];
    for(const [slot,value] of [['record/'+suffix,{format,wallet_id:wallet.id,template,funds_authorized:false,signing_authorized:false,broadcast_authorized:false}],['signed/'+suffix,{metadata,signed_tx_hex:signed.signed_tx_hex,request_json,context_json}]]){
     const iv=crypto.getRandomValues(new Uint8Array(12)),plain=new TextEncoder().encode(JSON.stringify(value));try{rows.push([slot,{iv:hex(iv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(JSON.stringify([domain,format,wallet.id,identity.bitcoin.activation_block_hash,identity.purity.activation_block_hash,slot]))},key,plain)}]);}finally{plain.fill(0);}
    }
    await new Promise((resolve,reject)=>{const t=db.transaction('funding','readwrite',{durability:'strict'});for(const [slot,row] of rows)t.objectStore('funding').add(row,slot);t.oncomplete=resolve;t.onabort=()=>reject(t.error);});
    fundings[leg]={chain,txid:signed.txid,wtxid:signed.wtxid,vout:'0',amount_sat:watch.ownership[leg].amount_sat,script_pubkey:watch.ownership[leg].script_pubkey};
    const fixture=fixtures[chain];
    states[chain].fundingTransaction={height:fixture.height,block_hash:fixture.hashes[fixture.height-327022],txid:signed.txid,tx_hex:signed.signed_tx_hex};
    notices[p]=JSON.parse(w.prepare_signet_funding_notice(seed,f.nonces[p],context_json,request_json,signed.signed_tx_hex,'300',crypto.getRandomValues(new Uint8Array(160)))).inner_event_json;
   }finally{seed.fill(0);}
  }}finally{db.close();}
  if(!undisclosed)for(const p of unfundedParticipant?[initiator==='maker'?'taker':'maker']:['maker','taker'])await wallets[p].recordSwapPeerFundingNotice(trade,notices[p==='maker'?'taker':'maker']);
  for(const p of ['maker','taker'])await wallets[p].observeSwapWatch(trade,readers);
  const watch=watches[party],wallet=wallets[party];
  if(!undisclosed&&!unfundedParticipant)for(const chain of ['bitcoin','purity']){
   const reader=readers[chain],discover=reader.discoverConfirmedScript.bind(reader);
   reader.discoverConfirmedScript=async(...args)=>{const result=await discover(...args),point=Object.values(fundings).find(v=>v.chain===chain);return {...result,matches:[{...point,is_coinbase:false,spend:null}]};};
   reader.withConfirmedSpend=async(tip,script,start,point,consume,signal)=>{
    signal?.throwIfAborted();reader.assertCurrentSnapshot(tip);resources.spends++;let live=true;const leg=['first','second'].find(l=>watch.ownership[l].chain===chain),terms=watch.ownership[leg],at=String(Math.floor(Date.now()/1000));
    const summary={format:'purity-signet-confirmed-spend-v1',network:'signet',chain,script_pubkey:script,start_height:start,funding_txid:point.txid,funding_wtxid:point.wtxid,funding_vout:point.vout,amount_sat:terms.amount_sat,creation_height:tip.height,creation_block_hash:tip.tip_hash,funding_confirmations:'1',spend_txid:'91'.repeat(32),spend_wtxid:'92'.repeat(32),spend_height:tip.height,spend_block_hash:tip.tip_hash,spend_confirmations:'1',spend_chainwork_delta:tip.segment_work,parent_mtp:mode.branch==='refund'?String(BigInt(contexts[party].accept.payload.settlement[leg].refund_locktime)+1n):tip.mtp,tip_hash:tip.tip_hash,tip_height:tip.height,tip_chainwork:tip.segment_work,observed_at_utc:tip.observed_at_utc,checked_at_utc:at,expires_at_utc:String(BigInt(tip.mtp)+7200n),spend_semantics:'unchecked',...flags};
    const proof={finish(now){if(!live)throw Error('modeled spend freed');return canonicalJson({...summary,checked_at_utc:now});},review_contract(context,actor,binding,now){const bound=JSON.parse(w.verify_signet_contract_binding(chain,context,actor,binding,now));return canonicalJson({...summary,checked_at_utc:now,format:'purity-signet-contract-spend-v1',spend_semantics:'agreed_htlc',binding:bound,spend:{branch:mode.branch,agreed_payment:true,secret_publicly_observed:mode.branch==='redeem',refund_mature:mode.branch==='refund'}});}};
    try{await mode.onProof?.(chain);const result=await consume(proof,Object.freeze(summary),signal??new AbortController().signal);signal?.throwIfAborted();reader.assertCurrentSnapshot(tip);return result;}finally{live=false;resources.spendFree++;}
   };
  }
  const policy={first:{min_confirmations:'1',min_chainwork_delta:'1',max_recent_reorg_depth:'0',max_age:'60'},second:{min_confirmations:'1',min_chainwork_delta:'1',max_recent_reorg_depth:'0',max_age:'45'},max_clock_uncertainty:'1',max_first_amount:'1000000000000',max_second_amount:'1000000000000'};
  const journal=async()=>{const db=await new Promise(resolve=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);});try{return await new Promise((resolve,reject)=>{const t=db.transaction('funding','readonly'),s=t.objectStore('funding'),k=s.getAllKeys(),v=s.getAll();t.oncomplete=()=>resolve(k.result.map((key,i)=>[key,{iv:v.result[i].iv??null,ciphertext:v.result[i].ciphertext?Array.from(new Uint8Array(v.result[i].ciphertext)):null}]));t.onabort=()=>reject(t.error);});}finally{db.close();}};
  window.settlementHarness={wallet,wallets,watch,trade,contexts,readers,states,provider,unlock,W,w,mode,calls,resources,policy,fundings,journal};
 },{f,fixtures,side,initiator,party,native,inputCount,undisclosed,unfundedParticipant,checkpointHeaderWindow});
}

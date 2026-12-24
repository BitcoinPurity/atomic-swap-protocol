import {exerciseManualRefundRecovery} from '../helpers/signet-refund-manual-recovery.mjs';
import {test,expect} from '@playwright/test';
import {createCipheriv,hkdfSync} from 'node:crypto';
import {createRequire} from 'node:module';
import {ownedSignetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
test.setTimeout(60000);

for(const side of ['SELL','BUY'])for(const reverse of [false,true])test(`Signet refund replacement ${side}/${reverse?'Participant':'Initiator'} preserves signed lineage and independent approval`,async({page})=>{
 const seed=Buffer.alloc(32,7),nonce='e8'.repeat(32),id='25'.repeat(32),anchor=Math.floor(Date.now()/1000)-2;
 const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
 const identity=JSON.parse(native.derive_browser_signet_wallet_public(seed));
 const previousFeeCap=process.env.PURITY_REGTEST_SWAP_FEE_CAP;let fixture;
 try{process.env.PURITY_REGTEST_SWAP_FEE_CAP='2500';fixture=ownedSignetFundingFixture(seed,nonce,identity,{side,reverse,anchor});}
 finally{if(previousFeeCap===undefined)delete process.env.PURITY_REGTEST_SWAP_FEE_CAP;else process.env.PURITY_REGTEST_SWAP_FEE_CAP=previousFeeCap;}
 const format='purity-signet-wallet-backup-v1',domain='Purity/SignetWallet/v1',iv=Buffer.alloc(12,38);
 const key=Buffer.from(hkdfSync('sha256',Buffer.alloc(32,39),Buffer.from(id,'hex'),domain+'/'+format,32));
 const cipher=createCipheriv('aes-256-gcm',key,iv);
 const anchors={bitcoin_anchor:identity.bitcoin.activation_block_hash,purity_anchor:identity.purity.activation_block_hash};
 cipher.setAAD(Buffer.from(JSON.stringify([domain,format,id,anchors.bitcoin_anchor,anchors.purity_anchor])));
 const backup={format,id,...anchors,iv:iv.toString('hex'),ciphertext:Buffer.concat([cipher.update(seed),cipher.final(),cipher.getAuthTag()]).toString('hex')};
 seed.fill(0);key.fill(0);
 await loadTradingPage(page);await page.clock.setFixedTime(new Date((anchor+1)*1000));
 const result=await page.evaluate(async({backup,fixture,nonce,side})=>{
  const [{BrowserSignetWallet:Wallet},wasm,{canonicalJson}]=await Promise.all([
   import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/canonical.js')]);await wasm.default();
  let signs=0,corrupt=false,mode='available',parent,quotes=0,disclosures=0,broadcasts=0,transport='ok',packageExtra=300n,attemptBaseline=new Set(),poolWitness=null,poolUnavailable=false,scanMissing=false,reorged=false;
  const verifier={...wasm,sign_signet_refund(...args){signs++;const out=JSON.parse(wasm.sign_signet_refund(...args));
   if(corrupt){const raw=Uint8Array.from(out.signed_tx_hex.match(/../g),x=>parseInt(x,16));raw[out.unsigned_tx_hex.length/2+6]^=1;out.signed_tx_hex=Array.from(raw,x=>x.toString(16).padStart(2,'0')).join('');}
   return JSON.stringify(out);}};
  const unlock=new Uint8Array(32).fill(40),wallet=await Wallet.restore(backup,new Uint8Array(32).fill(39),unlock,verifier);
  const tips=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{network:'signet',chain,
   height:'327023',tip_hash:(chain==='bitcoin'?'11':'22').repeat(32),mtp:'1800000001',observed_at_utc:String(Math.floor(Date.now()/1000)),
   activation_block_hash:backup[chain+'_anchor'],sources:['https://one.example/'+chain],funds_authorized:false}]));
  let output,dispatchTrade;
  const readers=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{
   async getVerifiedSnapshot(){return tips[chain];},assertCurrentSnapshot(tip){if(tip!==tips[chain])throw Error('tip changed');},
   async recheckVerifiedTip(tip){this.assertCurrentSnapshot(tip);if(mode==='tip')throw Error('tip changed');},
   getVerifiedBlockHash(tip,height){this.assertCurrentSnapshot(tip);return height==='327023'?(chain==='bitcoin'?'11':'22').repeat(32):height==='327024'?'44'.repeat(32):height==='327025'?'55'.repeat(32):height==='327026'?(reorged?'88':'66').repeat(32):tip.tip_hash;},
   async discoverConfirmedScript(tip,script,start){this.assertCurrentSnapshot(tip);return {network:'signet',chain,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,matches:output&&!scanMissing&&output.script_pubkey===script?[output]:[],mempool_status:'unknown',utxo_status:'unknown',funds_authorized:false};},
   async getConfirmedOutpoint(tip){this.assertCurrentSnapshot(tip);return {network:'signet',chain,tip_hash:tip.tip_hash,tip_height:tip.height,funds_authorized:false,output};},
   async getOutpointStatusHints(tip,txid,vout){this.assertCurrentSnapshot(tip);const utxo={amount_sat:output.amount_sat,script_pubkey:output.script_pubkey,confirmations:output.confirmations,coinbase:false};
    return [{source:'signet_core_outpoint_hint',endpoint:tip.sources[0],txid,vout,tip_hash:tip.tip_hash,tip_height:tip.height,
     chain_utxo:mode==='missing'?null:utxo,mempool_utxo:mode==='available'?utxo:null,
     spending_txid:mode==='available'?null:mode==='foreign'?'ff'.repeat(32):parent.txid,mempool_sequence:'7',funds_authorized:false,broadcast_authorized:false}];},
   async getRefundPackageHint(tip,endpoint,txid){this.assertCurrentSnapshot(tip);if(txid!==parent.txid)throw Error('wrong predecessor');quotes++;
    return {source:'signet_core_refund_package_hint',endpoint,txid,wtxid:mode==='witness'?'fe'.repeat(32):parent.wtxid,
     tip_hash:tip.tip_hash,tip_height:tip.height,node_version:mode==='version'?'1':chain==='bitcoin'?'310100':'290400',rbf:mode==='rbf'?'unknown':'always',mempool_sequence:mode==='sequence'?'8':'7',
     base_fee_sat:parent.fee_sat,base_vsize:parent.vsize,package_fee_sat:String(BigInt(parent.fee_sat)+packageExtra),package_vsize:String(BigInt(parent.vsize)+100n),package_count:'2',
     modified_package_fee_sat:'-500',replacement_fee_floor_sat:String(BigInt(parent.fee_sat)+packageExtra),funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};},
   async getRefundMempoolHint(tip,endpoint,txid){this.assertCurrentSnapshot(tip);if(poolUnavailable)throw Error('pool unavailable');return {source:'signet_core_refund_mempool_hint',endpoint,txid,wtxid:poolWitness,tip_hash:tip.tip_hash,tip_height:tip.height,mempool_sequence:'7',funds_authorized:false,broadcast_authorized:false};},
   async preflightRefund(tip,endpoint,request,before){
    const {raw,blocks,...candidate}=request;this.assertCurrentSnapshot(tip);
    if(wasm.signet_funding_mempool_wtxid(raw,candidate.txid)!==candidate.wtxid)throw Error('incorrect refund raw');
    await before({endpoint,chain,...candidate,tip_hash:tip.tip_hash,tip_height:tip.height,blocks});
    const rows=await wallet.getSwapRefundReplacementSubmissions(dispatchTrade);
    if(rows.filter(x=>!attemptBaseline.has(x.attempt_id)&&x.kind==='preflight'&&x.txid===candidate.txid&&x.status==='unknown'&&x.replacement).length!==1)throw Error('preflight not durable before upload');
    disclosures++;if(transport==='preflight-lost')throw Error('preflight transport lost');
    return {source:'signet_core_refund_policy_hint',endpoint,txid:candidate.txid,wtxid:candidate.wtxid,vsize:candidate.vsize,fee_sat:candidate.fee_sat,tip_hash:tip.tip_hash,tip_height:tip.height,requested_blocks:blocks,estimate:null,mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false};
   },
   async broadcastRefund(tip,endpoint,request,before){
    const {raw,...candidate}=request;this.assertCurrentSnapshot(tip);
    if(wasm.signet_funding_mempool_wtxid(raw,candidate.txid)!==candidate.wtxid)throw Error('incorrect broadcast raw');
    await before({endpoint,chain,...candidate,tip_hash:tip.tip_hash,tip_height:tip.height});
    const rows=await wallet.getSwapRefundReplacementSubmissions(dispatchTrade);
    if(rows.filter(x=>!attemptBaseline.has(x.attempt_id)&&x.kind==='broadcast'&&x.txid===candidate.txid&&x.status==='unknown'&&x.replacement).length!==1)throw Error('broadcast not durable before upload');
    broadcasts++;if(transport==='broadcast-lost')throw Error('broadcast transport lost');
    return {source:'signet_core_refund_submission',endpoint,txid:candidate.txid,wtxid:candidate.wtxid,vsize:candidate.vsize,fee_sat:candidate.fee_sat,tip_hash:tip.tip_hash,tip_height:tip.height,
     state:transport==='policy'?'rejected':'accepted',...(transport==='policy'?{reason:'policy'}:{}),funds_authorized:false,broadcast_authorized:false};
   },
  }]));
  const {context,initiator_ready,participant_ready}=fixture;
  try{
   const watch=await wallet.installSwapWatch(nonce,context,readers),trade=watch.ownership.trade_id,leg=watch.ownership.local_leg,chain=watch.ownership[leg].chain,reader=readers[chain];
   const pub=(await wallet.getPublic())[chain],request=JSON.stringify({leg,inputs:[{txid:'4e'.repeat(32),vout:'0',amount:String(BigInt(watch.ownership[leg].amount_sat)+100000n),script_pubkey:pub.script_pubkey}],change_script:pub.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',initiator_ready,participant_ready});
   const ctx=JSON.stringify(context),template=JSON.parse(wasm.build_signet_funding_template(chain,ctx,request,pub.pubkey));
   const funding=JSON.parse(wasm.sign_signet_funding_template(new Uint8Array(32).fill(7),chain,ctx,request,template.unsigned_tx_hex));
   const format='purity-signet-wallet-frozen-funding-v1',domain='Purity/SignetWallet/v1',encode=v=>new TextEncoder().encode(v),hex=v=>Array.from(new Uint8Array(v),x=>x.toString(16).padStart(2,'0')).join('');
   const master=await crypto.subtle.importKey('raw',unlock,'HKDF',false,['deriveKey']),key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:Uint8Array.from(wallet.id.match(/../g),x=>parseInt(x,16)),info:encode(domain+'/'+format)},master,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
   const suffix=wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',encode(canonicalJson([trade,leg]))));
   const fields={wallet_id:wallet.id,template,funds_authorized:false,signing_authorized:false,broadcast_authorized:false};
   const rows=await Promise.all([['record/'+suffix,{format,...fields}],['signed/'+suffix,{metadata:{...fields,format:'purity-signet-wallet-signed-funding-v1',wtxid:funding.wtxid,vsize:funding.vsize,signed_at_utc:context.now_utc},context_json:ctx,request_json:request,signed_tx_hex:funding.signed_tx_hex}]].map(async([slot,value])=>{const iv=crypto.getRandomValues(new Uint8Array(12));return [slot,{iv:hex(iv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode(JSON.stringify([domain,format,wallet.id,backup.bitcoin_anchor,backup.purity_anchor,slot]))},key,encode(JSON.stringify(value)))}];}));
   await new Promise((resolve,reject)=>{const open=indexedDB.open('purity-signet-wallet-v1');open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction('funding','readwrite');for(const [slot,row]of rows)tx.objectStore('funding').add(row,slot);tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>{db.close();reject(tx.error);};};});
   tips[chain]={...tips[chain],height:'327025',tip_hash:'55'.repeat(32),mtp:String(BigInt(context.accept.payload.settlement[leg].refund_locktime)+1n)};
   output={txid:funding.txid,wtxid:funding.wtxid,vout:'0',amount_sat:watch.ownership[leg].amount_sat,script_pubkey:watch.ownership[leg].script_pubkey,is_coinbase:false,creation_height:'327024',creation_block_hash:'44'.repeat(32),confirmations:'2',chain_status:'no_confirmed_spend',spend:null};
   const headSlot='refund-replacement/'+wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',encode(canonicalJson([trade]))));
   const transact=(write,value,slot=headSlot)=>new Promise((resolve,reject)=>{const open=indexedDB.open('purity-signet-wallet-v1');open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction('funding',write?'readwrite':'readonly'),store=tx.objectStore('funding'),q=write==='delete'?store.delete(slot):write?store.put(value,slot):store.get(slot);tx.oncomplete=()=>{db.close();resolve(q.result);};tx.onabort=()=>{db.close();reject(tx.error);};};});
   await wallet.stageSwapAbort(trade,"PROTECTIVE_ONLY","300",()=>true);
   if(!(await wallet.getSwapTermination(trade)).paused)throw Error("missing funded termination pause");
   const ordinary=await wallet.stageSwapRefund(trade,reader,'327024',{fee_sat:'1000',local_fee_cap:'2500',local_min_net_amount:'546'},()=>true);
   const ordinaryTransport=reader.preflightRefund;let ordinaryUploads=0;
   try{reader.preflightRefund=async(tip,recipient,request,before)=>{const {raw,blocks,...candidate}=request;await before({endpoint:recipient,chain,...candidate,tip_hash:tip.tip_hash,tip_height:tip.height,blocks});ordinaryUploads++;throw Error('unexpected ordinary upload');};
    let refused=false;try{await wallet.preflightSwapRefund(trade,reader,'327024','1000',tips[chain].sources[0],'6',async()=>{await transact(true,rows[1][1]);return true;});}catch(e){refused=/changed|record/.test(String(e));}
    if(!refused||ordinaryUploads!==0)throw Error('ordinary dispatch ignored newly installed replacement envelope');
   }finally{reader.preflightRefund=ordinaryTransport;await transact('delete');}
   parent=ordinary;mode='conflict';const endpoint=tips[chain].sources[0],fees={fee_sat:'2000',local_fee_cap:'2500',local_min_net_amount:'546'};
   const stage=(approve,changes={},signal)=>wallet.stageSwapRefundReplacement(trade,reader,'327024',{...fees,...changes},endpoint,'200',approve,signal);
   const rejected=async(action,pattern)=>action().then(()=>false,e=>pattern.test(String(e))),forbid=()=>{throw Error('unexpected approval');};
   if(await stage(()=>false)!==null||signs!==1||(await wallet.getSwapRefundReplacements(trade)).length!==0)throw Error('denial mutated replacement journal');
   for(const fault of ['missing','foreign','witness','version','rbf','sequence']){mode=fault;if(!await rejected(()=>stage(forbid),/replacement|conflict|package/))throw Error('unsafe '+fault);}
   mode='conflict';if(!await rejected(()=>stage(forbid,{fee_sat:'3000',local_fee_cap:'3500'}),/fee|signed/)||!await rejected(()=>stage(forbid,{fee_sat:'1400'}),/fee|increment/)||!await rejected(()=>stage(forbid,{local_fee_cap:'1500'}),/fee/))throw Error('fee floor ignored');
   if(!await rejected(()=>stage(()=>{mode='witness';return true;}),/changed|replacement|package/))throw Error('approval did not bind observations');mode='conflict';
   const cancel=new AbortController();if(!await rejected(()=>stage(()=>{cancel.abort(Error('replacement cancelled'));return new Promise(()=>{});},{},cancel.signal),/replacement cancelled/))throw Error('cancelled approval did not stop');
   const originalClock=Date.now;try{if(!await rejected(()=>stage(()=>{Date.now=()=>0;return true;}),/clock changed/))throw Error('rollback clock accepted');}finally{Date.now=originalClock;}
   corrupt=true;if(!await rejected(()=>stage(()=>true),/invalid|verification|refund|signature/))throw Error('signer bytes not independently verified');corrupt=false;
   const add=IDBObjectStore.prototype.add;try{IDBObjectStore.prototype.add=function(v,k){if(typeof k==='string'&&k.startsWith('refund-replacement/'))throw Error('replacement write failed');return add.call(this,v,k);};const failure=await stage(()=>true).then(()=>'',e=>String(e));if(!/replacement write failed/.test(failure))throw Error('expected replacement persistence fault; received '+failure);}finally{IDBObjectStore.prototype.add=add;}
   if((await wallet.getSwapRefundReplacements(trade)).length!==0)throw Error('failed write persisted candidate');
   const before=signs;let approvals=0;const candidates=await Promise.all([stage(q=>{approvals++;if(q.operation!=='SIGN_SIGNET_REFUND_REPLACEMENT'||q.predecessor.txid!==ordinary.txid||q.package_hint.replacement_fee_floor_sat!=='1300'||q.fee_sat!=='2000'||Object.hasOwn(q,'raw')||!Object.isFrozen(q)||!Object.isFrozen(q.package_hint))throw Error('unbound approval');return true;}),stage(forbid)]);
   const first=candidates[0];if(approvals!==1||signs!==before+1||canonicalJson(first)!==canonicalJson(candidates[1])||first.predecessor.kind!=='ordinary'||Object.hasOwn(first,'signed_tx_hex')||first.broadcast_authorized!==false)throw Error('replacement not idempotent');
   dispatchTrade=trade;attemptBaseline=new Set((await wallet.getSwapRefundReplacementSubmissions(trade)).map(x=>x.attempt_id));
   const earlierDry=await wallet.preflightSwapRefundReplacement(trade,reader,'327024','2000',endpoint,'6',()=>true);
   attemptBaseline=new Set((await wallet.getSwapRefundReplacementSubmissions(trade)).map(x=>x.attempt_id));
   await wallet.broadcastSwapRefundReplacement(trade,reader,'327024','2000',endpoint,earlierDry.attempt_id,()=>true);
   const earlierAttempts=(await wallet.getSwapRefundReplacementSubmissions(trade)).length;disclosures=0;broadcasts=0;
   if(!await rejected(()=>stage(forbid,{fee_sat:'2400'}),/predecessor|conflict|replacement/))throw Error('old pool predecessor bypassed latest candidate');
   parent=first;mode='available';
   await wallet.stageSwapRefund(trade,reader,'327024',{fee_sat:'2200',local_fee_cap:'2500',local_min_net_amount:'546'},()=>true);
   mode='conflict';const interleavedSlot='refund-candidate/'+wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',encode(canonicalJson([trade,'2200']))));
   try{if(!await rejected(()=>stage(forbid,{fee_sat:'2500'}),/predecessor|lineage|replacement/))throw Error('higher ordinary candidate did not invalidate old replacement predecessor');}finally{await transact('delete',undefined,interleavedSlot);}
   const second=await stage(()=>true,{fee_sat:'2500'});
   if(second.predecessor.txid!==first.txid||BigInt(second.fee_sat)*BigInt(first.vsize)<=BigInt(first.fee_sat)*BigInt(second.vsize))throw Error('replacement fee chain invalid');
   dispatchTrade=trade;const signaturesBeforeDispatch=signs;const recoverySnapshots=[];
   recoverySnapshots.push({kind:'staged',packet:await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),snapshot:structuredClone(tips[chain]),output:structuredClone(output),chain,parent:first});
   const preflight=async(approve,signal)=>{attemptBaseline=new Set((await wallet.getSwapRefundReplacementSubmissions(trade)).map(x=>x.attempt_id));return wallet.preflightSwapRefundReplacement(trade,reader,'327024','2500',endpoint,'6',approve,signal);};
   const broadcast=async(dry,approve)=>{attemptBaseline=new Set((await wallet.getSwapRefundReplacementSubmissions(trade)).map(x=>x.attempt_id));return wallet.broadcastSwapRefundReplacement(trade,reader,'327024','2500',endpoint,dry,approve);};
   if(await preflight(()=>false)!==null||disclosures!==0||(await wallet.getSwapRefundReplacementSubmissions(trade)).length!==earlierAttempts)throw Error('replacement preflight denial ignored');
   if(!await rejected(()=>wallet.preflightSwapRefund(trade,reader,'327024','1000',endpoint,'6',forbid),/replacement/))throw Error('ordinary refund bypassed replacement route');
   if(!await rejected(()=>wallet.preflightSwapRefundReplacement(trade,reader,'327024','2000',endpoint,'6',forbid),/latest|replacement/))throw Error('old replacement dispatch accepted');
   if(!await rejected(()=>broadcast('af'.repeat(32),forbid),/allowed preflight/))throw Error('unapproved replacement broadcast');
   packageExtra=350n;if(!await rejected(()=>preflight(forbid),/fee|package|increment/))throw Error('fresh fee floor ignored');packageExtra=300n;
   if(!await rejected(()=>preflight(()=>{packageExtra=350n;return true;}),/fee|package|changed/))throw Error('approval package change ignored');packageExtra=300n;
   const addAttempt=IDBObjectStore.prototype.add;try{IDBObjectStore.prototype.add=function(v,k){if(typeof k==='string'&&k.startsWith('refund-replacement-preflight/'))throw Error('replacement disclosure write failed');return addAttempt.call(this,v,k);};if(!await rejected(()=>preflight(()=>true),/replacement disclosure write failed/))throw Error('replacement disclosure persistence fault ignored');}finally{IDBObjectStore.prototype.add=addAttempt;}
   if(disclosures!==0)throw Error('raw sent before durable intent');
   const cancelled=new AbortController();if(!await rejected(()=>preflight(()=>{cancelled.abort(Error('dispatch cancelled'));return new Promise(()=>{});},cancelled.signal),/dispatch cancelled/))throw Error('dispatch cancellation ignored');
   const dispatchClock=Date.now;try{if(!await rejected(()=>preflight(()=>{Date.now=()=>dispatchClock()+31000;return true;}),/expired|clock changed/))throw Error('dispatch deadline ignored');}finally{Date.now=dispatchClock;}
   const sourceHead=await transact(false);try{if(!await rejected(()=>preflight(async()=>{await transact('delete');return true;}),/changed|record/))throw Error('dispatch ignored changed signing source');}finally{await transact(true,sourceHead);}
   const addAfter=IDBObjectStore.prototype.add;let afterPersist;
   try{IDBObjectStore.prototype.add=function(v,k){const q=addAfter.call(this,v,k);if(typeof k==='string'&&k.startsWith('refund-replacement-preflight/'))queueMicrotask(()=>{packageExtra=299n;});return q;};afterPersist=await preflight(()=>true);}finally{IDBObjectStore.prototype.add=addAfter;packageExtra=300n;}
   if(afterPersist.status!=='unknown'||disclosures!==0)throw Error('post-persistence package change leaked raw');
   transport='preflight-lost';const lostDry=await preflight(()=>true);
   if(lostDry.status!=='unknown'||!await rejected(()=>broadcast(lostDry.attempt_id,forbid),/allowed preflight/))throw Error('unknown replacement preflight granted broadcast');
   transport='ok';const dry=await preflight(q=>{if(q.operation!=='PREFLIGHT_SIGNET_REFUND_REPLACEMENT'||q.replacement.predecessor.txid!==first.txid||q.replacement.package_hint.replacement_fee_floor_sat!=='2300'||Object.hasOwn(q,'raw')||!Object.isFrozen(q.replacement))throw Error('unbound replacement disclosure approval');return true;});
   recoverySnapshots.push({kind:'disclosed',packet:await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),snapshot:structuredClone(tips[chain]),output:structuredClone(output),chain,parent:first});
   if(dry.status!=='allowed'||await broadcast(dry.attempt_id,()=>false)!==null)throw Error('replacement broadcast denial ignored');
   packageExtra=299n;if(!await rejected(()=>broadcast(dry.attempt_id,forbid),/preflight|package|changed/))throw Error('broadcast ignored changed preflight package');packageExtra=300n;
   if(!await rejected(()=>broadcast(dry.attempt_id,()=>{mode='witness';return true;}),/package|changed|replacement/))throw Error('broadcast approval ignored changed witness');mode='conflict';
   transport='policy';const refused=await broadcast(dry.attempt_id,q=>{if(q.operation!=='BROADCAST_SIGNET_REFUND_REPLACEMENT'||q.preflight_attempt_id!==dry.attempt_id)throw Error('unbound replacement broadcast approval');return true;});
   if(refused.status!=='rejected'||!await rejected(()=>broadcast(dry.attempt_id,forbid),/new preflight|used/))throw Error('replacement preflight reused');
   const originalSlot='refund-replacement-broadcast/'+wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',encode(canonicalJson([trade]))))+'/'+refused.attempt_id;
   const envelope=await transact(false,undefined,originalSlot),originalAad=encode(JSON.stringify([domain,format,wallet.id,backup.bitcoin_anchor,backup.purity_anchor,originalSlot]));
   const repeated=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:Uint8Array.from(envelope.iv.match(/../g),x=>parseInt(x,16)),additionalData:originalAad},key,envelope.ciphertext)));
   repeated.attempt_id='ba'.repeat(32);const repeatedSlot=originalSlot.slice(0,-64)+repeated.attempt_id,repeatedIv=crypto.getRandomValues(new Uint8Array(12)),repeatedAad=encode(JSON.stringify([domain,format,wallet.id,backup.bitcoin_anchor,backup.purity_anchor,repeatedSlot]));
   await transact(true,{iv:hex(repeatedIv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv:repeatedIv,additionalData:repeatedAad},key,encode(JSON.stringify(repeated)))},repeatedSlot);
   try{if(!await rejected(()=>wallet.getSwapRefundReplacementSubmissions(trade),/record changed/))throw Error('repeated preflight reference accepted during cold validation');}finally{await transact('delete',undefined,repeatedSlot);}
   transport='ok';const nextDry=await preflight(()=>true);transport=side==='SELL'?'broadcast-lost':'ok';
   const sent=await broadcast(nextDry.attempt_id,()=>true);
   if(sent.status!==(side==='SELL'?'unknown':'accepted')||broadcasts!==2||!await rejected(()=>preflight(forbid),/reconciliation|prior broadcast/))throw Error('uncertain replacement broadcast replayed');
   if(signs!==signaturesBeforeDispatch)throw Error('dispatch invoked signer');
   const initialDispatchHistory=await wallet.getSwapRefundReplacementSubmissions(trade);
   if(initialDispatchHistory.filter(x=>x.kind==='broadcast').length!==3)throw Error('original attempts missing');
   recoverySnapshots.push({kind:'broadcast',packet:await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),snapshot:structuredClone(tips[chain]),output:structuredClone(output),chain,parent:first,last_attempt_id:sent.attempt_id});
   poolWitness=sent.wtxid;
   const observeClock=Date.now,readPool=reader.getRefundMempoolHint,freshObservationSlot='refund-replacement-observation/'+wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',encode(canonicalJson([trade]))));
   try{reader.getRefundMempoolHint=async function(...args){const result=await readPool.apply(this,args);Date.now=()=>observeClock()-2000;return result;};if(!await rejected(()=>wallet.reconcileSwapRefundReplacement(trade,reader,undefined,sent.attempt_id),/record changed|clock/))throw Error('first reconciliation persisted evidence before its source attempt');}finally{Date.now=observeClock;reader.getRefundMempoolHint=readPool;await transact('delete',undefined,freshObservationSlot);}
   const poolSeen=await wallet.reconcileSwapRefundReplacement(trade,reader,undefined,sent.attempt_id);
   if(poolSeen.latest.state!=='unknown'||poolSeen.mempool.latest.status!=='match'||poolSeen.first_confirmation!==null)throw Error('mempool hint treated as confirmation');
   const retryPreflight=async(approve,id=sent.attempt_id)=>{attemptBaseline=new Set((await wallet.getSwapRefundReplacementSubmissions(trade)).map(x=>x.attempt_id));return wallet.preflightSwapRefundReplacementRetry(trade,reader,id,'6',approve);};
   const retryBroadcast=async(dry,approve,id=sent.attempt_id)=>{attemptBaseline=new Set((await wallet.getSwapRefundReplacementSubmissions(trade)).map(x=>x.attempt_id));return wallet.broadcastSwapRefundReplacementRetry(trade,reader,id,dry,approve);};
   if(!await rejected(()=>retryPreflight(forbid),/reconcil|absence/))throw Error('pooled replacement retry approved');
   poolUnavailable=true;const unavailable=await wallet.reconcileSwapRefundReplacement(trade,reader,undefined,sent.attempt_id);poolUnavailable=false;
   if(unavailable.mempool.latest.status!=='unavailable'||!await rejected(()=>retryPreflight(forbid),/reconcil|absence/))throw Error('unavailable mempool treated as absence');
   poolWitness=null;mode=side==='SELL'?'available':'conflict';
   const absent=await wallet.reconcileSwapRefundReplacement(trade,reader,undefined,sent.attempt_id);
   if(absent.mempool.latest.status!=='not_reported'||absent.mempool.first_seen.status!=='match')throw Error('mempool history erased');
   if(!await rejected(()=>retryPreflight(()=>{poolWitness=sent.wtxid;return true;}),/mempool changed/))throw Error('retry consent ignored mempool reappearance');poolWitness=null;
   if(!await rejected(()=>retryPreflight(()=>{mode=mode==='available'?'conflict':'available';return true;}),/changed/))throw Error('retry pool mode changed unnoticed');mode=side==='SELL'?'available':'conflict';
   if(await retryPreflight(()=>false)!==null)throw Error('retry denial ignored');
   const retryDry=await retryPreflight(q=>{if(q.retry_of!==sent.attempt_id||q.operation!=='PREFLIGHT_SIGNET_REFUND_REPLACEMENT'||(q.replacement.package_hint===null)!==(side==='SELL'))throw Error('unbound retry approval');return true;});
   transport='ok';const retried=await retryBroadcast(retryDry.attempt_id,()=>true);
   if(retried.status!=='accepted'||retried.retry_of!==sent.attempt_id||broadcasts!==3||!await rejected(()=>retryPreflight(forbid),/latest broadcast/))throw Error('retry branch or predecessor invalid');
   if(signs!==signaturesBeforeDispatch)throw Error('retry invoked signer');
   scanMissing=true;const absentFunding=await wallet.reconcileSwapRefundReplacement(trade,reader);scanMissing=false;
   if(absentFunding.latest.state!=='funding_not_observed')throw Error('missing funding claimed confirmed');
   if(side==='BUY'){poolWitness='ef'.repeat(32);const mismatch=await wallet.reconcileSwapRefundReplacement(trade,reader,undefined,retried.attempt_id);poolWitness=null;await wallet.reconcileSwapRefundReplacement(trade,reader,undefined,retried.attempt_id);if(mismatch.mempool.latest.status!=='mismatch'||!await rejected(()=>wallet.preflightSwapRefundReplacementRetry(trade,reader,retried.attempt_id,'6',forbid),/mismatch/))throw Error('mempool witness mismatch erased');}
   const manualMismatch=side==='BUY'?{packet:await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),recoveryModel:{snapshot:structuredClone(tips[chain]),output:structuredClone(output),chain,last_attempt_id:retried.attempt_id,reconciliation:await wallet.getSwapRefundReplacementReconciliation(trade)}}:null;
   tips[chain]={...tips[chain],height:'327026',tip_hash:'66'.repeat(32)};
   output={...output,confirmations:'3',chain_status:'spent',spend:{txid:second.txid,wtxid:'ed'.repeat(32),height:'327026',block_hash:'66'.repeat(32),confirmations:'1'}};
   const unrelatedSpend={...output.spend,txid:'ac'.repeat(32)};output={...output,spend:unrelatedSpend};const otherSpend=await wallet.reconcileSwapRefundReplacement(trade,reader);if(otherSpend.latest.state!=='other_spend'||otherSpend.first_confirmation!==null)throw Error('foreign spend treated as refund');output={...output,spend:{...output.spend,txid:second.txid}};
   const wrongWitness=await wallet.reconcileSwapRefundReplacement(trade,reader);
   if(wrongWitness.latest.state!=='refund_witness_mismatch'||wrongWitness.first_confirmation!==null)throw Error('wrong refund witness accepted');
   output={...output,spend:{...output.spend,wtxid:second.wtxid}};
   const confirmed=await wallet.reconcileSwapRefundReplacement(trade,reader);
   if(confirmed.latest.state!=='refund_confirmed'||![sent.attempt_id,retried.attempt_id].includes(confirmed.latest.matched_attempt_id))throw Error('signed replacement confirmation not bound');
   reorged=true;tips[chain]={...tips[chain],height:'327027',tip_hash:'77'.repeat(32)};output={...output,confirmations:'4',chain_status:'no_confirmed_spend',spend:null};
   const reorg=await wallet.reconcileSwapRefundReplacement(trade,reader,undefined,retried.attempt_id);
   if(reorg.latest.state!=='unknown'||reorg.first_confirmation?.spend?.wtxid!==second.wtxid||!reorg.first_confirmation_reorg||!await rejected(()=>wallet.preflightSwapRefundReplacementRetry(trade,reader,retried.attempt_id,'6',forbid),/confirmation/))throw Error('confirmation reorg silently reset');
   const reconciliation=await wallet.getSwapRefundReplacementReconciliation(trade);
   if(canonicalJson(reconciliation)!==canonicalJson(reorg)||(await wallet.getSwapRefundReconciliation(trade))!==null)throw Error('replacement reconciliation mixed with ordinary history');const cancelledReview=new AbortController();cancelledReview.abort(Error('review cancelled'));const addReview=IDBObjectStore.prototype.add,putReview=IDBObjectStore.prototype.put;let cancellationWrites=0;let cancellationError;
   try{for(const [method,original]of [['add',addReview],['put',putReview]])IDBObjectStore.prototype[method]=function(v,k){if(typeof k==='string'&&k.startsWith('refund-replacement-observation/'))cancellationWrites++;return original.call(this,v,k);};try{await wallet.reconcileSwapRefundReplacement(trade,reader,cancelledReview.signal);}catch(e){cancellationError=e;}}finally{IDBObjectStore.prototype.add=addReview;IDBObjectStore.prototype.put=putReview;}
   if(!(cancellationError===cancelledReview.signal.reason||cancellationError?.name==='AbortError')||cancellationWrites!==0||canonicalJson(await wallet.getSwapRefundReplacementReconciliation(trade))!==canonicalJson(reconciliation))throw Error('cancelled reconciliation did not preserve evidence');if(!await rejected(()=>wallet.reviewRecoveredRefundReplacement(trade,reader),/read-only recovery/))throw Error('active wallet used recovery review namespace');
   const dispatchHistory=await wallet.getSwapRefundReplacementSubmissions(trade);
   if(dispatchHistory.filter(x=>x.kind==='broadcast').length!==4||Object.hasOwn(sent,'signed_tx_hex'))throw Error('replacement dispatch history missing');
   const expected=await wallet.getSwapRefundReplacements(trade);
   const originalHead=await transact(false),aad=encode(JSON.stringify([domain,format,wallet.id,backup.bitcoin_anchor,backup.purity_anchor,headSlot]));
   const decoded=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:Uint8Array.from(originalHead.iv.match(/../g),x=>parseInt(x,16)),additionalData:aad},key,originalHead.ciphertext)));
   decoded.entries[0].metadata.predecessor.txid='ff'.repeat(32);const badIv=crypto.getRandomValues(new Uint8Array(12));
   await transact(true,{iv:hex(badIv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv:badIv,additionalData:aad},key,encode(JSON.stringify(decoded)))});
   try{if(!await rejected(()=>wallet.getSwapRefundReplacements(trade),/record changed/))throw Error('forged encrypted predecessor accepted');}finally{await transact(true,originalHead);}
   if(canonicalJson(await wallet.getSwapRefundReplacements(trade))!==canonicalJson(expected))throw Error('original replacement history not restored');
   const observationSlot='refund-replacement-observation/'+wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',encode(canonicalJson([trade]))));
   const sealedObservation=await transact(false,undefined,observationSlot),observationAad=encode(JSON.stringify([domain,format,wallet.id,backup.bitcoin_anchor,backup.purity_anchor,observationSlot]));
   const changedObservation=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:Uint8Array.from(sealedObservation.iv.match(/../g),x=>parseInt(x,16)),additionalData:observationAad},key,sealedObservation.ciphertext)));
   changedObservation.first_confirmation.matched_attempt_id='ba'.repeat(32);const observationIv=crypto.getRandomValues(new Uint8Array(12));await transact(true,{iv:hex(observationIv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv:observationIv,additionalData:observationAad},key,encode(JSON.stringify(changedObservation)))},observationSlot);
   try{if(!await rejected(()=>wallet.getSwapRefundReplacementReconciliation(trade),/record changed/))throw Error('unbound historical confirmation accepted');}finally{await transact(true,sealedObservation,observationSlot);}
   await transact('delete',undefined,rows[1][0]);
   try{if(!await rejected(()=>wallet.getSwapRefundReplacements(trade),/source|signed|record changed/))throw Error('orphan replacement history presented as empty');if(!await rejected(()=>wallet.getSwapRefundReplacementReconciliation(trade),/source|signed|record changed/))throw Error('orphan replacement observation presented as empty');}finally{await transact(true,rows[1][1],rows[1][0]);}
   const packet=await wallet.exportRecoveryBackup(new Uint8Array(32).fill(53));
   const cold=await Wallet.open(wallet.id,unlock,verifier);try{if(canonicalJson(await cold.getSwapRefundReplacements(trade))!==canonicalJson(expected)||canonicalJson(await cold.getSwapRefundCandidate(trade,'1000'))!==canonicalJson(ordinary))throw Error('cold history lost');if(canonicalJson(await cold.getSwapRefundReplacementSubmissions(trade))!==canonicalJson(dispatchHistory))throw Error('cold dispatch history lost');if(canonicalJson(await cold.getSwapRefundReplacementReconciliation(trade))!==canonicalJson(reconciliation))throw Error('cold replacement observation lost');}finally{cold.close();}
   return {chain,role:watch.ownership.role,entries:expected.length,ordinaryPreserved:true,independentApproval:true,verifiedSignatures:true,coldHistory:true,dispatchHistoryCount:dispatchHistory.length,recoverySnapshots,manualMismatch,recoveryModel:{snapshot:tips[chain],output,chain,last_attempt_id:retried.attempt_id,reconciliation},packet};
  }finally{wallet.close();unlock.fill(0);}
 },{backup,fixture,nonce,side});
 expect(result).toMatchObject({entries:2,ordinaryPreserved:true,independentApproval:true,verifiedSignatures:true,coldHistory:true});
 const clean=await page.context().browser().newContext();try{const target=await clean.newPage();await loadTradingPage(target);const restored=await target.evaluate(async ({packet,model})=>{const [{BrowserSignetWallet:W},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();const w=await W.restoreRecoveryBackup(packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(54),wasm);try{const [{ownership}]=await w.listSwapWatches();const list=await w.getSwapRefundReplacements(ownership.trade_id);let blocked=true;for(const action of [()=>w.preflightSwapRefundReplacementRetry(ownership.trade_id,{},model.last_attempt_id,'6',()=>true),()=>w.reconcileSwapRefundReplacement(ownership.trade_id,{}),()=>w.stageSwapRefundReplacement(ownership.trade_id,{},'327024',{},'', '200',()=>true),()=>w.preflightSwapRefundReplacement(ownership.trade_id,{},'327024','2500','https://one.example','6',()=>true),()=>w.broadcastSwapRefundReplacement(ownership.trade_id,{},'327024','2500','https://one.example','af'.repeat(32),()=>true)]){let refused=false;try{await action();}catch(e){refused=/read-only recovery/.test(String(e));}blocked&&=refused;}const before=await w.getSwapRefundReplacementReconciliation(ownership.trade_id);const tip=model.snapshot;
 const reader={async getVerifiedSnapshot(){return tip;},assertCurrentSnapshot(s){if(s!==tip)throw Error('recovery tip changed');},async recheckVerifiedTip(s){this.assertCurrentSnapshot(s);},getVerifiedBlockHash(s,height){this.assertCurrentSnapshot(s);return height==='327023'?(model.chain==='bitcoin'?'11':'22').repeat(32):height==='327024'?'44'.repeat(32):height==='327025'?'55'.repeat(32):height==='327026'?'88'.repeat(32):tip.tip_hash;},async discoverConfirmedScript(s,script,start){return {network:'signet',chain:model.chain,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,matches:[model.output],funds_authorized:false};},async getRefundMempoolHint(s,endpoint,txid){return {source:'signet_core_refund_mempool_hint',endpoint,txid,wtxid:null,mempool_sequence:'8',tip_hash:tip.tip_hash,tip_height:tip.height,funds_authorized:false,broadcast_authorized:false};}};
 if(typeof w.preflightRecoveredRefundReplacementRetry!=='function')throw Error('preflightRecoveredRefundReplacementRetry is not implemented');
 const review=await w.reviewRecoveredRefundReplacement(ownership.trade_id,reader,undefined,model.last_attempt_id);
 let pause=false;try{await w.preflightRecoveredRefundReplacementRetry(ownership.trade_id,reader,model.last_attempt_id,'6',()=>{throw Error('unexpected paused approval');});}catch(e){pause=/confirmation/.test(String(e));}if(!pause)throw Error('recovery send bypassed imported confirmation pause');
 if(JSON.stringify(await w.getSwapRefundReplacementReconciliation(ownership.trade_id))!==JSON.stringify(before)||!review.first_confirmation_reorg||JSON.stringify(await w.getRecoveredRefundReplacementReview(ownership.trade_id))!==JSON.stringify(review))throw Error('recovery replacement review changed original evidence');
 return {count:list.length,blocked,readOnly:w.recoveryOnly,dispatchCount:(await w.getSwapRefundReplacementSubmissions(ownership.trade_id)).length};}finally{w.close();} },{packet:result.packet,model:result.recoveryModel});expect(restored).toEqual({count:2,blocked:true,readOnly:true,dispatchCount:result.dispatchHistoryCount});}finally{await clean.close();}
 for(const model of result.recoverySnapshots){
  const context=await page.context().browser().newContext();let successor;
  try{const target=await context.newPage();await loadTradingPage(target);successor=await target.evaluate(async ({model,side})=>{
   const [{BrowserSignetWallet:W},wasm,{canonicalJson}]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/canonical.js')]);await wasm.default();
   let signatures=0,rawCalls=0,lost=true,policyFirst=model.kind!=='broadcast',baseline=new Set();const verifier={...wasm,sign_signet_refund(){signatures++;throw Error('unexpected recovery signer');}};
   const unlock=new Uint8Array(32).fill(54),w=await W.restoreRecoveryBackup(model.packet,new Uint8Array(32).fill(53),unlock,verifier);
   try{const [{ownership}]=await w.listSwapWatches(),trade=ownership.trade_id,tip=model.snapshot,endpoint=tip.sources[0],parent=model.parent;
    const original=await w.getSwapRefundReplacementSubmissions(trade),latest=(await w.getSwapRefundReplacements(trade)).at(-1),poolId=model.last_attempt_id??original.find(x=>x.fee_sat===latest.fee_sat)?.attempt_id;
    const originalReview=await w.getSwapRefundReplacementReconciliation(trade),mode=model.kind==='broadcast'&&side==='SELL'?'available':'conflict';
    const refuse=async(fn,rx)=>fn().then(()=>false,e=>rx.test(String(e))),forbid=()=>{throw Error('unexpected recovery approval');};
    const reader={async getVerifiedSnapshot(){return tip;},assertCurrentSnapshot(s){if(s!==tip)throw Error('recovery tip changed');},async recheckVerifiedTip(s){this.assertCurrentSnapshot(s);},getVerifiedBlockHash(s,h){this.assertCurrentSnapshot(s);return h==='327023'?(model.chain==='bitcoin'?'11':'22').repeat(32):h==='327024'?'44'.repeat(32):tip.tip_hash;},
     async discoverConfirmedScript(s,script,start){return {network:'signet',chain:model.chain,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,matches:[model.output],funds_authorized:false};},
     async getConfirmedOutpoint(){return {network:'signet',chain:model.chain,tip_hash:tip.tip_hash,tip_height:tip.height,funds_authorized:false,output:model.output};},
     async getOutpointStatusHints(s,txid,vout){const utxo={amount_sat:model.output.amount_sat,script_pubkey:model.output.script_pubkey,confirmations:model.output.confirmations,coinbase:false};return [{source:'signet_core_outpoint_hint',endpoint,txid,vout,tip_hash:tip.tip_hash,tip_height:tip.height,chain_utxo:utxo,mempool_utxo:mode==='available'?utxo:null,spending_txid:mode==='available'?null:parent.txid,mempool_sequence:'9',funds_authorized:false,broadcast_authorized:false}];},
     async getRefundMempoolHint(s,e,txid){return {source:'signet_core_refund_mempool_hint',endpoint:e,txid,wtxid:null,mempool_sequence:'9',tip_hash:tip.tip_hash,tip_height:tip.height,funds_authorized:false,broadcast_authorized:false};},
     async getRefundPackageHint(s,e,txid){if(txid!==parent.txid)throw Error('incorrect recovered predecessor');return {source:'signet_core_refund_package_hint',endpoint:e,txid,wtxid:parent.wtxid,tip_hash:tip.tip_hash,tip_height:tip.height,node_version:model.chain==='bitcoin'?'310100':'290400',rbf:'always',mempool_sequence:'9',base_fee_sat:parent.fee_sat,base_vsize:parent.vsize,package_fee_sat:String(BigInt(parent.fee_sat)+300n),package_vsize:String(BigInt(parent.vsize)+100n),package_count:'2',modified_package_fee_sat:'-500',replacement_fee_floor_sat:String(BigInt(parent.fee_sat)+300n),funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};},
     async preflightRefund(s,e,request,before){const {raw,blocks,...tx}=request;if(wasm.signet_funding_mempool_wtxid(raw,tx.txid)!==tx.wtxid)throw Error('wrong recovered raw');await before({endpoint:e,chain:model.chain,...tx,tip_hash:tip.tip_hash,tip_height:tip.height,blocks});const rows=await w.getRecoveredRefundReplacementSubmissions(trade);if(rows.filter(x=>!baseline.has(x.attempt_id)&&x.kind==='preflight'&&x.status==='unknown'&&x.recovery_only===true).length!==1)throw Error('recovery disclosure not durable');rawCalls++;return {source:'signet_core_refund_policy_hint',endpoint:e,txid:tx.txid,wtxid:tx.wtxid,vsize:tx.vsize,fee_sat:tx.fee_sat,tip_hash:tip.tip_hash,tip_height:tip.height,requested_blocks:blocks,estimate:null,mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false};},
     async broadcastRefund(s,e,request,before){const {raw,...tx}=request;if(wasm.signet_funding_mempool_wtxid(raw,tx.txid)!==tx.wtxid)throw Error('wrong recovered broadcast raw');await before({endpoint:e,chain:model.chain,...tx,tip_hash:tip.tip_hash,tip_height:tip.height});const rows=await w.getRecoveredRefundReplacementSubmissions(trade);if(rows.filter(x=>!baseline.has(x.attempt_id)&&x.kind==='broadcast'&&x.status==='unknown'&&x.recovery_only===true).length!==1)throw Error('recovery broadcast not durable');rawCalls++;if(policyFirst){policyFirst=false;return {source:'signet_core_refund_submission',endpoint:e,txid:tx.txid,wtxid:tx.wtxid,vsize:tx.vsize,fee_sat:tx.fee_sat,tip_hash:tip.tip_hash,tip_height:tip.height,state:'rejected',reason:'policy',funds_authorized:false,broadcast_authorized:false};}if(lost){lost=false;throw Error('recovery broadcast response lost');}return {source:'signet_core_refund_submission',endpoint:e,txid:tx.txid,wtxid:tx.wtxid,vsize:tx.vsize,fee_sat:tx.fee_sat,tip_hash:tip.tip_hash,tip_height:tip.height,state:'accepted',funds_authorized:false,broadcast_authorized:false};}
    };
    const preflight=async(approve,retry)=>{baseline=new Set((await w.getRecoveredRefundReplacementSubmissions(trade)).map(x=>x.attempt_id));return retry?w.preflightRecoveredRefundReplacementRetry(trade,reader,retry,'6',approve):w.preflightRecoveredRefundReplacement(trade,reader,'327024',latest.fee_sat,endpoint,'6',approve);};
    const broadcast=async(dry,approve,retry)=>{baseline=new Set((await w.getRecoveredRefundReplacementSubmissions(trade)).map(x=>x.attempt_id));return retry?w.broadcastRecoveredRefundReplacementRetry(trade,reader,retry,dry,approve):w.broadcastRecoveredRefundReplacement(trade,reader,'327024',latest.fee_sat,endpoint,dry,approve);};
    const initialParent=model.kind==='broadcast'?model.last_attempt_id:undefined;
    if(!await refuse(()=>preflight(forbid,initialParent),/review|reconcil|absence/))throw Error('unreviewed recovery permitted');
    await w.reviewRecoveredRefundReplacement(trade,reader,undefined,poolId);
    if(model.kind==='disclosed'){const oldDry=original.find(x=>x.fee_sat===latest.fee_sat&&x.kind==='preflight'&&x.status==='allowed');if(!oldDry||!await refuse(()=>broadcast(oldDry.attempt_id,forbid),/allowed preflight/))throw Error('imported preflight activated recovery');}
    if(await preflight(()=>false,initialParent)!==null||rawCalls!==0)throw Error('recovered denial ignored');
    let dry=await preflight(q=>{if(q.recovery_only!==true||q.retry_of!==initialParent||q.secret_exposure_authorized!==false)throw Error('unbound recovery consent');return true;},initialParent);
    if(model.kind!=='broadcast'){const policy=await broadcast(dry.attempt_id,()=>true);if(policy.status!=='rejected'||policy.outcome?.reason!=='policy')throw Error('recovery policy response not retained');if(!await refuse(()=>broadcast(dry.attempt_id,forbid),/new preflight|used/))throw Error('policy rejection reused recovery preflight');dry=await preflight(()=>true);}
    const pending=await broadcast(dry.attempt_id,()=>true,initialParent);if(pending.status!=='unknown')throw Error('lost recovered response erased');
    if(!await refuse(()=>preflight(forbid,pending.attempt_id),/reconcil|absence/))throw Error('recovered retry skipped fresh review');
    await w.reviewRecoveredRefundReplacement(trade,reader,undefined,pending.attempt_id);
    const retryDry=await preflight(()=>true,pending.attempt_id),sent=await broadcast(retryDry.attempt_id,()=>true,pending.attempt_id);
    if(sent.status!=='accepted'||sent.retry_of!==pending.attempt_id||rawCalls!==(model.kind==='broadcast'?4:6)||signatures!==0||!w.recoveryOnly)throw Error('recovered retry permission or state invalid');
    if(canonicalJson(await w.getSwapRefundReplacementSubmissions(trade))!==canonicalJson(original)||canonicalJson(await w.getSwapRefundReplacementReconciliation(trade))!==canonicalJson(originalReview))throw Error('recovery changed imported originals');
    const own=await w.getRecoveredRefundReplacementSubmissions(trade),cold=await W.open(w.id,unlock,verifier);try{if(canonicalJson(await cold.getRecoveredRefundReplacementSubmissions(trade))!==canonicalJson(own))throw Error('cold recovered graph changed');}finally{cold.close();}
    return {packet:await w.exportRecoveryBackup(new Uint8Array(32).fill(55)),trade,ownCount:own.length,originalCount:original.length};
   }finally{w.close();unlock.fill(0);}
  },{model,side});}finally{await context.close();}
  if(model.kind==='broadcast'){const next=await page.context().browser().newContext();try{const target=await next.newPage();await loadTradingPage(target);const counts=await target.evaluate(async({packet,trade})=>{const [{BrowserSignetWallet:W},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();const w=await W.restoreRecoveryBackup(packet,new Uint8Array(32).fill(55),new Uint8Array(32).fill(56),wasm);try{return {own:(await w.getRecoveredRefundReplacementSubmissions(trade)).length,original:(await w.getSwapRefundReplacementSubmissions(trade)).length,review:!!(await w.getRecoveredRefundReplacementReview(trade)),readOnly:w.recoveryOnly};}finally{w.close();}},successor);expect(counts).toEqual({own:successor.ownCount,original:successor.originalCount,review:true,readOnly:true});}finally{await next.close();}}
 }

 await exerciseManualRefundRecovery(page,result,side);

});

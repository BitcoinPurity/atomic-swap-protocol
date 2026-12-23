import {createCipheriv,createHash,hkdfSync} from 'node:crypto';
import {createRequire} from 'node:module';
import {ownedSignetFundingFixture} from './signet-funding-fixture.mjs';
import {signetEvidenceFixture,evidenceNow,checkpointHeaderWindow} from './signet-evidence-fixture.mjs';
import {loadTradingPage} from './browser-load-navigation.mjs';

export async function installEvidenceWatch(page,{initialPurity=327023,legacy=false,longPurity=false}={}){
 const seed=Buffer.alloc(32,7),nonce='e8'.repeat(32),id='25'.repeat(32),format='purity-signet-wallet-backup-v1',domain='Purity/SignetWallet/v1';
 const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),identity=JSON.parse(wasm.derive_browser_signet_wallet_public(seed));
 const {context,initiator_ready,participant_ready}=ownedSignetFundingFixture(seed,nonce,identity,{anchor:Number(evidenceNow)-2});
 const backup={format,id,bitcoin_anchor:identity.bitcoin.activation_block_hash,purity_anchor:identity.purity.activation_block_hash,iv:'26'.repeat(12)};
 const key=Buffer.from(hkdfSync('sha256',Buffer.alloc(32,39),Buffer.from(id,'hex'),domain+'/'+format,32)),cipher=createCipheriv('aes-256-gcm',key,Buffer.from(backup.iv,'hex'));
 cipher.setAAD(Buffer.from(JSON.stringify([domain,format,id,backup.bitcoin_anchor,backup.purity_anchor])));
 backup.ciphertext=Buffer.concat([cipher.update(seed),cipher.final(),cipher.getAuthTag()]).toString('hex');seed.fill(0);key.fill(0);
 const fixtures=Object.fromEntries(['bitcoin','purity'].map(chain=>{
  const {rows,hashes}=signetEvidenceFixture(chain);
  return [chain,{rows:rows.map(row=>({header_hex:row.header_hex})),hashes:[...hashes]}];
 }));
 if(longPurity){
  const {rows,hashes}=fixtures.purity;
  for(let index=rows.length;index<1700;index++){
   const header=Buffer.from(rows.at(-1).header_hex,'hex');
   Buffer.from(hashes.at(-1),'hex').reverse().copy(header,4);
   header.writeUInt32LE(Number(evidenceNow)-1,68);
   const digest=createHash('sha256').update(createHash('sha256').update(header).digest()).digest().reverse().toString('hex');
   rows.push({header_hex:header.toString('hex')});hashes.push(digest);
  }
 }
 await loadTradingPage(page);await page.clock.setFixedTime(new Date(Number(evidenceNow)*1000));
 return page.evaluate(async({backup,context,nonce,fixtures,initialPurity,legacy,initiator_ready,participant_ready,checkpointHeaderWindow})=>{
  const [{BrowserSignetWallet:Wallet},w,{BrowserSignetReader:Reader}]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/signet-reader.js')]);await w.default();
  if(typeof Wallet.prototype.getSwapWatchEvidence!=='function')throw Error('missing getSwapWatchEvidence');
  const reads={inspections:0},verifier={...w,inspect_electrum_script_history(...args){reads.inspections++;return w.inspect_electrum_script_history(...args);}};
  const unlock=new Uint8Array(32).fill(40),wallet=await Wallet.restore(backup,new Uint8Array(32).fill(39),unlock,verifier),states={},readers={};
  for(const [chain,f]of Object.entries(fixtures)){
   const state=states[chain]={height:chain==='purity'?initialPurity:327022,stale:false,onBlock:null,queries:[],endpoints:[]};
   const fetcher=async(url,init)=>{
    const q=JSON.parse(init.body);state.queries.push(q);state.endpoints.push(url);
    const tip_height=state.stale&&q.known_tip?327022:state.height,tip_hash=f.hashes[tip_height-327022];
    const frame={chain,activation_block_hash:f.hashes[0],tip_height,tip_hash};
    if(url==='/electrum/signet/window')return Response.json({...frame,headers_hex:[...checkpointHeaderWindow,...f.rows.slice(0,tip_height-327021).map(r=>r.header_hex)].slice(-12).join('')});
    if(url==='/electrum/signet/positions')return Response.json({...frame,positions:q.heights.map(height=>({height,block_hash:f.hashes[height-327022]}))});
    if(url==='/electrum/signet/headers')return Response.json({...frame,headers_start:327022,headers_hex:q.known_tip===tip_hash?null:f.rows.slice(0,tip_height-327021).map(r=>r.header_hex).join('')});
    if(url!=='/electrum/signet/history')throw Error('unexpected Electrum query');
    await state.onBlock?.();
    return Response.json({...frame,scripthash:q.scripthash,height:q.height,transactions:state.transactions??[]});
   };
   const r=new Reader({chain,electrum:true,max_tip_age_seconds:'7200'},verifier,fetcher,()=>String(Math.floor(Date.now()/1000)));
   if(legacy)r.captureScriptEvidence=undefined;readers[chain]=r;
  }
  const watch=await wallet.installSwapWatch(nonce,context,readers),installationScans=reads.inspections;
  const trade=watch.ownership.trade_id;
  const journal=async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('purity-signet-wallet-v1',2);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});try{return await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),s=tx.objectStore('funding'),keys=s.getAllKeys(),values=s.getAll();tx.oncomplete=()=>resolve(keys.result.map((key,i)=>[String(key),values.result[i]]));tx.onabort=()=>reject(tx.error);});}finally{db.close();}};
  window.evidenceHarness={wallet,readers,states,trade,watch,unlock,w,Wallet,journal,reads,context,fixtures,initiator_ready,participant_ready};return {trade,watch,installationScans};
 },{backup,context,nonce,fixtures,initialPurity,legacy,initiator_ready,participant_ready,checkpointHeaderWindow});
}

export async function seedWatchHistoryFunding(page){
 return page.evaluate(async()=>{
  const h=window.evidenceHarness,{canonicalJson}=await import('/dist/canonical.js'),leg=h.watch.ownership.local_leg,terms=h.watch.ownership[leg],publicIdentity=await h.wallet.getPublic(),identity=publicIdentity[terms.chain],now=String(Math.floor(Date.now()/1000)),context={...h.context,now_utc:now};
  const request={leg,inputs:[{txid:'42'.repeat(32),vout:'1',amount:String(BigInt(terms.amount_sat)+101000n),script_pubkey:identity.script_pubkey}],change_script:identity.script_pubkey,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',initiator_ready:h.initiator_ready,participant_ready:h.participant_ready};
  const context_json=JSON.stringify(context),request_json=JSON.stringify(request),template=JSON.parse(h.w.build_signet_funding_template(terms.chain,context_json,request_json,identity.pubkey)),signed=JSON.parse(h.w.sign_signet_funding_template(new Uint8Array(32).fill(7),terms.chain,context_json,request_json,template.unsigned_tx_hex));
  const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join(''),bytes=s=>Uint8Array.from(s.match(/../g),v=>parseInt(v,16)),domain='Purity/SignetWallet/v1',format='purity-signet-wallet-frozen-funding-v1',seedKey=await crypto.subtle.importKey('raw',h.unlock,'HKDF',false,['deriveKey']),key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(h.wallet.id),info:new TextEncoder().encode(domain+'/'+format)},seedKey,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const suffix=h.wallet.id+'/'+hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson([h.trade,leg])))),frozen={format,wallet_id:h.wallet.id,template,funds_authorized:false,signing_authorized:false,broadcast_authorized:false},metadata={format:'purity-signet-wallet-signed-funding-v1',wallet_id:h.wallet.id,template,wtxid:signed.wtxid,vsize:signed.vsize,signed_at_utc:now,funds_authorized:false,signing_authorized:false,broadcast_authorized:false};
  h.fixtureFundingKey=key;h.fixtureFundingAAD=slot=>new TextEncoder().encode(JSON.stringify([domain,format,h.wallet.id,publicIdentity.bitcoin.activation_block_hash,publicIdentity.purity.activation_block_hash,slot]));
  const values=[['record/'+suffix,frozen],['signed/'+suffix,{metadata,signed_tx_hex:signed.signed_tx_hex,request_json,context_json}]],rows=[];
  for(const [slot,value]of values){const iv=crypto.getRandomValues(new Uint8Array(12)),plain=new TextEncoder().encode(JSON.stringify(value));try{rows.push([slot,{iv:hex(iv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:h.fixtureFundingAAD(slot)},key,plain)}]);}finally{plain.fill(0);}}
  const db=await new Promise(resolve=>{const r=indexedDB.open('purity-signet-wallet-v1',2);r.onsuccess=()=>resolve(r.result);});try{await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'});for(const [slot,row]of rows)tx.objectStore('funding').add(row,slot);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
  h.signedFunding={txid:signed.txid,wtxid:signed.wtxid,leg,chain:terms.chain};return h.signedFunding;
 });
}

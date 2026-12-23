import {installWalletContractSpend} from './signet-wallet-contract-spend.mjs';

export async function installSpentInputs(page,options={}){
 await installWalletContractSpend(page,{inputSource:'spent',...options});
 await attachSpentInputAccess(page);
 await page.evaluate(async()=>{
  const h=window.fundingHarness,a=h.inputAccess,rows=await a.rows(),frozen=rows.find(([k])=>k.startsWith('record/')),signed=rows.find(([k])=>k.startsWith('signed/')),f=await a.decode(...frozen),s=await a.decode(...signed);
  if(!f.input_source||!s.locators)throw Error('fixture requires modern original input carriers');
  const locators=s.locators;
  h.inputFixtures={locators,inputs:JSON.parse(s.request_json).inputs,record:f,signed:s,frozenSlot:frozen[0],signedSlot:signed[0]};
  h.inputMode={bad:null,onProof:null};h.inputCalls=[];
  for(const chain of ['bitcoin','purity']){
   const reader=h.readers[chain],hash=reader.getVerifiedBlockHash.bind(reader);
   const snapshot=reader.getVerifiedSnapshot.bind(reader);reader.getVerifiedSnapshot=async signal=>Object.assign(await snapshot(signal),{segment_work:h.mode.work});
   reader.getVerifiedBlockHash=(tip,height)=>height==='327023'?(chain==='bitcoin'?'a1':'a2').repeat(32):hash(tip,height);
   reader.getOutpointStatusHints=async()=>{throw Error('spent input review must not query UTXO hints');};
   reader.getConfirmedOutpoint=async()=>{throw Error('spent input review must not require an unspent wallet coin');};
   reader.verifyIsolatedInput=async(tip,other,opposite,locator,policy,signal)=>{
    signal?.throwIfAborted();reader.assertCurrentSnapshot(tip);other.assertCurrentSnapshot(opposite);h.inputCalls.push({chain,locator:structuredClone(locator),policy:structuredClone(policy)});
    const input=h.inputFixtures.inputs.find(i=>i.txid===locator.outpoint_txid&&i.vout===locator.outpoint_vout);if(!input)throw Error('unexpected original input');
    const height=locator.ancestry.at(-1)?.height??locator.root_height,proof={format:'purity-signet-input-isolation-v1',network:'signet',intended_chain:chain,opposite_chain:opposite.chain,intended_tip:tip.tip_hash,opposite_tip:opposite.tip_hash,root_height:locator.root_height,intended_root_block:reader.getVerifiedBlockHash(tip,locator.root_height),opposite_root_block:other.getVerifiedBlockHash(opposite,locator.root_height),root_txid:locator.ancestry.length?'c1'.repeat(32):input.txid,opposite_coinbase_txid:'c2'.repeat(32),outpoint_txid:input.txid,outpoint_vout:input.vout,creation_height:height,creation_block:reader.getVerifiedBlockHash(tip,height),amount_sat:input.amount,script_pubkey:input.script_pubkey,utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false};
    const bad=h.inputMode.bad;
    if(bad==='point')proof.outpoint_txid='ff'.repeat(32);if(bad==='amount')proof.amount_sat=String(BigInt(input.amount)+1n);if(bad==='script')proof.script_pubkey='0014'+'ff'.repeat(20);if(bad==='tip')proof.intended_tip='ff'.repeat(32);if(bad==='other-tip')proof.opposite_tip='ff'.repeat(32);if(bad==='chain')proof.intended_chain=opposite.chain;if(bad==='height')proof.creation_height=String(BigInt(height)+1n);if(bad==='root')proof.root_height=String(BigInt(locator.root_height)+1n);if(bad==='creation')proof.creation_block='ff'.repeat(32);if(bad==='same-root')proof.opposite_root_block=proof.intended_root_block;if(bad==='same-coinbase')proof.opposite_coinbase_txid=proof.root_txid;if(bad==='root-block')proof.intended_root_block='ff'.repeat(32);if(bad==='other-root')proof.opposite_root_block='ff'.repeat(32);if(bad==='flags')proof.funds_authorized=true;if(bad==='absence')proof.utxo_status='missing';if(bad==='extra')proof.secret_hex='00';
    await h.inputMode.onProof?.();signal?.throwIfAborted();return Object.freeze(proof);
   };
  }
  const flags={source_authenticated:false,history_completeness_proved:false,signing_authorized:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false};
  h.inputOwners=[];
  // Only transport/lifecycle are modeled here. Real Native construction verifies original signatures.
  class Review {
   constructor(raw,now){const real=new h.w.BrowserSignetFundingIsolationReview(raw,now);try{this.id=real.request_id();}finally{real.free();}this.request=JSON.parse(raw);this.created=now;this.inputs=[];this.freed=0;h.inputOwners.push(this);}
   request_id(){if(this.freed)throw Error('freed model receiver');return this.id;}
   add_input(summary,now){if(this.freed)throw Error('freed model receiver');this.inputs.push({...summary,checked_at_utc:now});}
   finish(now){
    const r=this.request,original=JSON.parse(r.binding.request_json).inputs;
    if(this.inputs.length!==original.length)throw Error('model incomplete inputs');
    const tips=this.inputs[0].tips,expiry=[...this.inputs.map(s=>BigInt(s.expires_at_utc)),...Object.values(tips).map(t=>BigInt(t.mtp)+BigInt(r.policy.max_tip_age_seconds))].reduce((a,b)=>a<b?a:b);
    const result={format:'purity-signet-funding-isolation-review-v1',network:'signet',request_id:this.id,binding:JSON.parse(h.w.verify_signet_contract_binding(r.chain,r.context_json,r.actor,JSON.stringify(r.binding),now)),policy:r.policy,input_count:String(original.length),inputs:original.map((i,index)=>({input_index:String(index),isolation:{...this.inputs.find(s=>s.proof.outpoint_txid===i.txid&&s.proof.outpoint_vout===i.vout),checked_at_utc:now}})),tips,created_at_utc:this.created,checked_at_utc:now,expires_at_utc:String(expiry),funding_confirmed:false,...flags};
    if(h.inputMode.nativeBad==='id')result.request_id='ff'.repeat(32);
    if(h.inputMode.nativeBad==='binding')result.binding={};
    if(h.inputMode.nativeBad==='coverage')result.inputs=[];
    if(h.inputMode.nativeBad==='expiry')result.expires_at_utc=String(expiry+1n);
    if(h.inputMode.nativeBad==='flags')result.signing_authorized=true;
    if(h.inputMode.nativeBad==='policy')result.policy={...r.policy,min_input_depth:'1'};
    if(h.inputMode.nativeBad==='extra')result.secret_hex='00';
    return JSON.stringify(result);
   }
   free(){if(this.freed)throw Error('double free model receiver');this.freed++;}
  }
  for(const reader of Object.values(h.readers))reader.withInputIsolation=async(tip,other,opposite,locator,policy,consume,signal)=>{
   const proof=await reader.verifyIsolatedInput(tip,other,opposite,locator,policy,signal),at=String(Math.floor(Date.now()/1000)),observed=[tip.observed_at_utc,opposite.observed_at_utc].map(BigInt).reduce((a,b)=>a>b?a:b);
   const view=t=>({tip_hash:t.tip_hash,height:t.height,segment_work:t.segment_work,mtp:t.mtp});
   const summary=Object.freeze({format:'purity-signet-native-input-isolation-v1',network:'signet',request_id:'f1'.repeat(32),proof,policy:{...policy,intended_max_age_seconds:'300',opposite_max_age_seconds:'300'},tips:{intended:view(tip),opposite:view(opposite)},observed_at_utc:String(observed),checked_at_utc:at,expires_at_utc:String([tip.mtp,opposite.mtp].map(n=>BigInt(n)+300n).reduce((a,b)=>a<b?a:b)),...flags});
   let transferred=false;
   return consume(receiver=>{signal?.throwIfAborted();if(transferred)throw Error('model input already moved');transferred=true;receiver.add_input(summary,at);},summary,signal);
  };
  h.inputProvider={...h.w,BrowserSignetFundingIsolationReview:Review};
  const id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.inputProvider);
  h.spentPolicy={min_input_depth:'3',intended_min_depth:'101',opposite_min_depth:'7',max_tip_age_seconds:'300'};
 });
}

export async function attachSpentInputAccess(page){
 await page.evaluate(async()=>{
  const h=window.fundingHarness,hex=v=>Array.from(new Uint8Array(v),n=>n.toString(16).padStart(2,'0')).join(''),bytes=s=>Uint8Array.from(s.match(/../g),n=>parseInt(n,16)),domain='Purity/SignetWallet/v1',format='purity-signet-wallet-frozen-funding-v1',pub=await h.wallet.getPublic(),base=await crypto.subtle.importKey('raw',h.unlock,'HKDF',false,['deriveKey']),key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(h.wallet.id),info:new TextEncoder().encode(domain+'/'+format)},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']),aad=slot=>new TextEncoder().encode(JSON.stringify([domain,format,h.wallet.id,pub.bitcoin.activation_block_hash,pub.purity.activation_block_hash,slot]));
  const db=await new Promise(resolve=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);});
  const rows=()=>new Promise((resolve,reject)=>{const t=db.transaction('funding','readonly'),s=t.objectStore('funding'),k=s.getAllKeys(),v=s.getAll();t.oncomplete=()=>resolve(k.result.map((slot,i)=>[slot,v.result[i]]).filter(([slot])=>slot.split('/')[1]===h.wallet.id));t.onabort=()=>reject(t.error);});
  const decode=async(slot,row)=>{if(row===true)return true;const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(row.iv),additionalData:aad(slot)},key,row.ciphertext));try{return JSON.parse(new TextDecoder().decode(plain));}finally{plain.fill(0);}};
  const writeRow=(slot,row)=>new Promise((resolve,reject)=>{const t=db.transaction('funding','readwrite',{durability:'strict'});t.objectStore('funding').put(row,slot);t.oncomplete=resolve;t.onabort=()=>reject(t.error);});
  const write=async(slot,value)=>{const iv=crypto.getRandomValues(new Uint8Array(12)),plain=new TextEncoder().encode(JSON.stringify(value));try{await writeRow(slot,{iv:hex(iv),ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(slot)},key,plain)});}finally{plain.fill(0);}};
  const digest=async()=>JSON.stringify((await rows()).map(([slot,row])=>[slot,row===true?true:{iv:row.iv,ciphertext:Array.from(new Uint8Array(row.ciphertext))}]));
  h.inputAccess={rows,decode,write,writeRow,digest,close:()=>db.close()};
 });
}

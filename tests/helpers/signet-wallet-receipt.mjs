import {installWalletInventory} from './signet-wallet-inventory.mjs';

// All high-chain receipt facts/methods are models; wire signatures and Native claim validation execute.
export async function installWalletReceipt(page,options={}){
 await installWalletInventory(page,options);
 await page.evaluate(async()=>{
  const [{sha256,sha512},{hmac},{schnorr,secp256k1},{canonicalJson}]=await Promise.all([import('/test-hashes/sha2.js'),import('/test-hashes/hmac.js'),import('/test-curves/secp256k1.js'),import('/dist/canonical.js')]);
  const h=window.settlementHarness,Base=h.inventoryProvider.BrowserSignetIsolatedSettlementReview,enc=new TextEncoder(),hex=b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join(''),bytes=s=>Uint8Array.from(s.match(/../g),n=>parseInt(n,16));
  const hash=(tag,body)=>{const t=sha256(enc.encode(tag)),raw=enc.encode(canonicalJson(body)),all=new Uint8Array(64+raw.length);all.set(t);all.set(t,32);all.set(raw,64);return hex(sha256(all));};
  h.receipt={mtps:['1792401700','1792401800'],bad:null,calls:0};
  class Receipt extends Base {
   prepare_receipt_body(context,now){h.receipt.calls++;const current=JSON.parse(this.finish(now)),c=JSON.parse(context),t=c.accept.payload.settlement;
    if(current.outcome!=='redeemed')throw Error('model receipt requires redeem');
    const points=['first','second'].map((leg,i)=>{const s=current.settlement[leg];return {funding_txid:s.funding_txid,funding_vout:s.funding_vout,redeem_txid:s.spend_txid,block_hash:s.spend_block_hash,block_height:s.spend_height,block_mtp:h.receipt.mtps[i]};}),base=t.first.chain_profile===t.context.base_chain_profile;
    const body={receipt_version:'1',trade_id:current.trade_id,order_id:c.order.event_id,agreement_id:current.agreement_id,maker_pubkey:t.maker_pubkey,taker_pubkey:t.taker_pubkey,context:t.context,base_amount:base?t.first.amount:t.second.amount,quote_amount:base?t.second.amount:t.first.amount,price:c.order.payload.price,first:points[0],second:points[1],settled_time_mtp:String(h.receipt.mtps.map(BigInt).reduce((a,b)=>a>b?a:b))};
    const value={format:'purity-signet-current-receipt-proof-v1',network:'signet',receipt_body:body,receipt_id:hash('Purity/Receipt/v1',body),network_context:c.order.network_context,local_author_pubkey:current.local_author_pubkey,isolated_settlement_request_id:current.request_id,accept_event_id:current.accept_event_id,first_tip:current.settlement.first.tip_hash,second_tip:current.settlement.second.tip_hash,checked_at_utc:now,expires_at_utc:current.expires_at_utc,source_authenticated:false,history_completeness_proved:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false};
    const bad=h.receipt.bad;if(bad==='amount')value.receipt_body.base_amount='1';if(bad==='id')value.receipt_id='aa'.repeat(32);if(bad==='point')value.receipt_body.second.redeem_txid='aa'.repeat(32);if(bad==='expiry')value.expires_at_utc=String(BigInt(value.expires_at_utc)+1n);if(bad==='actor')value.local_author_pubkey='aa'.repeat(32);if(bad==='flags')value.receipt_authorized=true;if(bad==='raw')value.preimage='00';if(bad==='time')value.receipt_body.settled_time_mtp='1';
    return canonicalJson(value);
   }
   verify_receipt_pair(context,a,b,now){const value=JSON.parse(this.prepare_receipt_body(context,now)),claim=JSON.parse(h.w.validate_signet_receipt_pair_claim(context,a,b,now));if(claim.receipt_id!==value.receipt_id||canonicalJson(claim.receipt_body)!==canonicalJson(value.receipt_body))throw Error('model active receipt body mismatch');return canonicalJson({...value,format:'purity-signet-current-receipt-pair-v1',maker_event_id:claim.maker_event_id,taker_event_id:claim.taker_event_id});}
  }
  const derive=(seed,nonce)=>{let key=hmac(sha512,enc.encode('Bitcoin seed'),seed);for(const index of [707552,1,3,...Array.from({length:11},(_,i)=>parseInt(nonce.slice(i*6,i*6+6),16)),1]){const input=new Uint8Array(37);input.set(key.subarray(0,32),1);new DataView(input.buffer).setUint32(33,index+0x80000000,false);const child=hmac(sha512,key.subarray(32),input),scalar=(BigInt('0x'+hex(child.subarray(0,32)))+BigInt('0x'+hex(key.subarray(0,32))))%secp256k1.Point.Fn.ORDER;child.set(bytes(scalar.toString(16).padStart(64,'0')));key.fill(0);key=child;}const out=key.slice(0,32);key.fill(0);return out;};
  h.signReceiptPair=async proof=>{const events=[];for(const [i,party] of ['maker','taker'].entries()){
    const id=h.wallets[party].id,db=await new Promise(resolve=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);});let row;try{row=await new Promise((resolve,reject)=>{const t=db.transaction('vaults','readonly'),q=t.objectStore('vaults').get(id);t.oncomplete=()=>resolve(q.result);t.onabort=()=>reject(t.error);});}finally{db.close();}
    const domain='Purity/SignetWallet/v1',base=await crypto.subtle.importKey('raw',h.unlock,'HKDF',false,['deriveKey']),key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(id),info:enc.encode(domain+'/'+row.format)},base,{name:'AES-GCM',length:256},false,['decrypt']);
    const seed=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(row.iv),additionalData:enc.encode(JSON.stringify([domain,row.format,id,row.bitcoin_anchor,row.purity_anchor]))},key,bytes(row.ciphertext))),identity=derive(seed,(i===0?'a1':'b1').repeat(32));
    try{const now=String(Math.floor(Date.now()/1000)),body={protocol:'purity-order',protocol_version:'1',message_type:'TRADE_RECEIPT',network_context:h.contexts.maker.order.network_context,author_pubkey:proof.receipt_body[i===0?'maker_pubkey':'taker_pubkey'],created_at:now,expires_at:String(BigInt(now)+120n),nonce:(i===0?'41':'42').repeat(32),extensions:[],payload:{receipt_id:proof.receipt_id,receipt_body:proof.receipt_body}},event_id=hash('Purity/purity-order/1/TRADE_RECEIPT',body);events.push(canonicalJson({...body,event_id,signature:hex(schnorr.sign(bytes(event_id),identity,new Uint8Array(32).fill(42)))}));}
    finally{identity.fill(0);seed.fill(0);}
   }return events;};
  h.receiptProvider={...h.inventoryProvider,BrowserSignetIsolatedSettlementReview:Receipt};
  const id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.receiptProvider);
 });
}

import {installWalletReceipt} from './signet-wallet-receipt.mjs';
// High-chain request/signing composition is a model. Ownership, wire signatures, HPKE and claim validation execute real Native code.
export async function installWalletReceiptProposal(page,options={}){
 await installWalletReceipt(page,options);
 await page.evaluate(async()=>{
  const [{secp256k1,schnorr},{hmac},{sha512},{canonicalJson}]=await Promise.all([import('/test-curves/secp256k1.js'),import('/test-hashes/hmac.js'),import('/test-hashes/sha2.js'),import('/dist/canonical.js')]),h=window.settlementHarness,w=h.w,Base=h.receiptProvider.BrowserSignetIsolatedSettlementReview;
  const enc=new TextEncoder(),hex=b=>Array.from(b,n=>n.toString(16).padStart(2,'0')).join(''),bytes=s=>Uint8Array.from(s.match(/../g),n=>parseInt(n,16));
  const derive=(seed,nonce)=>{let key=hmac(sha512,enc.encode('Bitcoin seed'),seed);for(const index of [707552,1,3,...Array.from({length:11},(_,i)=>parseInt(nonce.slice(i*6,i*6+6),16)),1]){const input=new Uint8Array(37);input.set(key.subarray(0,32),1);new DataView(input.buffer).setUint32(33,index+0x80000000,false);const child=hmac(sha512,key.subarray(32),input),scalar=(BigInt('0x'+hex(child.subarray(0,32)))+BigInt('0x'+hex(key.subarray(0,32))))%secp256k1.Point.Fn.ORDER;child.set(bytes(scalar.toString(16).padStart(64,'0')));key.fill(0);key=child;}const out=key.slice(0,32);key.fill(0);return out;};
  h.proposal={signs:0,owners:[],beforeSign:null};
  class Signer {
   constructor(context,wallet,nonce,seed){this.native=new w.BrowserSignetReceiptSigner(context,wallet,nonce,seed);this.key=derive(seed,JSON.parse(context).maker_identity_nonce??nonce);this.state={freed:0};h.proposal.owners.push(this.state);}
   sign(q,now,entropy){try{h.proposal.beforeSign?.();h.proposal.signs++;const inner=canonicalJson(JSON.parse(w.sign_event(canonicalJson(q.unsigned_event),hex(this.key),hex(entropy.subarray(0,32)),now))),c=JSON.parse(q.context_json),peer=c[q.unsigned_event.author_pubkey===c.order.author_pubkey?'take':'order'],outer=canonicalJson(JSON.parse(w.seal_event(inner,canonicalJson(peer),hex(this.key),canonicalJson({nonce:hex(entropy.subarray(32,64)),entropy:hex(entropy.subarray(64,96)),aux:hex(entropy.subarray(96))}),now)));
    return canonicalJson({format:'purity-signet-local-receipt-proposal-v1',trade_id:q.unsigned_event.payload.trade_id,agreement_id:q.unsigned_event.payload.agreement_id,local_author_pubkey:q.unsigned_event.author_pubkey,receipt_id:q.proof.receipt_id,inner_event_id:JSON.parse(inner).event_id,inner_event_json:inner,outer_event_id:JSON.parse(outer).event_id,outer_event_json:outer,checked_at_utc:now,approval_deadline_utc:q.approval_deadline_utc,source_authenticated:false,history_completeness_proved:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false});
   }finally{this.free();}}
   free(){if(this.state.freed)throw Error('model receipt signer double free');this.state.freed++;this.key.fill(0);this.native.free();}
  }
  class Receipt extends Base {
   receipt_proposal_request(context,binding,nonce,life,now){const proof=JSON.parse(this.prepare_receipt_body(context,now)),deadline=String([BigInt(now)+30n,BigInt(proof.expires_at_utc),BigInt(now)+BigInt(life)].reduce((a,b)=>a<b?a:b)),unsigned_event={protocol:'purity-swap',protocol_version:'1',message_type:'RECEIPT_PROPOSE',network_context:proof.network_context,author_pubkey:proof.local_author_pubkey,created_at:now,expires_at:String(BigInt(now)+BigInt(life)),nonce,extensions:[],payload:{trade_id:proof.receipt_body.trade_id,agreement_id:proof.receipt_body.agreement_id,receipt_id:proof.receipt_id,receipt_body:proof.receipt_body}};return canonicalJson({format:'purity-signet-private-receipt-request-v1',context_json:context,binding:JSON.parse(binding),proof,unsigned_event,approval_deadline_utc:deadline,source_authenticated:false,history_completeness_proved:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false});}
   sign_receipt_proposal(raw,now,entropy,signer){return signer.sign(JSON.parse(raw),now,entropy);}
  }
  h.proposalProvider={...h.receiptProvider,BrowserSignetReceiptSigner:Signer,BrowserSignetIsolatedSettlementReview:Receipt};const id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.proposalProvider);
 });
}

import {installReceiptTransport} from './signet-receipt-transport.mjs';
// Current high-chain proof and public signing composition are models. Actual Native owned public identity, BIP340 signatures and history validators execute.
export async function installPublicReceipt(page,options={}){
 await installReceiptTransport(page,options);
 await page.evaluate(async()=>{
  const h=window.settlementHarness,w=h.w,{canonicalJson}=await import('/dist/canonical.js'),{signetPublicReceiptDisclosure}=await import('/dist/signet-public-receipt.js'),Base=h.proposalProvider.BrowserSignetIsolatedSettlementReview,hex=b=>Array.from(b,n=>n.toString(16).padStart(2,'0')).join('');
  const peer=await h.peerReceipt(),stored=await h.wallet.recordSwapPeerReceiptProposal(h.trade,peer.outer_event_json);
  h.publicReceipt={peer:JSON.parse(stored.proposal.claim_json).inner_event_id,signs:0,owners:[],beforeSign:null,bad:null};
  class Signer{
   constructor(context,wallet,nonce,seed){this.native=new w.BrowserSignetPublicReceiptSigner(context,wallet,nonce,seed);this.model=new h.proposalProvider.BrowserSignetReceiptSigner(context,wallet,nonce,seed);this.state={freed:0};h.publicReceipt.owners.push(this.state);}
   sign(q,now,aux){try{h.publicReceipt.beforeSign?.();h.publicReceipt.signs++;const event=canonicalJson(JSON.parse(w.sign_event(canonicalJson(q.unsigned_event),hex(this.model.key),hex(aux),now)));return canonicalJson({format:'purity-signet-local-public-receipt-v1',trade_id:q.proof.receipt_body.trade_id,agreement_id:q.proof.receipt_body.agreement_id,local_author_pubkey:q.proof.local_author_pubkey,peer_proposal_id:q.peer_proposal_id,receipt_id:q.proof.receipt_id,event_id:JSON.parse(event).event_id,event_json:event,checked_at_utc:now,approval_deadline_utc:q.approval_deadline_utc,publication_authorized:false,source_authenticated:false,history_completeness_proved:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false});}finally{this.free();}}
   free(){if(this.state.freed)throw Error('model public signer double free');this.state.freed++;this.model.free();this.native.free();}
  }
  class Review extends Base{
   public_receipt_request(context,peer,binding,nonce,life,now){const proof=JSON.parse(this.prepare_receipt_body(context,now)),p=JSON.parse(peer);
    if(p.expires_at<=now||p.payload.receipt_id!==proof.receipt_id||canonicalJson(p.payload.receipt_body)!==canonicalJson(proof.receipt_body))throw Error('model peer does not agree with current body');
    const q={format:'purity-signet-public-receipt-request-v1',context_json:context,binding:JSON.parse(binding),proof,peer_proposal_id:p.event_id,peer_proposal_json:peer,disclosure:structuredClone(signetPublicReceiptDisclosure),unsigned_event:{protocol:'purity-order',protocol_version:'1',message_type:'TRADE_RECEIPT',network_context:proof.network_context,author_pubkey:proof.local_author_pubkey,created_at:now,expires_at:String(BigInt(now)+BigInt(life)),nonce,extensions:[],payload:{receipt_id:proof.receipt_id,receipt_body:proof.receipt_body}},approval_deadline_utc:String([BigInt(now)+30n,BigInt(proof.expires_at_utc),BigInt(p.expires_at),BigInt(now)+BigInt(life)].reduce((a,b)=>a<b?a:b)),source_authenticated:false,history_completeness_proved:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false};if(h.publicReceipt.bad==='disclosure')q.disclosure.signature_can_be_redistributed=false;return canonicalJson(q);
   }
   sign_public_receipt(q,now,aux,signer){return signer.sign(JSON.parse(q),now,aux);}
  }
  h.publicProvider={...h.proposalProvider,BrowserSignetPublicReceiptSigner:Signer,BrowserSignetIsolatedSettlementReview:Review};const id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.publicProvider);
 });
}

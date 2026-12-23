import {readFileSync} from 'node:fs';
import {installWalletIsolatedSettlement} from './signet-wallet-isolated-settlement.mjs';

// Derived ownership/signatures and Native ledger replay are real; current chain/composition methods remain models.
export async function installWalletInventory(page,options={}){
 await page.route('**/test-curves/**',route=>{
  const path=new URL(route.request().url()).pathname.slice('/test-curves/'.length);
  if(!/^[\w/-]+\.js$/.test(path)||path.includes('..'))throw Error('invalid curve module fixture');
  return route.fulfill({contentType:'application/javascript',body:readFileSync('node_modules/@noble/curves/'+path,'utf8').replaceAll("'@noble/hashes/","'/test-hashes/").replaceAll('"@noble/hashes/','"/test-hashes/')});
 });
 await installWalletIsolatedSettlement(page,options);
 await page.evaluate(async()=>{
  const [{secp256k1,schnorr},{hmac},{sha256,sha512},{canonicalJson}]=await Promise.all([import('/test-curves/secp256k1.js'),import('/test-hashes/hmac.js'),import('/test-hashes/sha2.js'),import('/dist/canonical.js')]);
  const h=window.settlementHarness,w=h.w,Base=h.isolatedProvider.BrowserSignetIsolatedSettlementReview;
  const hex=b=>Array.from(b,n=>n.toString(16).padStart(2,'0')).join(''),bytes=s=>Uint8Array.from(s.match(/../g).map(n=>parseInt(n,16))),enc=new TextEncoder();
  const hash=(tag,body)=>{const t=sha256(enc.encode(tag)),raw=enc.encode(canonicalJson(body)),all=new Uint8Array(64+raw.length);all.set(t);all.set(t,32);all.set(raw,64);return hex(sha256(all));};
  const derive=(seed,nonce,slot)=>{
   let key=hmac(sha512,enc.encode('Bitcoin seed'),seed);
   const chunks=Array.from({length:11},(_,i)=>parseInt(nonce.slice(i*6,i*6+6),16));
   for(const index of [707552,1,3,...chunks,slot]){
    const input=new Uint8Array(37);input.set(key.subarray(0,32),1);new DataView(input.buffer).setUint32(33,index+0x80000000,false);
    const child=hmac(sha512,key.subarray(32),input),scalar=(BigInt('0x'+hex(child.subarray(0,32)))+BigInt('0x'+hex(key.subarray(0,32))))%secp256k1.Point.Fn.ORDER;
    child.set(bytes(scalar.toString(16).padStart(64,'0')));key.fill(0);key=child;
   }
   const result=key.slice(0,32);key.fill(0);return result;
  };
  h.inventory={signs:0,owners:[],beforeSign:null};
  class Signer {
   constructor(context,wallet,parent,fill,seed){this.native=new w.BrowserSignetInventorySigner(context,wallet,parent,fill,seed);this.state={freed:0};h.inventory.owners.push(this.state);const t=JSON.parse(context).accept.payload.settlement,initiator=t.initiator_party==='maker',market=JSON.parse(w.public_signet_market_profile());this.keys=[derive(seed,parent,1)];for(const [i,leg] of ['first','second'].entries()){const refund=(i===0)===initiator,bitcoin=t[leg].chain_profile===market.profiles.bitcoin.id;this.keys.push(derive(seed,fill,bitcoin?(refund?5:4):(refund?7:6)));}}
   proof(body,aux){try{h.inventory.beforeSign?.();h.inventory.signs++;const id=bytes(hash('Purity/SignetInventoryResolution/v1',body));return {identity_signature:hex(schnorr.sign(id,this.keys[0],bytes(aux))),first_signature:hex(secp256k1.sign(id,this.keys[1],{prehash:false,format:'der'})),second_signature:hex(secp256k1.sign(id,this.keys[2],{prehash:false,format:'der'}))};}finally{this.free();}}
   free(){if(this.state.freed)throw Error('model signer double free');this.state.freed++;for(const key of this.keys)key.fill(0);this.native.free();}
  }
  class Combined extends Base {
   inventory_resolution_request(context,ledger,binding,now){const l=JSON.parse(ledger),c=JSON.parse(context),known=JSON.parse(w.browser_recovery_key_commitment(context,c.order.author_pubkey)),review=JSON.parse(this.finish(now)),body={kind:'signet-maker-inventory-resolution-v1',context_json:context,order_id:l.order_id,trade_id:known.trade_id,take_id:c.take.event_id,accept_event_id:c.accept.event_id,agreement_id:known.agreement_id,ledger_digest:hash('Purity/BrowserMakerLedgerState/v1',l),binding:JSON.parse(binding),resolution:review.outcome==='redeemed'?'Settled':'RefundConfirmed',keys:known.keys,review,issued_at_utc:now,expires_at_utc:String([BigInt(now)+30n,BigInt(review.expires_at_utc)].reduce((a,b)=>a<b?a:b))},id=hash('Purity/SignetInventoryResolution/v1',body);return canonicalJson({body,context:id,record:{format:'purity-signet-inventory-resolution-v1',context:id,body,key_proof:null}});}
   sign_inventory_resolution(ledger,binding,raw,now,aux,signer){const body=JSON.parse(raw),proof=signer.proof(body,aux),context=hash('Purity/SignetInventoryResolution/v1',body);return canonicalJson({body,context,record:{format:'purity-signet-inventory-resolution-v1',context,body,key_proof:proof}});}
   prepare_inventory_resolution(raw,record,binding,now){const l=JSON.parse(raw),r=JSON.parse(record),fill=BigInt(JSON.parse(r.body.context_json).accept.payload.fill_amount);l.entries.push({kind:'Resolution',record_json:record,recorded_at_utc:now});l.reserved_amount=String(BigInt(l.reserved_amount)-fill);if(r.body.resolution==='Settled')l.remaining_amount=String(BigInt(l.remaining_amount)-fill);l.available_amount=String(BigInt(l.remaining_amount)-BigInt(l.reserved_amount));const ledger_json=JSON.stringify(l);w.validate_browser_order_ledger(ledger_json,now);return JSON.stringify({ledger_json,inventory_release_authorized:false});}
  }
  h.inventoryProvider={...h.isolatedProvider,BrowserSignetInventorySigner:Signer,BrowserSignetIsolatedSettlementReview:Combined};
  const id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.inventoryProvider);
 });
}

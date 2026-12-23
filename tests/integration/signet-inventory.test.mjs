import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {signetInventoryFixture} from '../helpers/signet-inventory.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const vectors=JSON.parse(readFileSync('test-vectors/local-wallet/signet-inventory-model-v1.json'));
const bytes=hex=>Buffer.from(hex,'hex');
const digest=body=>{const tag=createHash('sha256').update('Purity/SignetInventoryResolution/v1').digest();return createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest('hex');};
function resolved(v){
  const ledger=JSON.parse(v.ledger_json);
  ledger.entries.push({kind:'Resolution',record_json:v.record_json,recorded_at_utc:v.recorded_at_utc});
  ledger.reserved_amount='0';ledger.remaining_amount=v.branch==='redeem'?'0':'100000000';
  ledger.available_amount=ledger.remaining_amount;
  return ledger;
}

test('Signet inventory requires live Native review and a restricted owned signer',()=>{
  assert.equal(typeof w.BrowserSignetInventorySigner,'function');
  for(const name of ['inventory_resolution_request','sign_inventory_resolution','prepare_inventory_resolution'])
    assert.equal(typeof w.BrowserSignetIsolatedSettlementReview.prototype[name],'function',name);
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet restricted inventory signer owns original parent and fill keys ${side}/${initiator}`,()=>{
  const f=signetInventoryFixture(side,initiator);
  const signer=new w.BrowserSignetInventorySigner(f.context,f.walletId,f.orderNonce,f.fillNonce,new Uint8Array(f.maker));
  assert.deepEqual(Object.getOwnPropertyNames(w.BrowserSignetInventorySigner.prototype).sort(),['__destroy_into_raw','constructor','free']);
  signer.free();
  for(const [context,id,parent,fill,seed] of [[f.context,f.walletId,f.fillNonce,f.fillNonce,f.maker],
    [f.context,f.walletId,f.orderNonce,f.takeNonce,f.maker],[f.context,f.walletId,f.orderNonce,f.fillNonce,f.taker],
    [f.context,'00'.repeat(32),f.orderNonce,f.fillNonce,f.maker]])
    assert.throws(()=>new w.BrowserSignetInventorySigner(context,id,parent,fill,new Uint8Array(seed)));
});
for(const v of vectors.cases)test(`synthetic Signet ${v.branch} resolution has independently verified JCS, three signatures and historical replay`,()=>{
  const record=JSON.parse(v.record_json),hash=digest(record.body),keys=record.body.keys,proof=record.key_proof;
  assert.equal(hash,record.context);
  assert(schnorr.verify(bytes(proof.identity_signature),bytes(hash),bytes(keys.identity_pubkey)));
  for(const leg of ['first','second']){
    const signature=secp256k1.Signature.fromBytes(bytes(proof[leg+'_signature']),'der');
    assert(!signature.hasHighS());
    assert(secp256k1.verify(signature.toBytes('compact'),bytes(hash),bytes(keys[leg+'_pubkey']),{prehash:false}));
  }
  const ledger=resolved(v),raw=JSON.stringify(ledger);
  assert.deepEqual(JSON.parse(w.validate_browser_order_ledger(raw,'1792405000')),ledger);
  for(const key of ['identity_signature','first_signature','second_signature']){
    const changed=structuredClone(record);changed.key_proof[key]='00';
    const bad=structuredClone(ledger);bad.entries.at(-1).record_json=JSON.stringify(changed);
    assert.throws(()=>w.validate_browser_order_ledger(JSON.stringify(bad),'1792405000'));
  }
  for(const at of ['1792403999','1792404030']){
    const bad=structuredClone(ledger);bad.entries.at(-1).recorded_at_utc=at;
    assert.throws(()=>w.validate_browser_order_ledger(JSON.stringify(bad),'1792405000'));
  }
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet maker abort releases an unfunded reservation only after the maker's own funding cutoff ${side}/${initiator}`,()=>{
  const f=signetInventoryFixture(side,initiator),c=JSON.parse(f.context),market=JSON.parse(w.public_signet_market_profile()),j=JSON.stringify;
  const root=w.create_browser_order_ledger(j(c.order),j(market.asset_limits),c.order.author_pubkey,c.now_utc);
  const ledger=JSON.parse(w.prepare_browser_order_accept(root,j(c.take),j(c.accept),c.now_utc)).ledger_json;
  const leg=initiator==='maker'?'first':'second',cutoff=Number(c.accept.payload.settlement.deadlines[leg+'_funding_utc']),at=String(Number(c.now_utc)+10);
  const abort=(claims=[])=>w.sign_signet_swap_control(new Uint8Array(f.maker),f.fillNonce,j({...c,now_utc:at}),
    j({message_type:'ABORT',phase:'NEGOTIATED',reason_code:'USER_ABORT',known_transactions:claims,expires_at:String(Number(at)+600)}),'4d'.repeat(32),new Uint8Array(32).fill(9));
  const binding=j({wallet_id:f.walletId,order_nonce:f.orderNonce,fill_nonce:f.fillNonce,ledger_revision:String(JSON.parse(ledger).entries.length),source_digest:'81'.repeat(32),operation_nonce:'91'.repeat(32)});
  const local=abort(),request=now=>w.signet_unfunded_inventory_resolution_request(f.context,ledger,binding,local,String(now));
  assert.throws(()=>request(cutoff-1));
  assert.throws(()=>w.signet_unfunded_inventory_resolution_request(f.context,ledger,binding,abort([{leg,txid:'ab'.repeat(32),kind:'funding'}]),String(cutoff)));
  const {maker_identity_nonce:_,...takerView}=c;
  const peer=w.sign_signet_swap_control(new Uint8Array(f.taker),f.takeNonce,j({...takerView,now_utc:at}),
    j({message_type:'ABORT',phase:'NEGOTIATED',reason_code:'USER_ABORT',known_transactions:[],expires_at:String(Number(at)+600)}),'4e'.repeat(32),new Uint8Array(32).fill(9));
  assert.throws(()=>w.signet_unfunded_inventory_resolution_request(f.context,ledger,binding,peer,String(cutoff)));
  const proposed=JSON.parse(request(cutoff));
  assert.equal(proposed.body.resolution,'UnreleasedAborted');
  assert.equal(proposed.body.review.local_leg,leg);
  assert.equal(proposed.inventory_release_authorized,false);
  const signer=new w.BrowserSignetInventorySigner(f.context,f.walletId,f.orderNonce,f.fillNonce,new Uint8Array(f.maker));
  const signed=JSON.parse(w.sign_signet_unfunded_inventory_resolution(ledger,binding,j(proposed.body),String(cutoff+1),'42'.repeat(32),signer));
  const record=j(signed.record),prepared=JSON.parse(w.prepare_signet_unfunded_inventory_resolution(ledger,record,binding,String(cutoff+2)));
  const cold=JSON.parse(w.validate_browser_order_ledger(prepared.ledger_json,String(cutoff+1000)));
  assert.equal(cold.reserved_amount,'0');
  assert.equal(cold.remaining_amount,JSON.parse(ledger).remaining_amount);
  const changed=structuredClone(signed.record);changed.body.review.local_funding='signed';
  const bad=JSON.parse(prepared.ledger_json);bad.entries.at(-1).record_json=j(changed);
  assert.throws(()=>w.validate_browser_order_ledger(j(bad),String(cutoff+1000)));
});

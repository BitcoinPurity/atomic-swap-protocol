import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {walletInventoryOwner} from '../helpers/wallet-inventory-owner.mjs';
import {walletInventoryContext,validateInventorySigningRecord} from '../../web/dist/wallet-inventory.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('inventory wallet history preserves native signed body and existing independently computed digest',async()=>{
 const f=await walletInventoryOwner(),p=f.owner.cases.maker,profiles=JSON.stringify(f.owner.profiles),context=JSON.stringify(f.context),material=JSON.stringify(p.material),plan=JSON.parse(w.prepare_wallet_inventory_ownership(p.seed,p.nonce,material,profiles,context,f.ledger,JSON.stringify(f.review),JSON.stringify(f.binding),f.now)),tag=createHash('sha256').update('Purity/BrowserInventoryResolution/v1').digest(),hash=createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(plan.body))])).digest('hex');assert.equal(await walletInventoryContext(plan.body),hash);assert.equal(plan.context,hash);
 const session='01'.repeat(32),binding='02'.repeat(32),parent='03'.repeat(32),row={format:'purity-local-wallet-inventory-signing-v1',operation:'SIGN_INVENTORY_OWNERSHIP',nonce:plan.body.binding.nonce,session_id:session,binding_id:binding,parent_session_id:parent,order_id:plan.body.order_id,ledger_json:f.ledger,body:plan.body,context:hash,status:'intent',signed_at_utc:null,proof_json:null},check=v=>validateInventorySigningRecord(v,session,binding,parent,row.order_id);assert.equal(check(row),row);const signed={...row,status:'signed',signed_at_utc:f.now,proof_json:w.sign_wallet_inventory_ownership(p.seed,p.nonce,material,profiles,context,f.ledger,JSON.stringify(plan.body),f.now,'00'.repeat(32))};assert.equal(check(signed),signed);
 for(const value of [{...row,extra:true},{...row,nonce:'04'.repeat(32)},{...row,parent_session_id:'05'.repeat(32)},{...row,proof_json:signed.proof_json},{...signed,signed_at_utc:plan.body.expires_at_utc},{...signed,signed_at_utc:String(BigInt(f.now)-1n)},{...signed,proof_json:null},{...row,body:{...row.body,expires_at_utc:String(BigInt(f.now)+31n)}}])assert.throws(()=>check(value));
});

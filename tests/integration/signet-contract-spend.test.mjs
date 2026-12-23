import {indexedSignetEvidenceFixture} from '../helpers/signet-evidence-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {signetContractFixture} from '../helpers/signet-contract-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const json=JSON.stringify,now='1792404000';
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
const fixture=(side,reverse)=>signetContractFixture(w,side,reverse);
function check(f,binding,actor,at=now,chain=f.bindings.first.chain){return JSON.parse(w.verify_signet_contract_binding(chain,json(f.context),actor,json(binding),at));}
function readonly(r){for(const k of flags)assert.equal(r[k],false);for(const k of ['secret_hex','preimage','signed_tx_hex','request_json','private_key'])assert(!Object.hasOwn(r,k));}

test('Signet contract bindings authenticate both funding origins for each asset and generic role',()=>{
 assert.equal(typeof w.verify_signet_contract_binding,'function');
 for(const side of ['BUY','SELL'])for(const reverse of [false,true]){const f=fixture(side,reverse);for(const leg of ['first','second']){const b=f.bindings[leg],terms=f.context.accept.payload.settlement[leg];for(const type of ['notice','frozen']){const r=check(f,b[type],type==='notice'?f.context.take.author_pubkey:b.actor,now,b.chain);readonly(r);assert.equal(r.format,'purity-signet-contract-binding-v1');assert.equal(r.leg,leg);assert.equal(r.chain,b.chain);assert.equal(r.chain_profile,terms.chain_profile);assert.equal(r.trade_id,f.context.accept.payload.trade_id);assert.equal(r.agreement_id,f.context.accept.payload.agreement_id);assert.equal(r.accept_event_id,f.context.accept.event_id);assert.equal(r.outpoint_txid,b.signed.txid);assert.equal(r.outpoint_vout,'0');assert.equal(r.funding_wtxid,type==='frozen'?b.signed.wtxid:null);assert.equal(r.notice_event_id,type==='notice'?b.notice.event.event_id:null);assert.equal(r.frozen_at_utc,type==='frozen'?now:null);assert.equal(r.amount_sat,terms.amount);assert.equal(r.script_pubkey,b.script);assert.equal(r.refund_locktime,terms.refund_locktime);assert.equal(r.fee_cap,terms.fee_cap);assert.equal(r.min_net_amount,terms.min_net_amount);assert.equal(r.ownership_verified,false);}}}
});

test('Signet contract binding rejects a wrong party profile frozen witness notice or ambiguous input',()=>{
 assert.equal(typeof w.verify_signet_contract_binding,'function');const f=fixture(),b=f.bindings.first,other=b.actor===f.context.order.author_pubkey?f.context.take.author_pubkey:f.context.order.author_pubkey;
 for(const binding of [{...b.frozen,extra:true},{...b.frozen,frozen_at_utc:String(BigInt(now)+1n)},{...b.frozen,frozen_at_utc:'01792404000'},{...b.frozen,signed_tx_hex:b.signed.signed_tx_hex+'00'},{...b.frozen,wallet_pubkey:'02'+'00'.repeat(32)},{...b.notice,leg:'second'},{...b.notice,event:{...b.notice.event,signature:'00'.repeat(64)}},{...b.notice,event:signRiskEvent(b.notice.event,v=>v.payload.script_hash='11'.repeat(32),1)},{...b.notice,event:signRiskEvent(b.notice.event,v=>v.payload.vout='1',1)}])assert.throws(()=>check(f,binding,b.actor));
 assert.throws(()=>check(f,b.frozen,other));assert.throws(()=>check(f,b.notice,'00'.repeat(32)));assert.throws(()=>check(f,b.notice,b.actor,now,b.chain==='bitcoin'?'purity':'bitcoin'));
 const bad=structuredClone(f);bad.context.accept.signature='00'.repeat(64);assert.throws(()=>check(bad,b.notice,b.actor));
 assert.throws(()=>w.verify_signet_contract_binding(b.chain,json(f.context),b.actor,json(b.notice).replace('"type":','"type":"frozen","type":'),now));
 const regtest=signetFundingFixture(false);assert.throws(()=>w.verify_signet_contract_binding(b.chain,json(regtest.context),b.actor,json(b.notice),now));
});

test('historical Signet funding binding preserves original notice freeze and expiry without renewal',()=>{
 assert.equal(typeof w.verify_signet_contract_binding,'function');const f=fixture(),b=f.bindings.first,later=String(BigInt(now)+100000n);
 for(const binding of [b.frozen,b.notice]){const initial=check(f,binding,b.actor),old=check(f,binding,b.actor,later);assert.deepEqual(old,initial);assert.throws(()=>check(f,binding,b.actor,String(BigInt(now)-1n)));}
 const future=structuredClone(f);future.context.now_utc=String(BigInt(now)+1n);assert.throws(()=>check(future,b.notice,b.actor));
});

test('a real confirmed non-HTLC Signet spend cannot be promoted by signed terms or copied inclusion JSON',()=>{
 assert.equal(typeof w.BrowserSignetConfirmedSpend.prototype.review_contract,'function');
 const {index,headers}=indexedSignetEvidenceFixture('purity',327023,'0014c84acadd8fd3ff61729e832e30e8515589a05eec');
 const path=w.BrowserSignetHeaderPath.from_electrum_headers('purity',headers);
 const scan=path.start_script_scan('0014c84acadd8fd3ff61729e832e30e8515589a05eec','327022','7200',now);let proof;
 try{scan.load_electrum_history(JSON.stringify(index.transactions.map(row=>({...row,height:String(row.height)}))));const match=JSON.parse(scan.finish(now)).matches.find(m=>m.txid==='1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5'&&m.vout==='15'),spend=match.spend;proof=scan.confirmed_spend(match.txid,match.vout,match.wtxid,index.transactions.find(row=>row.txid===spend.txid).tx_hex,now);const f=fixture(),b=f.bindings.first;for(const binding of [b.notice,b.frozen])assert.throws(()=>proof.review_contract(json(f.context),b.actor,json(binding),now));const summary=JSON.parse(proof.finish(now));readonly(summary);assert.equal(summary.spend_semantics,'unchecked');assert.throws(()=>Object.assign(new w.BrowserSignetConfirmedSpend(),summary).review_contract(json(f.context),b.actor,json(b.notice),now));}finally{proof?.free();scan.free();path.free();}
});

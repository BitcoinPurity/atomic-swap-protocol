import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import canonicalize from 'canonicalize';
import {validateSignetReceiptProposal,signetReceiptProposalReserve,signetReceiptProposalFlags} from '../../web/dist/signet-receipt-proposal.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),v=JSON.parse(readFileSync('test-vectors/local-wallet/signet-receipt-proposal-model-v1.json'));
function row(c,status='signed'){const q=c.request;return {format:'purity-signet-wallet-receipt-proposal-v1',wallet_id:q.binding.wallet_id,trade_id:q.unsigned_event.payload.trade_id,operation_nonce:q.binding.operation_nonce,context_json:c.context_json,request_json:canonicalize(q),status,created_at_utc:q.unsigned_event.created_at,approval_deadline_utc:q.approval_deadline_utc,signed_at_utc:status==='signed'?c.result.checked_at_utc:null,native_result_json:status==='signed'?canonicalize(c.result):null,completion_reserve:status==='signed'?'':signetReceiptProposalReserve(canonicalize(q)),...signetReceiptProposalFlags};}
for(const [i,c]of v.cases.entries())test(`receipt proposal journal party ${i} validates original signed and unknown records after expiry`,()=>{
 for(const status of ['signed','prepared']){const r=row(c,status);assert.equal(validateSignetReceiptProposal(r.wallet_id,r.trade_id,r,w,'1792409000').status,status);}
});
test('receipt proposal history rejects tampered binding, author, payload, reserve, time and authority',()=>{
 const original=row(v.cases[0]);
 for(const change of [r=>r.wallet_id='aa'.repeat(32),r=>r.operation_nonce='aa'.repeat(32),r=>r.trade_id='aa'.repeat(32),r=>r.receipt_authorized=true,r=>r.extra=false,r=>r.signed_at_utc=r.approval_deadline_utc,r=>r.context_json='{}',r=>r.completion_reserve='0',r=>{const n=JSON.parse(r.native_result_json);n.receipt_id='aa'.repeat(32);r.native_result_json=canonicalize(n);},r=>{const q=JSON.parse(r.request_json);q.unsigned_event.payload.receipt_id='aa'.repeat(32);r.request_json=canonicalize(q);},r=>r.native_result_json=null]){const r=structuredClone(original);change(r);assert.throws(()=>validateSignetReceiptProposal(original.wallet_id,original.trade_id,r,w,'1792409000'));}
 const pending=row(v.cases[0],'prepared');pending.completion_reserve='';assert.throws(()=>validateSignetReceiptProposal(pending.wallet_id,pending.trade_id,pending,w,'1792409000'));
});

test('prepared receipt intent rejects unknown fields and permits a shorter local approval deadline',()=>{
 const r=row(v.cases[0],'prepared');
 for(const part of ['root','proof','unsigned']){const copy=structuredClone(r),q=JSON.parse(copy.request_json);(part==='root'?q:part==='proof'?q.proof:q.unsigned_event).extra=false;copy.request_json=canonicalize(q);copy.completion_reserve=signetReceiptProposalReserve(copy.request_json);assert.throws(()=>validateSignetReceiptProposal(r.wallet_id,r.trade_id,copy,w,'1792409000'));}
 const shorter={...r,approval_deadline_utc:String(BigInt(r.approval_deadline_utc)-1n)};assert.equal(validateSignetReceiptProposal(r.wallet_id,r.trade_id,shorter,w,'1792409000').status,'prepared');
});

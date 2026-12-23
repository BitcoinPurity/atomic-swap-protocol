import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fundingDispatchHistory} from '../helpers/browser-funding-dispatch.mjs';
import {walletFundingNoticeBody} from '../../web/dist/wallet-funding-notice.js';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const e=await fundingDispatchHistory('SELL','maker','first','frozen'),snapshot=e.snapshot,c=e.e.f.context,terms=c.accept.payload.settlement,binding={trade_id:terms.trade_id,agreement_id:c.accept.payload.agreement_id,identity_pubkey:c.order.author_pubkey,role:'Initiator',terms};
test('owned notice body derives exact original contract output and ordered READY pair; Native wire validates it',()=>{
 const body=walletFundingNoticeBody(w,binding,c,snapshot,'ab'.repeat(32),'300',c.now_utc),signed=w.sign_event(JSON.stringify(body),'01'.padStart(64,'0'),'cd'.repeat(32),c.now_utc),v=JSON.parse(w.validate_browser_funding_notice(JSON.stringify(c),c.order.author_pubkey,signed,c.now_utc));
 assert.equal(v.txid,snapshot.private_material.frozen_funding.txid);assert.equal(v.vout,'0');assert.equal(v.amount,terms.first.amount);assert.equal(body.payload.ready_events[0].payload.sender_role,'Initiator');assert.equal(body.payload.ready_events[1].payload.sender_role,'Participant');
});
test('accepted frozen swap can announce funding after ACCEPT offer expiry while original READY pair and funding deadline remain live',()=>{
 const s=structuredClone(snapshot),raw=JSON.parse(s.private_material.frozen_funding.request_json),readyUntil=terms.deadlines.first_funding_utc;
 for(const [name,field,scalar] of [['initiator_ready','local_ready_json',1],['participant_ready','peer_ready_json',2]]){const event=signRiskEvent(raw.funding[name],body=>{body.expires_at=readyUntil;},scalar);raw.funding[name]=event;s.runtime[field]=JSON.stringify(event);}
 s.private_material.frozen_funding.request_json=JSON.stringify(raw);const now=String(BigInt(c.accept.expires_at)+1n),body=walletFundingNoticeBody(w,binding,c,s,'ae'.repeat(32),'30',now),signed=w.sign_event(JSON.stringify(body),'01'.padStart(64,'0'),'ce'.repeat(32),now),checked=JSON.parse(w.validate_browser_funding_notice(JSON.stringify(c),binding.identity_pubkey,signed,now));assert.equal(checked.txid,s.private_material.frozen_funding.txid);assert.equal(body.created_at,now);assert.throws(()=>walletFundingNoticeBody(w,binding,c,s,'ae'.repeat(32),'30',readyUntil));
});
test('notice preparation rejects absent funding, wrong role, expired deadline, invalid lifetime and missing READY before signing',()=>{
 for(const [b,s,n,ttl,now] of [[binding,{...snapshot,private_material:{}},'ab'.repeat(32),'300',c.now_utc],[{...binding,role:'Participant'},snapshot,'ab'.repeat(32),'300',c.now_utc],[binding,snapshot,'ab'.repeat(32),'300',terms.deadlines.first_funding_utc],[binding,snapshot,'ab'.repeat(32),'0',c.now_utc],[binding,snapshot,'ab'.repeat(32),'3601',c.now_utc],[binding,{...snapshot,runtime:{...snapshot.runtime,peer_ready_json:undefined}},'ab'.repeat(32),'300',c.now_utc]])assert.throws(()=>walletFundingNoticeBody(w,b,c,s,n,ttl,now));
});
test('notice body covers both legs in BUY/SELL and maker/taker Initiator mappings',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){const h=await fundingDispatchHistory(side,party,leg,'frozen'),ctx=h.e.f.context,t=ctx.accept.payload.settlement,actor=h.snapshot.private_material.local_author_pubkey,b={trade_id:t.trade_id,agreement_id:ctx.accept.payload.agreement_id,identity_pubkey:actor,role:leg==='first'?'Initiator':'Participant',terms:t},body=walletFundingNoticeBody(w,b,ctx,h.snapshot,'ac'.repeat(32),'300',ctx.now_utc),key=(actor===ctx.order.author_pubkey?'01':'02').padStart(64,'0'),raw=w.sign_event(JSON.stringify(body),key,'ce'.repeat(32),ctx.now_utc),v=JSON.parse(w.validate_browser_funding_notice(JSON.stringify(ctx),actor,raw,ctx.now_utc));assert.equal(v.leg,leg);assert.equal(v.txid,h.snapshot.private_material.frozen_funding.txid);assert.equal(v.amount,t[leg].amount);}
});

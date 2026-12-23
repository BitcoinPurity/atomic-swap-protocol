import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {decryptXChaCha} from './checkpoint_crypto.mjs';
const sha=b=>createHash('sha256').update(b).digest();
const digest=(tag,v)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(v))])).toString('hex');};
export function verifyReceiptRecoveryApproval(record,expected) {
 const {body,context,key_proof:proof}=record;
 assert.deepEqual(Object.keys(record).sort(),['body','context','key_proof']);
 assert.deepEqual(body,expected);assert.equal(body.kind,'regtest-recovery-authorization-v1');assert.equal(body.new_trades_allowed,false);
 assert.equal(context,digest('Purity/LocalRecoveryAuthorization/v1',body));
 const hash=Buffer.from(context,'hex');
 assert(schnorr.verify(Buffer.from(proof.identity_signature,'hex'),hash,Buffer.from(body.keys.identity_pubkey,'hex')));
 for(const field of ['first','second'])assert(secp256k1.verify(Buffer.from(proof[field+'_signature'],'hex'),hash,Buffer.from(body.keys[field+'_pubkey'],'hex'),{format:'der',prehash:false,lowS:true}));
 return 3;
}
function open(disk,key,trade) {
 assert.equal(disk.pending,null);assert.equal(disk.current_digest,disk.actual_digest);
 assert.equal(disk.actual_digest,sha(Buffer.from(JSON.stringify(disk.sealed_rows))).toString('hex'));
 assert.equal(disk.writer_epoch,disk.sealed_rows[0]);
 const decrypt=(aad,hex)=>JSON.parse(decryptXChaCha(Buffer.alloc(32,key),Buffer.from(JSON.stringify(aad)),Buffer.from(hex,'hex')));
 const rows=disk.sealed_rows[1];const found=rows.find(r=>r[0]===trade);assert(found);
 const state=decrypt(['state',trade,found[1]],found[2]);
 const actions=disk.sealed_rows[2].filter(r=>r[0]===trade).map(([id,action,hex,sent])=>({id:action,payload:decrypt(['action',id,action],hex),sent}));
 return {state,actions,revision:found[1]};
}
function event(e,proof,author,network) {
 const {event_id,signature,...body}=e;
 assert.equal(body.protocol,'purity-order');assert.equal(body.protocol_version,'1');assert.equal(body.message_type,'TRADE_RECEIPT');
 assert.equal(body.author_pubkey,author);assert.equal(body.network_context,network);
 assert.deepEqual(body.payload,{receipt_id:proof.receipt_id,receipt_body:proof.receipt_body});
 assert.equal(event_id,digest('Purity/purity-order/1/TRADE_RECEIPT',body));
 assert(schnorr.verify(Buffer.from(signature,'hex'),Buffer.from(event_id,'hex'),Buffer.from(author,'hex')));
 assert.equal(BigInt(e.expires_at)-BigInt(e.created_at),3600n);
}
const freshKinds=['isolated','funds_only','send_without_public_queue','wrong_privacy_body','fresh_privacy_consent',
 'wrong_publication_event','exact_queue_without_send','revoked_before_send','explicit_send','acknowledged_restart','cached_signature_no_renewal','restart_disabled'];
const oldKinds=['historical_queue','isolated','funds_only','send_without_public_queue','old_config_does_not_reactivate','restart_disabled'];
export function verifyNativeReceiptRecoveries(p) {
 const rows=p.public_receipt_recoveries??[];if(!rows.length)return {};
 assert.equal(rows.length,4);const seen=new Set();let cases=0,decryptions=0,signatures=0;
 for(const row of rows) {
  const {trade_index:index,party}=row;assert([0,1].includes(index)&&[0,1].includes(party));
  const id=index+':'+party;assert(!seen.has(id));seen.add(id);
  const accept=p.trades[index].accept,t=accept.payload.settlement,trade=t.trade_id;
  const initiator=(party===0)===(t.initiator_party==='maker'),role=initiator?'Initiator':'Participant';
  const author=party===0?p.order.author_pubkey:p.trades[index].take.author_pubkey;
  assert.equal(row.journal_key_byte,41+(party===0?0:index+1));
  assert.deepEqual(row.branches.map(b=>b.historical),[false,true]);
  for(const branch of row.branches) {
   const {historical:h,cases:rs,event:e,authorized:a}=branch;
   const decode=d=>{decryptions++;const v=open(d,row.journal_key_byte,trade);assert.deepEqual(v.state.signed_agreement_transcript.accept,accept);return v;};
   event(e,p.live_receipts[index*2+party].receipt,author,p.order.network_context);signatures++;
   assert.equal(branch.source_unchanged,true);assert.deepEqual(branch.runtime_calls_before,branch.runtime_calls_after);
   assert.equal(branch.imported.recovery_only,true);assert.equal(branch.imported.pending_count,0);
   assert.equal(branch.denied.exit_code,0);assert.equal(branch.denied.result.status,'not_approved');assert.equal(branch.denied.result.recovery_only,true);
   assert.equal(branch.denied.result.authorization_count,0);
   assert.equal(a.exit_code,0);assert.equal(a.result.status,'authorized');assert.equal(a.result.recovery_only,false);assert.equal(a.result.authorization_count,1);
   const pre=decode(branch.before_export),exported=decode(branch.after_export),denied=decode(branch.denied_disk),review=decode(branch.reviewed_disk),active=decode(branch.authorized_disk);
   assert.deepEqual(pre.state,exported.state);assert.deepEqual(pre.actions,exported.actions);
   assert.equal(branch.after_export.writer_epoch,branch.before_export.writer_epoch+1);
   assert.equal(denied.state.recovery_only,true);assert.equal(review.state.recovery_only,true);
   assert(!denied.actions.some(x=>x.payload.type==='TRADE_RECEIPT'));
   assert(!review.actions.some(x=>x.payload.type==='TRADE_RECEIPT'));
   const body=a.result.record.body;
   assert.equal(a.review.context,a.result.context);assert.deepEqual(a.review.review,body);
   assert.equal(body.trade_id,trade);assert.equal(body.agreement_id,accept.payload.agreement_id);assert.equal(body.role,role);
   assert.deepEqual(body.keys,{identity_pubkey:author,first_pubkey:t.first[initiator?'refund_pubkey':'redeem_pubkey'],second_pubkey:t.second[initiator?'redeem_pubkey':'refund_pubkey']});
   assert.equal(body.state_digest,digest('Purity/LocalRecoveryState/v1',review.state));
   assert.equal(body.journal_revision,String(review.revision));assert.equal(body.writer_epoch,String(branch.reviewed_disk.writer_epoch));
   signatures+=verifyReceiptRecoveryApproval(a.result.record,body);
   const expected={...review.state,recovery_only:false,recovery_authorizations:[a.result.record]};
   assert.deepEqual(active.state,expected);assert.equal(active.revision,review.revision+1);
   assert(!active.actions.some(x=>x.payload.type==='TRADE_RECEIPT'||x.payload.type==='RECEIPT_PROPOSE'));
   assert.deepEqual(active.actions.map(x=>x.id).sort(),body.chains.flatMap(c=>c.transactions.map(x=>x.action_id)).sort());
   for(const [j,leg] of ['first','second'].entries()) {
    const c=body.chains[j],chain=t[leg].chain_profile===t.context.base_chain_profile?'purity':'bitcoin';
    assert.equal(c.tip.chain_profile,t[leg].chain_profile);const hs=p.chains[chain].headers,n=Number(c.tip.height);assert(n<hs.length);
    assert.equal(c.tip.tip_hash,Buffer.from(sha(sha(Buffer.from(hs[n],'hex')))).reverse().toString('hex'));
    const times=hs.slice(Math.max(0,n-10),n+1).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((x,y)=>x-y);
    assert.equal(c.tip.mtp,String(times[Math.floor(times.length/2)]));
    assert.equal(BigInt('0x'+c.tip.chainwork),BigInt(n+1)*((1n<<256n)/((0x7fffffn<<232n)+1n)));
    assert.equal(c.funding.outpoint,p.trades[index][leg].funding.txid+':0');assert.equal(c.funding.status.state,'confirmed_spend');assert.equal(c.funding.status.refund,false);
    assert.equal(c.funding.status.txid,p.trades[index][leg].redeem.txid);
    assert.equal(c.funding.status.block_hash,p.trades[index][leg].redeem.blockhash);assert(c.funding.status.confirmations>=3);
    assert.equal(c.funding.status.confirmations,n-Number(e.payload.receipt_body[leg].block_height)+1);
   }
   assert.deepEqual(rs.map(r=>r.kind),h?oldKinds:freshKinds);
   const history=h?branch.seeded.local_public_receipts:null;
   if(h){assert.equal(history.length,1);assert.deepEqual(history[0].event,e);}else assert.equal(branch.seeded.local_public_receipts,null);
   for(const [i,r] of rs.entries()) {
    cases++;const before=decode(r.before_disk),after=decode(r.disk),{snapshot:s,cycle}=r;
    const isolated=r.kind==='isolated',prior=r.kind==='historical_queue';
    assert.equal(after.state.recovery_only,isolated?true:prior?undefined:false);
    assert.equal(s.recovery_only,isolated?true:prior?null:false);
    assert.deepEqual(s.local_public_receipts,after.state.local_public_receipts??null);
    assert.deepEqual(s.public_receipt_publications,after.state.public_receipt_publications??null);
    const pub=after.actions.filter(x=>x.payload.type==='TRADE_RECEIPT');
    assert.deepEqual(s.pending_public_receipts,pub.filter(x=>!x.sent).map(({sent,...x})=>x));
    assert.equal(r.before.non_public_outbox_after,s.non_public_outbox_after);
    const fixed=x=>{const v=structuredClone(x);delete v.local_public_receipts;delete v.public_receipt_publications;delete v.watch_cursors;return v;};
    assert.deepEqual(fixed(before.state),fixed(after.state));
    assert.deepEqual(before.actions.filter(x=>x.payload.type!=='TRADE_RECEIPT'),after.actions.filter(x=>x.payload.type!=='TRADE_RECEIPT'));
    assert.deepEqual(cycle.receipt_proposals,[]);
    const config=r.receipt_config;
    assert.equal(config.trade_id,trade);assert.equal(config.relay_urls.length,2);
    const signing=config.public_receipt,publishing=config.public_receipt_publication;
    const expectedSigning=r.kind==='wrong_privacy_body'?'ab'.repeat(32):['fresh_privacy_consent','cached_signature_no_renewal','old_config_does_not_reactivate'].includes(r.kind)?e.payload.receipt_id:null;
    if(expectedSigning)assert.equal(signing.approve.receipt_id,expectedSigning);else assert.equal(signing,undefined);
    const expectedQueue=r.kind==='wrong_publication_event'?'ab'.repeat(32):['historical_queue','exact_queue_without_send','old_config_does_not_reactivate'].includes(r.kind)?e.event_id:null;
    if(expectedQueue)assert.equal(publishing.approve.event_id,expectedQueue);else assert.equal(publishing?.approve,undefined);
    const mustSend=['send_without_public_queue','wrong_publication_event','explicit_send','acknowledged_restart','cached_signature_no_renewal','old_config_does_not_reactivate'].includes(r.kind);
    assert.equal(publishing?.send??false,mustSend);
    if(r.kind==='fresh_privacy_consent'){assert(Number(e.created_at)>=r.window_utc[0]&&Number(e.created_at)<=r.window_utc[1]);assert(BigInt(e.created_at)>=BigInt(body.reviewed_at_utc));}
    if(r.kind==='exact_queue_without_send'){const at=Number(s.public_receipt_publications[0].authorized_at_utc);assert(at>=r.window_utc[0]&&at<=r.window_utc[1]&&at>=Number(e.created_at));}
    const ps=cycle.public_receipt_publications,ss=cycle.public_receipts;
    for(const result of [...ps,...ss])assert.equal(result.trade_id,trade);
    if(h) {
     assert.deepEqual(s.local_public_receipts,history);
     assert.equal(ps.length,['historical_queue','send_without_public_queue','old_config_does_not_reactivate'].includes(r.kind)?1:0);
     assert.equal(ss.length,r.kind==='old_config_does_not_reactivate'?1:0);
     if(r.kind==='historical_queue'){assert.equal(ps[0].status,'queued');assert.equal(pub.length,1);}
     else assert.equal(pub.length,0);
     if(r.kind==='old_config_does_not_reactivate'){assert.equal(ss[0].status,'already_prepared');assert.deepEqual(ss[0].event,e);assert.equal(ps[0].status,'already_authorized');assert.deepEqual(ps[0].event,e);}
    } else {
     const hasSignature=i>=4,hasGrant=i>=6;
     assert.equal((s.local_public_receipts??[]).length,Number(hasSignature));
     assert.equal((s.public_receipt_publications??[]).length,Number(hasGrant));
     if(hasSignature){assert.deepEqual(s.local_public_receipts[0].event,e);assert.equal(s.local_public_receipts[0].consented_at_utc,e.created_at);}
     if(hasGrant){assert.equal(s.public_receipt_publications[0].event_id,e.event_id);assert.equal(pub.length,1);assert.equal(Boolean(pub[0].sent),i>=8);}
     else assert.equal(pub.length,0);
     const status={wrong_privacy_body:'approval_mismatch',fresh_privacy_consent:'prepared',cached_signature_no_renewal:'already_prepared'}[r.kind];
     assert.equal(ss.length,status?1:0);if(status)assert.equal(ss[0].status,status);
     if(['fresh_privacy_consent','cached_signature_no_renewal'].includes(r.kind))assert.deepEqual(ss[0].event,e);
     assert.equal(ps.length,[2,5,6,8,9,10].includes(i)?1:0);
     if(i===5)assert.equal(ps[0].status,'approval_mismatch');if(i===6){assert.equal(ps[0].status,'queued');assert.deepEqual(ps[0].event,e);}
     if(i===8)assert.deepEqual(ps[0].transport,{status:'transport_accepted',attempts:2,accepted_relays:2});
    }
    if(r.kind==='send_without_public_queue'||r.kind==='old_config_does_not_reactivate'||r.kind==='acknowledged_restart'||r.kind==='cached_signature_no_renewal')
     assert.deepEqual(ps[0].transport,{status:'no_pending',attempts:0,accepted_relays:0});
    const publishes=!h&&i>=8;
    assert.equal(r.publications.length,publishes?2:0);for(const sent of r.publications)assert.deepEqual(sent.outer,e);
    assert(r.window_utc.every(Number.isSafeInteger));assert(r.window_utc[0]<=r.window_utc[1]);
    if(h||(!h&&i>=4))assert(r.window_utc[1]<Number(e.expires_at));
   }
   assert.deepEqual(branch.stored,h?[[],[]]:[[e],[e]]);
  }
 }
 return {native_receipt_recovery_copies:8,native_receipt_recovery_cases:cases,receipt_recovery_signature_checks:signatures,receipt_recovery_snapshots_decrypted:decryptions};
}

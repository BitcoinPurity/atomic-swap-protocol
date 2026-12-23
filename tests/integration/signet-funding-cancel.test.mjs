import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash,createPublicKey,verify} from 'node:crypto';
import canonicalize from 'canonicalize';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {signetCancelFixture} from '../helpers/signet-cancel.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),j=JSON.stringify,sha=b=>createHash('sha256').update(b).digest();
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(Number(n));return b;},u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
function prepare(f,request=f.request,seed=f.seed,nonce=f.nonce){return JSON.parse(w.prepare_signet_funding_cancel(Uint8Array.from(seed),nonce,j(request)));}
function sign(f,p=prepare(f),request=f.request){return JSON.parse(w.sign_signet_funding_cancel(Uint8Array.from(f.seed),f.nonce,j(request),p.unsigned_tx_hex));}
function check(f,c,request=f.request){return JSON.parse(w.verify_signet_funding_cancel(j(request),f.wallet.pubkey,f.own.local_author_pubkey,c.signed_tx_hex));}
function independent(f,p,c){
 const inputs=f.funding.inputs,points=Buffer.concat(inputs.map(i=>Buffer.concat([Buffer.from(i.txid,'hex').reverse(),u32(i.vout)]))),sequences=Buffer.concat(inputs.map(()=>u32(0xfffffffd))),total=inputs.reduce((s,i)=>s+BigInt(i.amount),0n),net=total-BigInt(f.request.parameters.fee_sat);
 const output=Buffer.concat([u64(net),Buffer.from([22]),Buffer.from(f.wallet.script_pubkey,'hex')]);
 const unsigned=Buffer.concat([u32(2),Buffer.from([inputs.length]),...inputs.map(i=>Buffer.concat([Buffer.from(i.txid,'hex').reverse(),u32(i.vout),Buffer.from([0]),u32(0xfffffffd)])),Buffer.from([1]),output,u32(0)]);
 assert.equal(p.unsigned_tx_hex,unsigned.toString('hex'));assert.equal(p.txid,Buffer.from(sha(sha(unsigned))).reverse().toString('hex'));
 const tag=sha('Purity/SignetFundingCancelRequest/v1');assert.equal(p.request_digest,sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(f.request))])).toString('hex'));
 const raw=Buffer.from(c.signed_tx_hex,'hex');assert.deepEqual(raw.subarray(4,6),Buffer.from([0,1]));assert.deepEqual(raw.subarray(6,unsigned.length-2),unsigned.subarray(4,-4));assert.deepEqual(raw.subarray(-4),u32(0));
 const key=createPublicKey({type:'spki',format:'der',key:Buffer.from('3036301006072a8648ce3d020106052b8104000a032200'+f.wallet.pubkey,'hex')});
 let cursor=unsigned.length-2;
 for(const [index,input] of inputs.entries()){
  assert.equal(raw[cursor++],2);const size=raw[cursor++],sig=raw.subarray(cursor,cursor+size);cursor+=size;assert.equal(sig.at(-1),1);assert.equal(raw[cursor++],33);assert.equal(raw.subarray(cursor,cursor+33).toString('hex'),f.wallet.pubkey);cursor+=33;
  const preimage=Buffer.concat([u32(2),sha(sha(points)),sha(sha(sequences)),points.subarray(index*36,index*36+36),Buffer.from('1976a914'+f.wallet.script_pubkey.slice(4)+'88ac','hex'),u64(input.amount),u32(0xfffffffd),sha(sha(output)),u32(0),u32(1)]);
  assert.equal(p.sign_requests[index].sighash_hex,sha(sha(preimage)).toString('hex'));assert(verify('sha256',sha(preimage),key,sig.subarray(0,-1)));
 }
 assert.equal(cursor,raw.length-4);assert.equal(c.wtxid,Buffer.from(sha(sha(raw))).reverse().toString('hex'));
 assert.equal(c.vsize,String(Math.ceil((unsigned.length*3+raw.length)/4)));assert(BigInt(c.vsize)<=BigInt(p.max_vsize));
}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`Signet cancel ${side}/${initiator}/${party} reconstructs all original inputs and verifies independent BIP143 signatures`,()=>{
 assert.equal(typeof w.prepare_signet_funding_cancel,'function');const f=signetCancelFixture(side,initiator,party),p=prepare(f),c=sign(f,p);independent(f,p,c);
 assert.equal(p.format,'purity-signet-funding-cancel-template-v1');assert.equal(c.format,'purity-signet-funding-cancel-candidate-v1');assert.equal(c.original_funding_watch_required,true);assert.equal(c.htlc_refund_watch_required,true);assert.equal(c.funding_txid,f.signed.txid);assert.equal(c.funding_wtxid,f.signed.wtxid);assert.equal(c.return_script,f.wallet.script_pubkey);assert(BigInt(c.fee_sat)>BigInt(f.funding.local_fee_cap));assert.deepEqual(check(f,c),c);
 assert.deepEqual(JSON.parse(w.finalize_signet_funding_cancel(j(f.request),f.wallet.pubkey,f.own.local_author_pubkey,p.unsigned_tx_hex,j(c.signatures))),c);
 for(const name of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(c[name],false);
});
test('Signet cancel refuses wrong owner, role, nonce, profile, original signature and unsigned template',()=>{
 const f=signetCancelFixture(),p=prepare(f),c=sign(f,p),other=signetCancelFixture('SELL','maker','taker');
 assert.throws(()=>prepare(f,f.request,f.peer_seed,f.peer_nonce));assert.throws(()=>prepare(f,f.request,f.seed,'00'.repeat(32)));assert.throws(()=>prepare(f,f.request,new Array(32).fill(19)));
 const wrong=structuredClone(f.request),ctx=JSON.parse(wrong.funding_context_json);ctx.asset_limits.base_chain_profile='ab'.repeat(32);wrong.funding_context_json=j(ctx);assert.throws(()=>prepare(f,wrong));
 const signature=structuredClone(f.request),b=Buffer.from(signature.signed_funding_hex,'hex');b[b.length-40]^=1;signature.signed_funding_hex=b.toString('hex');assert.throws(()=>prepare(f,signature));
 const unsigned=Buffer.from(p.unsigned_tx_hex,'hex');unsigned[unsigned.length-10]^=1;assert.throws(()=>w.sign_signet_funding_cancel(Uint8Array.from(f.seed),f.nonce,j(f.request),unsigned.toString('hex')));
 assert.throws(()=>w.verify_signet_funding_cancel(j(f.request),other.wallet.pubkey,f.own.local_author_pubkey,c.signed_tx_hex));assert.throws(()=>w.verify_signet_funding_cancel(j(f.request),f.wallet.pubkey,other.own.local_author_pubkey,c.signed_tx_hex));
});
test('Signet cancel termination binds original local ABORT or own funding cutoff without treating expiry as absence',()=>{
 const f=signetCancelFixture();for(const mutation of [r=>r.termination={kind:'PEER_ABORT',abort_event_json:r.termination.abort_event_json},r=>r.termination={kind:'CUTOFF_PASSED'},r=>r.termination={kind:'LOCAL_ABORT',abort_event_json:'{}'},r=>r.now_utc=String(f.at+1),r=>r.frozen_at_utc=String(f.at+4)]){const bad=structuredClone(f.request);mutation(bad);assert.throws(()=>prepare(f,bad));}
 const peer=signetCancelFixture('SELL','maker','taker'),otherTrade=signetCancelFixture('BUY','maker','maker');
 for(const abort of [peer.request.termination.abort_event_json,otherTrade.request.termination.abort_event_json]){const bad=structuredClone(f.request);bad.termination.abort_event_json=abort;assert.throws(()=>prepare(f,bad));}
 const ctx={...JSON.parse(f.request.funding_context_json),now_utc:f.request.now_utc},ack=w.sign_signet_swap_control(Uint8Array.from(f.seed),f.nonce,j(ctx),j({message_type:'ABORT_ACK',peer_abort_json:peer.request.termination.abort_event_json,expires_at:String(f.at+53)}),'4c'.repeat(32),new Uint8Array(32).fill(47)),badAck=structuredClone(f.request);badAck.termination.abort_event_json=ack;assert.throws(()=>prepare(f,badAck));
 const later=structuredClone(f.request);later.now_utc=String(f.at+1000);assert.equal(prepare(f,later).termination.abort_event_id,JSON.parse(f.request.termination.abort_event_json).event_id);
 for(const party of ['maker','taker']){const f=signetCancelFixture('SELL','maker',party),request=structuredClone(f.request),ctx=JSON.parse(request.funding_context_json),deadline=ctx.accept.payload.settlement.deadlines[f.own.local_leg==='first'?'first_funding_utc':'second_funding_utc'];request.termination={kind:'CUTOFF_PASSED'};request.now_utc=deadline;const p=prepare(f,request);assert.equal(p.termination.cutoff_utc,deadline);request.now_utc=String(BigInt(deadline)-1n);assert.throws(()=>prepare(f,request));}
});
test('Signet cancel requires canonical bounded amounts, positive fee increment and owner return above local floor',()=>{
 const f=signetCancelFixture();for(const parameters of [{fee_sat:'1000'},{fee_sat:'1999'},{fee_sat:'5000',local_fee_cap:'4999'},{fee_sat:'05000'},{fee_sat:5000},{min_fee_increment_sat:'0'},{min_fee_increment_sat:'18446744073709551615'},{local_min_net_amount:'2100000000000000'},{local_fee_cap:'2100000000000001'},{return_script:'0014'+'aa'.repeat(20)}]){const r=structuredClone(f.request);Object.assign(r.parameters,parameters);assert.throws(()=>prepare(f,r));}
 for(const value of ['-1','01','18446744073709551616']){const r=structuredClone(f.request);r.now_utc=value;assert.throws(()=>prepare(f,r));}
 const raw=j(f.request).replace('"fee_sat":"5000"','"fee_sat":"5000","fee_sat":"6000"');assert.throws(()=>w.prepare_signet_funding_cancel(Uint8Array.from(f.seed),f.nonce,raw));
});
test('Signet cancel external assembly refuses extra signatures, wrong pubkey, SIGHASH mode, high-S and witness/output mutation',()=>{
 const f=signetCancelFixture(),p=prepare(f),c=sign(f,p);const finish=records=>w.finalize_signet_funding_cancel(j(f.request),f.wallet.pubkey,f.own.local_author_pubkey,p.unsigned_tx_hex,j(records));
 assert.throws(()=>finish([]));assert.throws(()=>finish([...c.signatures,c.signatures[0]]));const wrong=structuredClone(c.signatures);wrong[0].pubkey='02'+'11'.repeat(32);assert.throws(()=>finish(wrong));
 const mode=structuredClone(c.signatures);mode[0].signature_hex=mode[0].signature_hex.slice(0,-2)+'81';assert.throws(()=>finish(mode));
 for(const offset of [0,10,Buffer.from(c.signed_tx_hex,'hex').length-40]){const raw=Buffer.from(c.signed_tx_hex,'hex');raw[offset]^=1;assert.throws(()=>check(f,{signed_tx_hex:raw.toString('hex')}));}
 const high=structuredClone(c.signatures),sig=secp256k1.Signature.fromBytes(Buffer.from(high[0].signature_hex.slice(0,-2),'hex'),'der');high[0].signature_hex=Buffer.from(new secp256k1.Signature(sig.r,secp256k1.Point.Fn.ORDER-sig.s).toBytes('der')).toString('hex')+'01';assert.throws(()=>finish(high));
});

test('Signet cancel preserves the complete one-input and maximum32 input sets and rejects an oversized original',()=>{
 for(const count of [1,32]){const f=signetCancelFixture(),total=f.funding.inputs.reduce((sum,i)=>sum+BigInt(i.amount),0n),each=total/BigInt(count);f.funding.inputs=Array.from({length:count},(_,i)=>({txid:(i+1).toString(16).padStart(2,'0').repeat(32),vout:String(i),amount:String(i===count-1?total-each*BigInt(count-1):each),script_pubkey:f.wallet.script_pubkey}));f.request.funding_request_json=j(f.funding);const context=j({...JSON.parse(f.request.funding_context_json),now_utc:f.request.frozen_at_utc}),original=JSON.parse(w.build_signet_funding_template(f.chain,context,j(f.funding),f.wallet.pubkey));f.signed=JSON.parse(w.sign_signet_funding_template(Uint8Array.from(f.seed),f.chain,context,j(f.funding),original.unsigned_tx_hex));f.request.signed_funding_hex=f.signed.signed_tx_hex;const p=prepare(f),c=sign(f,p);assert.equal(p.sign_requests.length,count);assert.equal(c.signatures.length,count);independent(f,p,c);assert.deepEqual(check(f,c),c);if(count===32){f.funding.inputs.push({...f.funding.inputs[0],txid:'ff'.repeat(32)});f.request.funding_request_json=j(f.funding);assert.throws(()=>prepare(f));}}
});

test('Signet cancel cutoff rejects unknown fields and versioned requests cannot hide extra data',()=>{
 const f=signetCancelFixture(),context=JSON.parse(f.request.funding_context_json),deadline=context.accept.payload.settlement.deadlines.first_funding_utc;
 for(const change of [r=>r.termination={kind:'CUTOFF_PASSED',extra:true},r=>r.extra=true,r=>r.format='purity-signet-funding-cancel-request-v2']){const r=structuredClone(f.request);r.now_utc=deadline;change(r);assert.throws(()=>prepare(f,r));}
});

test('Signet cancel local request preserves individually valid large original source strings with a bounded outer envelope',()=>{
 const f=signetCancelFixture(),wide=structuredClone(f.request);for(const name of ['funding_context_json','funding_request_json']){assert(Buffer.byteLength(wide[name])<32760);wide[name]=' '.repeat(32760-Buffer.byteLength(wide[name]))+wide[name];assert.equal(Buffer.byteLength(wide[name]),32760);}
 assert(Buffer.byteLength(j(wide))>32768);assert.equal(JSON.parse(w.verify_signet_swap_ownership(Uint8Array.from(f.seed),f.nonce,wide.funding_context_json)).trade_id,f.own.trade_id);
 const p=prepare(f,wide),c=sign(f,p,wide);assert.equal(c.signed_tx_hex,sign(f).signed_tx_hex);assert.deepEqual(check(f,c,wide),c);assert.notEqual(p.request_digest,prepare(f).request_digest);
 const huge=structuredClone(f.request);huge.funding_context_json=' '.repeat(1048576)+huge.funding_context_json;assert.throws(()=>prepare(f,huge));
});

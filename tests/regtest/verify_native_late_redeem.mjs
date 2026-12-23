import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {secp256k1} from '@noble/curves/secp256k1.js';
import canonicalize from 'canonicalize';
import {htlcScript,verifyRedeem} from './verify_funding_preparation.mjs';
import {headers,block} from './verify_ancestor_inputs.mjs';

const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const field=b=>{assert(b.length<253);return Buffer.concat([Buffer.from([b.length]),b]);};

export function verifyAdversarialRefund(candidate,terms,funding) {
 assert.match(candidate.raw_hex,/^(?:[0-9a-f]{2})+$/);
 const term=terms.first,bytes=Buffer.from(candidate.raw_hex,'hex');let offset=0;
 const read=n=>{assert(offset+n<=bytes.length);const b=bytes.subarray(offset,offset+n);offset+=n;return b;};
 const count=()=>{const n=read(1)[0];assert(n<253);return n;};
 const version=read(4);assert.equal(version.readUInt32LE(),2);
 assert.equal(count(),0);assert.equal(count(),1);assert.equal(count(),1);
 const point=read(36);assert.equal(Buffer.from(point.subarray(0,32)).reverse().toString('hex'),funding.frozen_funding.txid);
 assert.equal(candidate.funding_txid,funding.frozen_funding.txid);assert.equal(point.readUInt32LE(32),0);
 assert.equal(count(),0);const sequence=read(4);assert.equal(sequence.readUInt32LE(),0xfffffffd);
 assert.equal(candidate.sequence,0xfffffffd);assert.equal(count(),1);
 const amount=read(8),destination=read(count());assert.equal(destination.toString('hex'),term.refund_script);
 assert.equal(candidate.destination,term.refund_script);
 assert.equal(count(),3);const signature=read(count());assert.equal(count(),0);const script=read(count());
 assert.deepEqual(script,htlcScript(term,terms.secret_hash));
 const lock=read(4);assert.equal(String(lock.readUInt32LE()),term.refund_locktime);
 assert.equal(candidate.locktime,term.refund_locktime);assert.equal(offset,bytes.length);
 const output=Buffer.concat([amount,field(destination)]),value=Buffer.alloc(8);value.writeBigUInt64LE(BigInt(term.amount));
 const base=Buffer.concat([version,Buffer.from([1]),point,Buffer.from([0]),sequence,Buffer.from([1]),output,lock]);
 assert.equal(Buffer.from(double(base)).reverse().toString('hex'),candidate.txid);
 const hash=double(Buffer.concat([version,double(point),double(sequence),point,field(script),value,
  sequence,double(output),lock,u32(1)]));
 assert.equal(signature.at(-1),1);
 assert(secp256k1.verify(signature.subarray(0,-1),hash,Buffer.from(term.refund_pubkey,'hex'),
  {prehash:false,lowS:true,format:'der'}),'BIP143 refund signature');
 const net=amount.readBigUInt64LE(),fee=BigInt(term.amount)-net;
 assert.equal(net.toString(),candidate.amount_sat);assert.equal(fee.toString(),candidate.fee_sat);
 assert(fee>0n&&fee<=BigInt(term.fee_cap)&&net>=BigInt(term.min_net_amount));
 return fee;
}

export function verifyNativeLateRedeem(p) {
 const s=p.settlement,r=s.late_first_redeem,terms=p.accept.payload.settlement,f=p.funding_preparation;
 assert.equal(r.scope,'native-late-first-redeem-v1');assert(['equal','mature'].includes(r.mode));
 assert.equal(verifyAdversarialRefund(r.candidate,terms,f.first),500n);
 const tag=sha(Buffer.from('Purity/ChainProfile/v1'));
 assert.equal(sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(r.chain.profile))])).toString('hex'),
  terms.first.chain_profile,'chain profile commitment');
 assert.equal(r.chain.profile.network,'regtest');assert.equal(r.chain.profile.runtime_enabled,true);
 const lock=Number(terms.first.refund_locktime),creator=p.reverse?1:0,participant=1-creator;
 const path=headers(r.chain);assert.equal(path[0],r.chain.profile.identity.genesis_hash);
 assert.equal(path[Number(r.chain.profile.identity.anchor_height)],r.chain.profile.identity.anchor_hash);
 for(const tip of [r.equal_tip,r.boundary_tip,r.after_confirmation.tip])
  headers({...r.chain,tip,headers:r.chain.headers.slice(0,tip.blocks+1)});
 assert.equal(r.equal_tip.mediantime,lock);assert.equal(r.equal_acceptance.txid,r.candidate.txid);
 assert.equal(r.equal_acceptance.allowed,false);assert.equal(r.equal_acceptance['reject-reason'],'non-final');
 assert.equal(r.boundary_tip.mediantime,lock+(r.mode==='mature'?1:0));
 if(r.mode==='mature'){assert.equal(r.mature_acceptance.txid,r.candidate.txid);assert.equal(r.mature_acceptance.allowed,true);}
 else assert(!Object.hasOwn(r,'mature_acceptance'));
 const unspent=r.boundary_utxo;assert(unspent&&unspent.confirmations>0);assert.equal(unspent.bestblock,r.boundary_tip.bestblockhash);
 assert.equal(unspent.coinbase,false);assert.equal(unspent.scriptPubKey.hex,'0020'+sha(htlcScript(terms.first,terms.secret_hash)).toString('hex'));
 const [whole,fraction='']=String(unspent.value).split('.');
 assert.equal(BigInt(whole)*100000000n+BigInt(fraction.padEnd(8,'0')),BigInt(terms.first.amount));
 assert.deepEqual(r.boundary_mempool,[]);
 for(const pair of [r.before_boundary,r.after_boundary,r.after_confirmation.probes]) {
  assert.equal(pair[creator].secret_exposure_possible,true);assert.equal(pair[participant].observed_secret,true);
  assert.equal(pair[creator].initiator_secret_hash,terms.secret_hash);
  assert.equal(pair[creator].queued_second_redeem_txid,s.second_redeem.txid);
 }
 assert.equal(r.after_boundary[participant].queued_first_redeem_txid,null);
 assert(r.after_confirmation.tip.mediantime>lock);assert.equal(r.after_confirmation.funding_utxo,null);
 assert.equal(r.after_confirmation.acceptance.txid,r.candidate.txid);
 assert.equal(r.after_confirmation.acceptance.allowed,false);
 assert.equal(r.after_confirmation.acceptance['reject-reason'],'missing-inputs');
 const actual=r.chain.redeem;assert.equal(actual.txid,s.first_redeem.txid);assert.equal(actual.hex,s.first_redeem.hex);
 const height=path.indexOf(actual.blockhash);assert(height>r.boundary_tip.blocks);
 assert.equal(block(r.chain.redeem_block,actual.blockhash).find(t=>t.txid===actual.txid)?.raw.toString('hex'),actual.hex);
 assert.equal(actual.confirmations,r.chain.tip.blocks-height+1);
 assert.equal(r.after_confirmation.probes[participant].queued_first_redeem_txid,actual.txid);
 assert(r.after_confirmation.probes[participant].first_redeem_confirmation);
 const secret=verifyRedeem(actual,terms.first,f.first.frozen_funding.txid,terms.secret_hash);
 assert.equal(verifyRedeem(s.second_redeem,terms.second,f.second.frozen_funding.txid,terms.secret_hash),secret);
 return {header_pow_checks:path.length,refund_signature_checks:1,redeem_signature_checks:2,
  strict_mtp_equal_rejected:true,mature_refund_candidate_checked:r.mode==='mature',
  confirmed_redeem_blocks_refund:true,exposure_monotonic:true,secret};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
 assert.equal(process.argv[2],'--private-input');const raw=readFileSync(process.argv[3]),p=JSON.parse(raw);
 const checked=verifyNativeLateRedeem(p),temp=mkdtempSync(join(tmpdir(),'purity-late-verify-'));
 try {
  const baseline=structuredClone(p);delete baseline.settlement.late_first_redeem;
  const file=join(temp,'baseline.json');writeFileSync(file,JSON.stringify(baseline),{mode:0o600});
  execFileSync(process.execPath,['tests/regtest/verify_continuous_negotiation.mjs',file],{stdio:'pipe'});
 } finally {rmSync(temp,{recursive:true});}
 const changes=[
  x=>{x.settlement.late_first_redeem.equal_tip.mediantime++;},
  x=>{x.settlement.late_first_redeem.equal_acceptance.allowed=true;},
  x=>{x.settlement.late_first_redeem.boundary_utxo=null;},
  x=>{x.settlement.late_first_redeem.boundary_mempool=[x.settlement.late_first_redeem.candidate.txid];},
  x=>{x.settlement.late_first_redeem.candidate.funding_txid='00'.repeat(32);},
  x=>{x.settlement.late_first_redeem.candidate.fee_sat='501';},
  x=>{x.settlement.late_first_redeem.after_boundary[x.reverse?1:0].secret_exposure_possible=false;},
  x=>{x.settlement.late_first_redeem.after_boundary[x.reverse?0:1].observed_secret=false;},
  x=>{x.settlement.late_first_redeem.after_confirmation.acceptance.allowed=true;},
  x=>{x.settlement.late_first_redeem.chain.redeem.txid='00'.repeat(32);},
  x=>{x.settlement.late_first_redeem.chain.headers[101]='00'.repeat(80);},
  x=>{x.settlement.late_first_redeem.chain.profile.chain=x.reverse?'purity':'bitcoin';},
  x=>{x.settlement.late_first_redeem.candidate.raw_hex+='g0';},
 ];
 if(p.settlement.late_first_redeem.mode==='mature')changes.push(x=>{x.settlement.late_first_redeem.mature_acceptance.allowed=false;});
 for(const change of changes){const copy=structuredClone(p);change(copy);assert.throws(()=>verifyNativeLateRedeem(copy));}
 const project=value=>{
  if(typeof value==='string'&&value.includes(checked.secret))return {preimage_redacted:true,sha256:sha(Buffer.from(value)).toString('hex')};
  if(Array.isArray(value))return value.map(project);
  if(value&&typeof value==='object'){assert(!Object.hasOwn(value,'secret_hex'));return Object.fromEntries(Object.entries(value).filter(([k])=>k!=='sealed_rows').map(([k,v])=>[k,project(v)]));}
  return value;
 };
 const {secret,...verification}=checked,report=project(p);
 assert(!JSON.stringify(report).includes(secret));
 console.log(JSON.stringify({report,verification:{...verification,private_input_sha256:sha(raw).toString('hex'),
  public_body_sha256:sha(Buffer.from(JSON.stringify(report))).toString('hex'),
  negative_cases_rejected:changes.length,full_native_baseline_verified:true,
  private_witness_required_for_reverification:true,preimages_removed:true}}));
}

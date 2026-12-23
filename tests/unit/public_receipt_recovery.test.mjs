import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr,secp256k1} from '@noble/curves/secp256k1.js';
import {verifyReceiptRecoveryApproval} from '../regtest/verify_public_receipt_recovery.mjs';
const key=n=>Buffer.from(n.toString(16).padStart(64,'0'),'hex');
function record() {
 const body={kind:'regtest-recovery-authorization-v1',trade_id:'11'.repeat(32),agreement_id:'22'.repeat(32),role:'Initiator',
  keys:{identity_pubkey:Buffer.from(schnorr.getPublicKey(key(1))).toString('hex'),
   first_pubkey:Buffer.from(secp256k1.getPublicKey(key(2))).toString('hex'),second_pubkey:Buffer.from(secp256k1.getPublicKey(key(3))).toString('hex')},
  new_trades_allowed:false,reviewed_at_utc:'1791390000'};
 const sha=b=>createHash('sha256').update(b).digest(),tag=sha(Buffer.from('Purity/LocalRecoveryAuthorization/v1'));
 const hash=sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))]));
 return {body,context:hash.toString('hex'),key_proof:{identity_signature:Buffer.from(schnorr.sign(hash,key(1))).toString('hex'),
  first_signature:secp256k1.Signature.fromBytes(secp256k1.sign(hash,key(2),{prehash:false})).toHex('der'),
  second_signature:secp256k1.Signature.fromBytes(secp256k1.sign(hash,key(3),{prehash:false})).toHex('der')}};
}
test('receipt recovery approval verifies actual identity and both HTLC key proofs',()=>{
 const r=record();assert.equal(verifyReceiptRecoveryApproval(r,r.body),3);
});
test('receipt recovery approval rejects altered domain key proof and role',()=>{
 const r=record();for(const change of [
  x=>{x.context='00'.repeat(32);},x=>{x.body.new_trades_allowed=true;},x=>{x.body.role='Participant';},
  x=>{x.key_proof.first_signature=x.key_proof.second_signature;},x=>{x.key_proof.identity_signature='00'.repeat(64);},
 ]){const copy=structuredClone(r);change(copy);assert.throws(()=>verifyReceiptRecoveryApproval(copy,r.body));}
});

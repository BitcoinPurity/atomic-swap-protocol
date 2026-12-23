import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import canonicalize from 'canonicalize';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {htlcScript,verifyFunding} from './verify_funding_preparation.mjs';

const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const field=b=>{assert(b.length<253);return Buffer.concat([Buffer.from([b.length]),b]);};

export function buildAdversarialRefund({profile,terms,funding,fee,scalar}) {
 assert.equal(profile.network,'regtest');assert.equal(profile.runtime_enabled,true);
 assert([10,11,12,20,30,31,32,33].includes(scalar));
 const term=terms.first,tag=sha(Buffer.from('Purity/ChainProfile/v1'));
 assert.equal(term.chain_profile,sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(profile))])).toString('hex'));
 assert.equal(typeof fee,'string');assert.match(fee,/^[1-9][0-9]*$/);
 const amount=BigInt(term.amount),paid=BigInt(fee),net=amount-paid;
 assert(paid<=BigInt(term.fee_cap)&&net>=BigInt(term.min_net_amount)&&net>0n);
 const key=Buffer.alloc(32);key[31]=scalar;
 assert.equal(Buffer.from(secp256k1.getPublicKey(key,true)).toString('hex'),term.refund_pubkey);
 assert.match(terms.secret_hash,/^[0-9a-f]{64}$/);
 const script=htlcScript(term,terms.secret_hash);
 verifyFunding(funding,amount,script);
 const id=funding.frozen_funding.txid,version=u32(2),sequence=u32(0xfffffffd),lock=u32(Number(term.refund_locktime));
 const outpoint=Buffer.concat([Buffer.from(id,'hex').reverse(),u32(0)]);
 const destination=Buffer.from(term.refund_script,'hex'),output=Buffer.concat([u64(net),field(destination)]);
 const sighash=double(Buffer.concat([version,double(outpoint),double(sequence),outpoint,field(script),
  u64(amount),sequence,double(output),lock,u32(1)]));
 const signature=Buffer.concat([secp256k1.sign(sighash,key,{prehash:false,lowS:true,format:'der'}),Buffer.from([1])]);
 const input=Buffer.concat([outpoint,Buffer.from([0]),sequence]);
 const base=Buffer.concat([version,Buffer.from([1]),input,Buffer.from([1]),output,lock]);
 const raw=Buffer.concat([version,Buffer.from([0,1,1]),input,Buffer.from([1]),output,
  Buffer.from([3]),field(signature),Buffer.from([0]),field(script),lock]);
 return {raw_hex:raw.toString('hex'),txid:Buffer.from(double(base)).reverse().toString('hex'),
  funding_txid:id,fee_sat:fee,amount_sat:net.toString(),destination:term.refund_script,
  locktime:term.refund_locktime,sequence:0xfffffffd};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
 assert.equal(process.argv[2],'--public-regtest-fixtures');
 process.stdout.write(JSON.stringify(buildAdversarialRefund(JSON.parse(readFileSync(0)))));
}

import assert from 'node:assert/strict';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {hash} from './browser-chain.mjs';

export function highSFunding(rawHex) {
  const raw=Buffer.from(rawHex,'hex');let at=6;
  assert.equal(raw[4],0);assert.equal(raw[5],1);
  const count=()=>{const n=raw[at++];assert(n<253);return n;};
  const inputs=count();assert(inputs>0&&inputs<=32);
  for(let i=0;i<inputs;i++){at+=36;const length=count();at+=length+4;}
  const outputs=count();for(let i=0;i<outputs;i++){at+=8;const length=count();at+=length;}
  const end=at,witness=[];
  for(let i=0;i<inputs;i++){
    assert.equal(count(),2);const length=count(),signature=raw.subarray(at,at+length);at+=length;
    assert.equal(signature.at(-1),1);
    const parsed=secp256k1.Signature.fromBytes(signature.subarray(0,-1),'der');assert.equal(parsed.hasHighS(),false);
    const changed=new secp256k1.Signature(parsed.r,secp256k1.Point.Fn.ORDER-parsed.s);
    assert.equal(changed.hasHighS(),true);
    const encoded=Buffer.concat([Buffer.from(changed.toBytes('der')),Buffer.from([1])]);
    const keyLength=count(),key=raw.subarray(at,at+keyLength);at+=keyLength;assert.equal(keyLength,33);
    witness.push(Buffer.concat([Buffer.from([2,encoded.length]),encoded,Buffer.from([keyLength]),key]));
  }
  assert.equal(at,raw.length-4);
  const base=Buffer.concat([raw.subarray(0,4),raw.subarray(6,end),raw.subarray(at)]);
  const changed=Buffer.concat([raw.subarray(0,end),...witness,raw.subarray(at)]).toString('hex');
  assert.notEqual(hash(changed),hash(rawHex));
  return {raw:changed,txid:hash(base.toString('hex')),wtxid:hash(changed)};
}

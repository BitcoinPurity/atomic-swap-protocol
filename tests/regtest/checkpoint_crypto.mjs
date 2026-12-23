// Read-only test verifier, independent of Rust. Never imported by trading code.
// Construction and vectors: https://www.ietf.org/archive/id/draft-irtf-cfrg-xchacha-03.txt
import assert from 'node:assert/strict';
import {createDecipheriv} from 'node:crypto';

export function hchacha20(key, nonce) {
 assert.equal(key.length,32);assert.equal(nonce.length,16);
 const initial=Buffer.concat([Buffer.from('expand 32-byte k'),key,nonce]);
 const state=Array.from({length:16},(_,i)=>initial.readUInt32LE(i*4));
 const rotate=(x,n)=>((x<<n)|(x>>>(32-n)))>>>0;
 const round=(a,b,c,d)=>{
  state[a]=(state[a]+state[b])>>>0;state[d]=rotate(state[d]^state[a],16);
  state[c]=(state[c]+state[d])>>>0;state[b]=rotate(state[b]^state[c],12);
  state[a]=(state[a]+state[b])>>>0;state[d]=rotate(state[d]^state[a],8);
  state[c]=(state[c]+state[d])>>>0;state[b]=rotate(state[b]^state[c],7);
 };
 for(let i=0;i<10;i++) {
  round(0,4,8,12);round(1,5,9,13);round(2,6,10,14);round(3,7,11,15);
  round(0,5,10,15);round(1,6,11,12);round(2,7,8,13);round(3,4,9,14);
 }
 const result=Buffer.alloc(32);
 [0,1,2,3,12,13,14,15].forEach((index,i)=>result.writeUInt32LE(state[index],i*4));
 return result;
}

export function decryptXChaCha(key, aad, sealed) {
 assert(sealed.length>=40);
 const subkey=hchacha20(key,sealed.subarray(0,16));
 const nonce=Buffer.concat([Buffer.alloc(4),sealed.subarray(16,24)]);
 const cipher=createDecipheriv('chacha20-poly1305',subkey,nonce,{authTagLength:16});
 cipher.setAAD(aad);cipher.setAuthTag(sealed.subarray(-16));
 return Buffer.concat([cipher.update(sealed.subarray(24,-16)),cipher.final()]);
}

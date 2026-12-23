import assert from 'node:assert/strict';
import canonicalize from 'canonicalize';
import {CipherSuite,HkdfSha256} from '@hpke/core';
import {DhkemX25519HkdfSha256} from '@hpke/dhkem-x25519';
import {Chacha20Poly1305} from '@hpke/chacha20poly1305';
import {createHash} from 'node:crypto';
import {schnorr} from '@noble/curves/secp256k1.js';
export async function independentlyOpen(outer,privateKey){
 const {event_id,signature,...body}=outer,tag=createHash('sha256').update(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`).digest(),id=createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).digest();
 assert.equal(id.toString('hex'),event_id);assert.equal(schnorr.verify(Buffer.from(signature,'hex'),id,Buffer.from(body.author_pubkey,'hex')),true);
 const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()}),p=outer.payload,{payload,...signedHeader}=body,header=signedHeader;
 const {enc,ciphertext,...encryption}=p,info={domain:'Purity/Private/v1',network_context:header.network_context,...encryption},aad={header,encryption,enc};
 const sk=await suite.kem.importKey('raw',Buffer.from(privateKey,'hex'),false),ctx=await suite.createRecipientContext({recipientKey:sk,enc:Buffer.from(enc,'hex'),info:Buffer.from(canonicalize(info))});
 const plain=Buffer.from(await ctx.open(Buffer.from(ciphertext,'base64url'),Buffer.from(canonicalize(aad)))),size=plain.readUInt32BE();assert.ok(size<=16384);assert.equal(plain.length,Math.ceil((size+4)/1024)*1024);assert.ok(plain.subarray(size+4).every(x=>x===0));
 const inner=JSON.parse(plain.subarray(4,size+4));assert.equal(canonicalize(inner),plain.subarray(4,size+4).toString());return inner;
}

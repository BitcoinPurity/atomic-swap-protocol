import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import canonicalize from "canonicalize";
import { schnorr } from "@noble/curves/secp256k1.js";
import { CipherSuite, HkdfSha256 } from "@hpke/core";
import { DhkemX25519HkdfSha256 } from "@hpke/dhkem-x25519";
import { Chacha20Poly1305 } from "@hpke/chacha20poly1305";
import { fetchPage, publish } from "../helpers/nostr.mjs";

if (process.env.PURITY_PUBLIC_REGTEST_FIXTURES !== "1") throw Error("public regtest fixture flag required");
const request = JSON.parse(readFileSync(0, "utf8"));
const url = new URL(request.url);
if (url.protocol !== "ws:" || url.hostname !== "127.0.0.1") throw Error("loopback relay only");
const sha = b => createHash("sha256").update(b).digest();
const tagged = (tag, data) => { const h = sha(Buffer.from(tag)); return sha(Buffer.concat([h,h,data])); };
const jcs = value => Buffer.from(canonicalize(value));
let event = request.outer;
if (!event && request.operation !== "fetch") {
  const inner = request.inner, contact = request.contact;
  const key = [1,2].map(n => { const k = Buffer.alloc(32); k[31]=n; return k; })
    .find(k => Buffer.from(schnorr.getPublicKey(k)).toString("hex") === inner.author_pubkey);
  if (!key || !schnorr.verify(Buffer.from(inner.signature,"hex"), Buffer.from(inner.event_id,"hex"), Buffer.from(inner.author_pubkey,"hex"))) throw Error("public fixture identity required");
  const {payload, event_id, signature, ...header} = inner;
  const H = {...header, protocol:"purity-wire", message_type:"PRIVATE", nonce:randomBytes(32).toString("hex"),extensions:[]};
  const M = {encryption_version:"1",kem_id:"32",kdf_id:"1",aead_id:"3",padding_mode:"bucket-1024",recipient_mailbox:contact.recipient_mailbox,recipient_key_id:contact.recipient_key_id};
  const suite = new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
  const recipientPublicKey = await suite.kem.importKey("raw", Buffer.from(contact.encryption_pubkey,"hex"), true);
  const sender = await suite.createSenderContext({recipientPublicKey,info:jcs({domain:"Purity/Private/v1",network_context:H.network_context,...M})});
  const enc = Buffer.from(sender.enc).toString("hex"), bytes=jcs(inner);
  const plain = Buffer.alloc(Math.ceil((4+bytes.length)/1024)*1024);plain.writeUInt32BE(bytes.length);bytes.copy(plain,4);
  const cipher = Buffer.from(await sender.seal(plain,jcs({header:H,encryption:M,enc})));
  if (request.corrupt) cipher[0] ^= 1;
  const body={...H,payload:{...M,enc,ciphertext:cipher.toString("base64url")}};
  const id=tagged("Purity/purity-wire/1/PRIVATE",jcs(body));
  event={...body,event_id:id.toString("hex"),signature:Buffer.from(schnorr.sign(id,key,randomBytes(32))).toString("hex")};
}
if (request.operation === "fetch") {
  const contact=request.contact;
  const limit=request.limit??64;if(!Number.isInteger(limit)||limit<1||limit>64)throw Error("invalid public fetch limit");
  const page=await fetchPage(request.url,{message_types:["PRIVATE"],mailboxes:[contact.recipient_mailbox]},{after:request.after_cursor??null,limit});
  const messages=[];
  for(const {cursor,event:outer} of page.events) {
    const {payload:p,event_id:outerId,signature:outerSig,...H}=outer;
    if(outerId!==tagged(`Purity/${H.protocol}/${H.protocol_version}/${H.message_type}`,jcs({...H,payload:p})).toString("hex") || !schnorr.verify(Buffer.from(outerSig,"hex"),Buffer.from(outerId,"hex"),Buffer.from(H.author_pubkey,"hex")))throw Error("outer signature rejected");
    if ((request.exclude_event_ids ?? []).includes(outerId)) continue;
    if(p.recipient_mailbox!==contact.recipient_mailbox || p.recipient_key_id!==contact.recipient_key_id || p.padding_mode!=="bucket-1024")throw Error("recipient rejected");
    const scalar=[1,2,3].find(n=>{const k=Buffer.alloc(32);k[31]=n;return Buffer.from(schnorr.getPublicKey(k)).toString("hex")===contact.owner_pubkey;});
    if(!scalar)throw Error("public fixture recipient required");
    const secret=Buffer.alloc(32);secret[31]=20+scalar;
    const suite=new CipherSuite({kem:new DhkemX25519HkdfSha256(),kdf:new HkdfSha256(),aead:new Chacha20Poly1305()});
    const key=await suite.kem.importKey("raw",secret,false);
    const {enc,ciphertext,...M}=p;
    const ctx=await suite.createRecipientContext({recipientKey:key,enc:Buffer.from(enc,"hex"),info:jcs({domain:"Purity/Private/v1",network_context:H.network_context,...M})});
    const plain=Buffer.from(await ctx.open(Buffer.from(ciphertext,"base64url"),jcs({header:H,encryption:M,enc})));
    const n=plain.readUInt32BE();if(n>16384 || n+4>plain.length || plain.length%1024 || !plain.subarray(4+n).every(x=>x===0))throw Error("padding rejected");
    const inner=JSON.parse(plain.subarray(4,4+n));const {event_id,signature,...body}=inner;
    if(!jcs(inner).equals(plain.subarray(4,4+n)) || event_id!==tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,jcs(body)).toString("hex") || !schnorr.verify(Buffer.from(signature,"hex"),Buffer.from(event_id,"hex"),Buffer.from(body.author_pubkey,"hex")))throw Error("inner signature rejected");
    for(const field of ["author_pubkey","network_context","created_at","expires_at"])if(inner[field]!==outer[field])throw Error("inner binding rejected");
    messages.push({outer,inner,...(request.include_cursors?{cursor}:{})});
  }
  process.stdout.write(JSON.stringify({messages,...(request.include_cursors?{boundary_cursor:page.boundary,cursor_reset:page.reset,after_cursor:request.after_cursor??null}:{})})+"\n");
} else {
  if (!await publish(request.url, event)) throw Error("publication rejected");
  process.stdout.write(JSON.stringify({event,accepted:true})+"\n");
}

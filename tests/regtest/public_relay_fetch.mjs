import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
import {fetchPage} from '../helpers/nostr.mjs';

if(process.env.PURITY_PUBLIC_REGTEST_FIXTURES!=='1')throw Error('public fixture opt-in required');
const request=JSON.parse(readFileSync(0,'utf8')),url=new URL(request.url);
if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||url.pathname!=='/ws'
  ||!url.port||url.username||url.password||url.search||url.hash)throw Error('loopback fixture only');
const page=await fetchPage(request.url,{message_types:['TRADE_RECEIPT']},{limit:64});
const events=page.events.map(({event:e})=>{
  const {event_id,signature,...body}=e;
  assert.equal(body.protocol,'purity-order');assert.equal(body.message_type,'TRADE_RECEIPT');
  const sha=b=>createHash('sha256').update(b).digest();
  const tag=sha(Buffer.from('Purity/purity-order/1/TRADE_RECEIPT'));
  const id=sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))]));
  assert.equal(id.toString('hex'),event_id);
  assert(schnorr.verify(Buffer.from(signature,'hex'),id,Buffer.from(body.author_pubkey,'hex')));
  return e;
});
assert.equal(new Set(events.map(e=>e.event_id)).size,events.length);
console.log(JSON.stringify({events}));

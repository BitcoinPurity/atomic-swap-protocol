import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
const report=JSON.parse(readFileSync(process.argv[2],'utf8')),life=report.browser_evidence.results.receipt_lifecycle;
assert.equal(life.format,'purity-browser-core-receipt-lifecycle-v1');assert.deepEqual(Object.keys(life.actors).sort(),['Initiator','Participant']);
const tagged=(domain,v)=>{const t=createHash('sha256').update(domain).digest();return createHash('sha256').update(t).update(t).update(canonicalize(v)).digest();};
const expected=report.browser_evidence.results.inventory_result.current_receipt_proof.proof;
const events={};
for(const a of Object.values(life.actors)){
 for(const [name,protocol,type] of [['private_event','purity-swap','RECEIPT_PROPOSE'],['public_event','purity-order','TRADE_RECEIPT']]){
  const {event_id,signature,...body}=a[name],id=tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body);
  assert.equal(event_id,id.toString('hex'));assert.equal(schnorr.verify(Buffer.from(signature,'hex'),id,Buffer.from(body.author_pubkey,'hex')),true);
  assert.equal(body.author_pubkey,a.actor_pubkey);assert.equal(body.protocol,protocol);assert.equal(body.protocol_version,'1');assert.equal(body.message_type,type);assert.equal(body.network_context,expected.network_context);
  assert.equal(body.payload.receipt_id,tagged('Purity/Receipt/v1',body.payload.receipt_body).toString('hex'));assert.deepEqual(body.payload.receipt_body,expected.receipt_body);
  const at=BigInt(a.pair.checked_at_utc);assert(BigInt(body.created_at)<=at&&at<BigInt(body.expires_at));
 }
 assert.deepEqual(a.pair.receipt_body,expected.receipt_body);assert.equal(a.pair.receipt_id,expected.receipt_id);events[a.actor_pubkey]=a.public_event.event_id;
}
for(const a of Object.values(life.actors)){assert.equal(a.pair.maker_event_id,events[expected.receipt_body.maker_pubkey]);assert.equal(a.pair.taker_event_id,events[expected.receipt_body.taker_pubkey]);assert.notEqual(a.public_event.event_id,a.peer_public_event_id);assert(Object.values(a.flags).every(v=>v===false));}
console.log('independent actual receipt lifecycle JCS/tagged hashes/BIP340 and Core-derived body verified');

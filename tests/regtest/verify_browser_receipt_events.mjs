import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {schnorr} from '@noble/curves/secp256k1.js';
const report=JSON.parse(readFileSync(process.argv[2],'utf8')),probe=report.browser_evidence.results.inventory_result.current_receipt_proof;
assert(probe,'actual Native receipt probe required');
const tagged=(domain,v)=>{const t=createHash('sha256').update(domain).digest();return createHash('sha256').update(t).update(t).update(canonicalize(v)).digest();};
assert.equal(probe.proof.receipt_id,tagged('Purity/Receipt/v1',probe.proof.receipt_body).toString('hex'));
assert.equal(probe.proof.network_context,tagged('Purity/NetworkContext/v1',probe.proof.receipt_body.context).toString('hex'));
const now=BigInt(probe.pair.checked_at_utc);
for(const [i,key] of ['maker','taker'].entries()){
 const {event_id,signature,...body}=probe.signed_events[i],id=tagged(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`,body);
 assert.equal(event_id,id.toString('hex'));assert.equal(schnorr.verify(Buffer.from(signature,'hex'),id,Buffer.from(body.author_pubkey,'hex')),true);
 assert.equal(body.author_pubkey,probe.proof.receipt_body[key+'_pubkey']);assert.equal(event_id,probe.pair[key+'_event_id']);assert.equal(body.protocol,'purity-order');assert.equal(body.protocol_version,'1');assert.equal(body.message_type,'TRADE_RECEIPT');assert.deepEqual(body.payload,{receipt_id:probe.proof.receipt_id,receipt_body:probe.proof.receipt_body});assert(BigInt(body.created_at)<=now&&now<BigInt(body.expires_at));
}
assert.notEqual(probe.signed_events[0].event_id,probe.signed_events[1].event_id);
console.log('independent JCS/tagged hashes/BIP340 pair verified; no publication authority');

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {verifyReport} from './verify_multi_taker.mjs';
import {headers} from './verify_ancestor_inputs.mjs';

// Historical private fixture verification; no signing, networking or fresh tip claim.
const report=JSON.parse(readFileSync(process.argv[2],'utf8'));
const output=JSON.parse(readFileSync(process.argv[3],'utf8'));
const chains=verifyReport(report);
assert.equal(output.scope,'historical-regtest-receipt-proof-v1');
assert.equal(output.signing_or_publication,false);
assert.equal(output.receipts.length,report.trades.length);
const paths=Object.fromEntries(Object.entries(report.chains).map(([name,chain])=>[name,headers(chain)]));
const hash=bytes=>createHash('sha256').update(bytes).digest();
const tag=hash(Buffer.from('Purity/Receipt/v1'));
let rejected=0;
for(const [i,trade] of report.trades.entries()) {
 const terms=trade.accept.payload.settlement;
 const legs={};
 for(const leg of ['first','second']) {
  const record=trade[leg],chain=report.chains[record.chain];
  const height=paths[record.chain].indexOf(record.redeem.blockhash);
  assert(height>=0);
  const times=chain.headers.slice(Math.max(0,height-10),height+1)
   .map(raw=>Buffer.from(raw,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
  legs[leg]={funding_txid:record.funding.txid,funding_vout:'0',redeem_txid:record.redeem.txid,
   block_hash:record.redeem.blockhash,block_height:String(height),block_mtp:String(times[Math.floor(times.length/2)])};
 }
 const base=terms.first.chain_profile===terms.context.base_chain_profile?'first':'second';
 const body={receipt_version:'1',trade_id:terms.trade_id,order_id:report.order.event_id,
  agreement_id:trade.accept.payload.agreement_id,maker_pubkey:report.order.author_pubkey,taker_pubkey:trade.take.author_pubkey,
  context:terms.context,base_amount:terms[base].amount,quote_amount:terms[base==='first'?'second':'first'].amount,
  price:report.order.payload.price,...legs,settled_time_mtp:String(Math.max(Number(legs.first.block_mtp),Number(legs.second.block_mtp)))};
 const expected={receipt_id:hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))])).toString('hex'),receipt_body:body};
 assert.deepEqual(output.receipts[i],expected);
 for(const change of [
  b=>{b.first.funding_txid='00'.repeat(32);}, b=>{b.second.redeem_txid='00'.repeat(32);},
  b=>{b.first.block_hash='00'.repeat(32);}, b=>{b.second.block_mtp=String(Number(b.second.block_mtp)+1);},
  b=>{b.base_amount=String(BigInt(b.base_amount)+1n);}, b=>{b.taker_pubkey=report.order.author_pubkey;},
 ]) {
  const changed=structuredClone(body);change(changed);
  // Even a correctly rehashed forged body must differ from chain-derived evidence.
  const forged={receipt_id:hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(changed))])).toString('hex'),receipt_body:changed};
  assert.throws(()=>assert.deepEqual(forged,expected));rejected++;
 }
}
process.stdout.write(JSON.stringify({scope:'historical-regtest-receipt-proof-v1',...chains,
 receipt_bodies:output.receipts.length,receipt_mutations_rejected:rejected,signing_or_publication:false}));

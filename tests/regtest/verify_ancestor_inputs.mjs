import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {parse,verifySignatures} from './verify_emergency_funding_cancel.mjs';
import {htlcScript} from './verify_funding_preparation.mjs';
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const id=b=>Buffer.from(double(b)).reverse().toString('hex');
const digest=(tag,value)=>{const h=sha(Buffer.from(tag));return sha(Buffer.concat([h,h,Buffer.from(canonicalize(value))])).toString('hex');};
function merkle(nodes) {
 assert(nodes.length>0);
 while(nodes.length>1){if(nodes.length%2)nodes.push(nodes.at(-1));const next=[];for(let i=0;i<nodes.length;i+=2)next.push(double(Buffer.concat([nodes[i],nodes[i+1]])));nodes=next;}
 return nodes[0];
}
export function block(raw,expectedHash) {
 assert.match(raw,/^(?:[a-f0-9]{2})+$/);const bytes=Buffer.from(raw,'hex');let offset=0;
 const read=n=>{assert(Number.isSafeInteger(n)&&n>=0&&offset+n<=bytes.length);const out=bytes.subarray(offset,offset+n);offset+=n;return out;};
 const count=()=>{const n=read(1)[0];if(n<253)return n;if(n===253){const v=read(2).readUInt16LE();assert(v>=253);return v;}assert.equal(n,254);const v=read(4).readUInt32LE();assert(v>=65536&&v<=1000000);return v;};
 const header=read(80);assert.equal(id(header),expectedHash);const size=count();assert(size>0&&size<=32);const txs=[];
 for(let t=0;t<size;t++) {
  const start=offset,version=read(4);let witness=false;
  if(bytes[offset]===0){read(1);assert.equal(read(1)[0],1);witness=true;}
  const baseStart=offset,n=count();assert(n>0&&n<=16);const inputs=[];
  for(let i=0;i<n;i++){const outpoint=read(36),script=read(count()),sequence=read(4);inputs.push({outpoint,script,sequence,witness:[]});}
  const outputs=[];const m=count();assert(m>0&&m<=32);
  for(let i=0;i<m;i++)outputs.push({value:read(8),script:read(count())});
  const baseEnd=offset;
  if(witness)for(const input of inputs){const k=count();assert(k<=16);for(let j=0;j<k;j++)input.witness.push(read(count()));}
  const lock=read(4),base=Buffer.concat([version,bytes.subarray(baseStart,baseEnd),lock]),raw=bytes.subarray(start,offset);
  txs.push({txid:id(base),base,raw,inputs,outputs,wtxid:double(raw)});
 }
 assert.equal(offset,bytes.length);assert.deepEqual(merkle(txs.map(t=>double(t.base))),header.subarray(36,68));
 const coinbase=txs[0];assert.equal(coinbase.inputs.length,1);assert.equal(coinbase.inputs[0].outpoint.toString('hex'),'00'.repeat(32)+'ffffffff');
 const commitments=coinbase.outputs.filter(o=>o.script.length>=38&&o.script.subarray(0,6).toString('hex')==='6a24aa21a9ed');
 if(txs.some(t=>t.inputs.some(i=>i.witness.length))) {
  assert(commitments.length>0);assert.equal(coinbase.inputs[0].witness.length,1);assert.equal(coinbase.inputs[0].witness[0].length,32);
  const root=merkle([Buffer.alloc(32),...txs.slice(1).map(t=>t.wtxid)]);
  assert.deepEqual(double(Buffer.concat([root,coinbase.inputs[0].witness[0]])),commitments.at(-1).script.subarray(6,38));
 }
 return txs;
}
export function headers(evidence) {
 const {headers,tip}=evidence;assert.equal(headers.length,tip.blocks+1);assert.equal(tip.chain,'regtest');assert(headers.length>=102&&headers.length<1000);
 const hashes=[],times=[];let work=0n;
 for(const [height,raw] of headers.entries()) {
  assert.match(raw,/^[a-f0-9]{160}$/);const h=Buffer.from(raw,'hex');const hash=id(h);
  assert.equal(h.readUInt32LE(72),0x207fffff);const target=0x7fffffn<<232n;
  assert(BigInt('0x'+hash)<=target);work+=(1n<<256n)/(target+1n);
  if(height){assert.equal(Buffer.from(h.subarray(4,36)).reverse().toString('hex'),hashes.at(-1));const prior=times.slice(-11).sort((a,b)=>a-b);assert(h.readUInt32LE(68)>prior[Math.floor(prior.length/2)]);}
  hashes.push(hash);times.push(h.readUInt32LE(68));
 }
 assert.equal(hashes.at(-1),tip.bestblockhash);assert.equal(work,BigInt('0x'+tip.chainwork));
 const median=times.slice(-11).sort((a,b)=>a-b);assert.equal(median[Math.floor(median.length/2)],tip.mediantime);
 return hashes;
}
export function verifyAncestorPreparation(prepared,term,secretHash,context) {
 const {locators,staged,ancestry}=prepared,frozen=staged.frozen_funding;
 assert.equal(locators.length,2);assert.equal(ancestry.inputs.length,2);
 const intended=headers(ancestry.intended),opposite=headers(ancestry.opposite),tx=parse(frozen.raw_hex,2);
 const chain=term.chain_profile===context.base_chain_profile?'purity':'bitcoin';
 for(const [name,path,expected] of [[chain,intended,term.chain_profile],[chain==='purity'?'bitcoin':'purity',opposite,chain==='purity'?context.quote_chain_profile:context.base_chain_profile]]) {
  const profile={profile_version:'1',chain:name,network:'regtest',runtime_enabled:true,
   identity:{genesis_hash:path[0],anchor_height:'101',anchor_hash:path[101]},decimals:'8',max_money:'2100000000000000',
   capabilities:['bip113','bip34','cltv','p2wpkh','p2wsh','sha256']};
  assert.equal(digest('Purity/ChainProfile/v1',profile),expected);
 }
 assert.equal(new Set(tx.inputs.map(i=>i.pubkey.toString('hex'))).size,2);
 assert.equal(tx.outputs[0].value.readBigUInt64LE(),BigInt(term.amount));
 assert.equal(tx.outputs[0].script.toString('hex'),`0020${sha(htlcScript(term,secretHash)).toString('hex')}`);
 assert(tx.outputs[1].value.readBigUInt64LE()>=BigInt(term.cpfp_reserve)+546n);
 const persisted=staged.funding_input_locators;
 assert.equal(persisted.version,'1');assert.equal(persisted.funding_txid,frozen.txid);assert.equal(persisted.intended_profile,term.chain_profile);
 assert.equal(persisted.opposite_profile,chain==='purity'?context.quote_chain_profile:context.base_chain_profile);
 assert.deepEqual(persisted.inputs,locators.map(l=>({...l,root_height:String(l.root_height),root_vout:String(l.root_vout),steps:l.steps.map(s=>({...s,height:String(s.height),next_output_vout:String(s.next_output_vout)}))})));
 for(const [i,locator] of locators.entries()) {
  const evidence=ancestry.inputs[i];assert.equal(evidence.public_key,tx.inputs[i].pubkey.toString('hex'));
  assert.equal(locator.root_vout,0);assert.equal(locator.root_height,i+1);
  assert(ancestry.intended.tip.blocks-locator.root_height+1>=100&&ancestry.opposite.tip.blocks-locator.root_height+1>=100);
  assert.equal(locator.intended_root_block,intended[locator.root_height]);assert.equal(locator.opposite_root_block,opposite[locator.root_height]);
  const root=block(evidence.root_block,locator.intended_root_block)[0],other=block(evidence.opposite_root_block,locator.opposite_root_block)[0];
  assert.equal(root.inputs[0].script[0],0x50+locator.root_height);assert.equal(other.inputs[0].script[0],0x50+locator.root_height);
  assert.equal(root.txid,locator.root_txid);assert.notEqual(root.txid,other.txid);
  assert.equal(locator.steps.length,2);assert.equal(evidence.ancestor_blocks.length,2);
  let previous=root,output=locator.root_vout,height=locator.root_height;
  for(const [j,step] of locator.steps.entries()) {
   assert(step.height>height&&step.height<=ancestry.intended.tip.blocks);assert.equal(step.block_hash,intended[step.height]);
   const transaction=block(evidence.ancestor_blocks[j],step.block_hash).find(t=>t.txid===step.txid);assert(transaction);
   const signed=parse(transaction.raw.toString('hex'),1);assert.equal(signed.inputs.length,1);
   const prevout=previous.outputs[output];assert(prevout);
   assert.equal(verifySignatures(signed,[{txid:previous.txid,vout:String(output),amount_sat:prevout.value.readBigUInt64LE().toString(),script_pubkey:prevout.script.toString('hex')}],'ancestor'),2000n);
   previous=transaction;output=step.next_output_vout;height=step.height;
  }
  assert.equal(locator.outpoint,`${previous.txid}:${output}`);assert.notEqual(previous.txid,root.txid);
  const terminal=previous.outputs[output];assert(terminal);
  assert.deepEqual(frozen.prevouts[i],{txid:previous.txid,vout:String(output),amount_sat:terminal.value.readBigUInt64LE().toString(),script_pubkey:terminal.script.toString('hex')});
 }
 assert.equal(tx.outputs[1].script.toString('hex'),frozen.prevouts[0].script_pubkey);
 const fee=verifySignatures(tx,frozen.prevouts,'ancestor funding');assert(fee>0n&&fee<=700n);
 return {ancestor_signatures:4,funding_signatures:2};
}

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {htlcScript} from './verify_funding_preparation.mjs';

const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const hash160=b=>createHash('ripemd160').update(sha(b)).digest();
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(n);return b;};
const field=b=>{assert(b.length<253);return Buffer.concat([Buffer.from([b.length]),b]);};

export function buildAdversarialRedeem({terms,txid,vout,variant,extra}) {
 assert(['sequence','outputs','input_index','single','none','anyonecanpay','large'].includes(variant));
 assert.match(txid,/^[0-9a-f]{64}$/);assert(Number.isInteger(vout)&&vout>=0&&vout<=0xffffffff);
 const term=terms.second,amount=BigInt(term.amount),fee=variant==='large'?35000n:500n;
 assert(amount>fee+2000n);assert.equal(sha(Buffer.alloc(32,7)).toString('hex'),terms.secret_hash);
 const script=htlcScript(term,terms.secret_hash),version=u32(2),lock=u32(0);
 const own={outpoint:Buffer.concat([Buffer.from(txid,'hex').reverse(),u32(vout)]),sequence:u32(variant==='sequence'?0xfffffffc:0xfffffffd)};
 const inputs=[own],outputs=[Buffer.concat([u64(amount-fee),field(Buffer.from(term.payout_script,'hex'))])];
 let index=0,type=variant==='single'?3:variant==='none'?2:variant==='anyonecanpay'?0x81:1;
 if(variant==='outputs'){
  outputs[0]=Buffer.concat([u64(amount-fee-1000n),field(Buffer.from(term.payout_script,'hex'))]);
  outputs.push(Buffer.concat([u64(1000n),field(Buffer.from(term.payout_script,'hex'))]));
 }
 if(variant==='large'){
  const payout=field(Buffer.from(term.payout_script,'hex'));
  assert(amount>fee+1000n*546n);
  outputs[0]=Buffer.concat([u64(amount-fee-999n*546n),payout]);
  const output=Buffer.concat([u64(546n),payout]);
  for(let index=1;index<1000;index++)outputs.push(output);
 }
 if(variant==='input_index'){
  assert.match(extra.txid,/^[0-9a-f]{64}$/);assert(Number.isInteger(extra.vout)&&extra.vout>=0);assert(BigInt(extra.amount_sat)>0n);
  inputs.unshift({outpoint:Buffer.concat([Buffer.from(extra.txid,'hex').reverse(),u32(extra.vout)]),sequence:u32(0xfffffffd)});
  outputs.push(Buffer.concat([u64(BigInt(extra.amount_sat)),field(Buffer.from(extra.script_pubkey,'hex'))]));index=1;
 }
 const zero=Buffer.alloc(32),all=(type&31)===1,any=(type&0x80)!==0;
 const outpoints=double(Buffer.concat(inputs.map(i=>i.outpoint)));
 const sequences=double(Buffer.concat(inputs.map(i=>i.sequence)));
 const outputHash=double(Buffer.concat(outputs));
 const digest=double(Buffer.concat([version,any?zero:outpoints,
  any||!all?zero:sequences,own.outpoint,field(script),u64(amount),own.sequence,
  all?outputHash:(type&31)===3?double(outputs[index]):zero,lock,u32(type)]));
 let key;
 for(let n=1;n<=40;n++){const k=Buffer.alloc(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===term.redeem_pubkey){key=k;break;}}
 assert(key,'public fixture key');
 const der=Buffer.from(secp256k1.sign(digest,key,{prehash:false,lowS:true,format:'der'}));
 assert(secp256k1.verify(der,digest,Buffer.from(term.redeem_pubkey,'hex'),{prehash:false,lowS:true,format:'der'}));
 const encodedInputs=Buffer.concat(inputs.map(i=>Buffer.concat([i.outpoint,Buffer.from([0]),i.sequence])));
 const outputCount=outputs.length<253?Buffer.from([outputs.length]):Buffer.from([253,outputs.length&255,outputs.length>>8]);
 const encodedOutputs=Buffer.concat(outputs),base=Buffer.concat([version,Buffer.from([inputs.length]),encodedInputs,outputCount,encodedOutputs,lock]);
 let extraWitness;
 if(index===1){
  const scriptPubKey=Buffer.from(extra.script_pubkey,'hex');
  assert.equal(scriptPubKey.length,22);assert.equal(scriptPubKey.subarray(0,2).toString('hex'),'0014');
  let owner;
  for (const scalar of [10,20]) {
   const secret=Buffer.alloc(32);secret[31]=scalar;
   const publicKey=Buffer.from(secp256k1.getPublicKey(secret,true));
   if(hash160(publicKey).equals(scriptPubKey.subarray(2))){owner={secret,publicKey};break;}
  }
  assert(owner,'public fixture change key');
  const scriptCode=Buffer.concat([Buffer.from('76a914','hex'),scriptPubKey.subarray(2),Buffer.from('88ac','hex')]);
  const digest=double(Buffer.concat([version,outpoints,sequences,inputs[0].outpoint,field(scriptCode),
   u64(BigInt(extra.amount_sat)),inputs[0].sequence,outputHash,lock,u32(1)]));
  const der=Buffer.from(secp256k1.sign(digest,owner.secret,{prehash:false,lowS:true,format:'der'}));
  assert(secp256k1.verify(der,digest,owner.publicKey,{prehash:false,lowS:true,format:'der'}));
  extraWitness=Buffer.concat([Buffer.from([2]),field(Buffer.concat([der,Buffer.from([1])])),field(owner.publicKey)]);
 }
 const encode=preimage=>{
  const witness=Buffer.concat([Buffer.from([4]),field(Buffer.concat([der,Buffer.from([type])])),field(preimage),field(Buffer.from([1])),field(script)]);
  const witnesses=extraWitness?[extraWitness,witness]:[witness];
  return Buffer.concat([version,Buffer.from([0,1,inputs.length]),encodedInputs,outputCount,encodedOutputs,...witnesses,lock]).toString('hex');
 };
 return {raw_hex:encode(Buffer.alloc(32,7)),wrong_preimage_raw:encode(Buffer.alloc(32,8)),
  txid:Buffer.from(double(base)).reverse().toString('hex'),htlc_input_index:index,sighash_type:type,
  outputs:outputs.map(output=>[output.subarray(9).toString('hex'),Number(output.readBigUInt64LE())])};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 assert.equal(process.argv[2],'--public-regtest-fixtures');process.stdout.write(JSON.stringify(buildAdversarialRedeem(JSON.parse(readFileSync(0)))));
}

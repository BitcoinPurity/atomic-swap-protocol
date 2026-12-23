import {createHash} from 'node:crypto';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {hash} from './browser-chain.mjs';
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b)),u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(Number(n));return b;},u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;},compact=n=>n<253?Buffer.from([n]):Buffer.from([253,n&255,n>>>8]),variable=b=>Buffer.concat([compact(b.length),b]);
const scalar=n=>{const b=Buffer.alloc(32);b[31]=n;return b;};
export function htlcObservedSpend(wasm,f,leg,branch,{sequence=0xfffffffd,destination,signatureCorrupt=false,secret=Buffer.alloc(32,7),fee_sat='1000',output_count=1,additional_output_amount='546'}={}){
  const terms=f.context.accept.payload.settlement,l=terms[leg],fund=f.candidates[leg].final,agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.context.now_utc));
  const script=Buffer.from(agreement[leg].witness_script,'hex'),outpoint=Buffer.concat([Buffer.from(fund.txid,'hex').reverse(),u32(0)]),seq=u32(sequence),lock=u32(branch==='refund'?l.refund_locktime:0),outputScript=variable(Buffer.from(destination??l[branch==='refund'?'refund_script':'payout_script'],'hex')),output=Buffer.concat([u64(BigInt(l.amount)-BigInt(fee_sat)-BigInt(output_count-1)*BigInt(additional_output_amount)),outputScript,...Array.from({length:output_count-1},()=>Buffer.concat([u64(additional_output_amount),outputScript]))]);
  const unsigned=Buffer.concat([u32(2),Buffer.from([1]),outpoint,Buffer.from([0]),seq,compact(output_count),output,lock]);
  const digest=double(Buffer.concat([u32(2),double(outpoint),double(seq),outpoint,variable(script),u64(l.amount),seq,double(output),lock,u32(1)]));
  const key=Array.from({length:40},(_,i)=>i+1).find(n=>Buffer.from(secp256k1.getPublicKey(scalar(n),true)).toString('hex')===l[branch+'_pubkey']);if(!key)throw Error('unknown public fixture spend key');
  const signature=Buffer.concat([Buffer.from(secp256k1.sign(digest,scalar(key),{prehash:false,format:'der'})),Buffer.from([1])]);if(signatureCorrupt)signature[10]^=1;
  const witness=branch==='refund'?[signature,Buffer.alloc(0),script]:[signature,secret,Buffer.from([1]),script];
  return {raw:Buffer.concat([u32(2),Buffer.from([0,1]),unsigned.subarray(4,-4),Buffer.from([witness.length]),...witness.map(variable),lock]).toString('hex'),txid:hash(unsigned.toString('hex'))};
}

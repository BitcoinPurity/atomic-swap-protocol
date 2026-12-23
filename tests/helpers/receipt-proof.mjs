import {recoveryDigest} from './browser-recovery-approval.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
export function expectedReceiptBody(e,s){
 const context=e.f.context,terms=context.accept.payload.settlement;
 const leg=name=>{const v=s.assessment[name],height=Number(v.spend.height),times=e.f.legs[name].headers.slice(Math.max(0,height-10),height+1).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b);return {funding_txid:v.outpoint_txid,funding_vout:v.outpoint_vout,redeem_txid:v.spend.txid,block_hash:v.spend.block_hash,block_height:v.spend.height,block_mtp:String(times[Math.floor(times.length/2)])};};
 const first=leg('first'),second=leg('second'),base=terms.first.chain_profile===terms.context.base_chain_profile;
 return {receipt_version:'1',trade_id:terms.trade_id,order_id:terms.order_id,agreement_id:context.accept.payload.agreement_id,maker_pubkey:terms.maker_pubkey,taker_pubkey:terms.taker_pubkey,context:terms.context,base_amount:base?terms.first.amount:terms.second.amount,quote_amount:base?terms.second.amount:terms.first.amount,price:context.order.payload.price,first,second,settled_time_mtp:String(BigInt(first.block_mtp)>BigInt(second.block_mtp)?BigInt(first.block_mtp):BigInt(second.block_mtp))};
}
export function receiptEvent(e,body,key=1,expires=String(BigInt(e.f.now)+300n)){
 return signRiskEvent(e.f.context[key===1?'order':'take'],v=>{v.message_type='TRADE_RECEIPT';v.protocol='purity-order';v.created_at=e.f.now;v.expires_at=expires;v.nonce=key.toString(16).padStart(64,'0');v.payload={receipt_id:recoveryDigest('Purity/Receipt/v1',body),receipt_body:body};},key);
}

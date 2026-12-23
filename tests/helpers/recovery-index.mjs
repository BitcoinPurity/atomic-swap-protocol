import {hash,profileId} from './browser-chain.mjs';

export function recoveryIndexFixture(wasm,e){
 const pools={first:[],second:[]};
 const chainQuery=(q,leg)=>recoveryIndex(wasm,e.f.legs[leg],e.f.now,pools[leg],q);
 const changePool=(leg='first')=>{
  const {order,take,accept,asset_limits,now_utc}=e.f.context;
  const agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(order),JSON.stringify(take),JSON.stringify(accept),JSON.stringify(asset_limits),now_utc));
  const script=agreement[leg].script_pubkey;
  const tx_hex='0200000001'+'22'.repeat(32)+'0000000000fdffffff01e80300000000000022'+script+'00000000';
  const txid=hash(tx_hex);
  pools[leg].push({txid,wtxid:txid,tx_hex});
 };
 e.onQuery(chainQuery);
 return {pools,chainQuery,changePool};
}

export function recoveryIndex(wasm,branch,now,pending,q){
 const height=branch.headers.length-1,tipHash=hash(branch.headers.at(-1));
 const envelope=result=>({version:'experimental-1',network:'regtest',profile:profileId(branch.profile),result});
 if(q.op==='tip')return envelope({chain:'regtest',source:'electrum',blocks:height,bestblockhash:tipHash});
 if(!['electrum_positions','electrum_fee','electrum_coinbase','electrum_script_history','electrum_script_mempool','electrum_outpoint','electrum_script_transaction','electrum_transaction'].includes(q.op))return;
 if(q.expected_tip_hash!==tipHash)throw Error('recovery index tip changed');
 const time=at=>Buffer.from(branch.headers[at],'hex').readUInt32LE(68);
 const mtp=at=>{
  const from=Math.max(0,at-10),times=Array.from({length:at-from+1},(_,i)=>time(from+i)).sort((a,b)=>a-b);
  return String(times[Math.floor(times.length/2)]);
 };
 const tip={hash:tipHash,height:String(height),mtp:mtp(height),block_time:String(time(height)),
  chainwork:((BigInt(height)+1n)*2n).toString(16).padStart(64,'0'),observed_at_utc:now};
 if(q.op==='electrum_positions')return envelope({tip,tip_hash:tipHash,tip_height:tip.height,
  positions:q.heights.map(at=>({height:at,block_hash:hash(branch.headers[Number(at)])}))});
 if(q.op==='electrum_fee')return envelope({format:'regtest-electrum-fee-v1',tip,requested_blocks:q.blocks,estimate:null});
 const rowAt=(tx_hex,at)=>{
  const wtxid=hash(tx_hex),txid=branch.txids?.[tx_hex]??wtxid;
  return {txid,wtxid,tx_hex,location:{status:'confirmed',block_hash:hash(branch.headers[at]),height:String(at),confirmations:String(height-at+1)}};
 };
 if(q.op==='electrum_coinbase'){
  const at=Number(q.height);
  return envelope({format:'regtest-electrum-coinbase-v1',tip,transaction:rowAt(branch.transactions[at-1][0],at)});
 }
 const confirmed=branch.transactions.slice(0,height).flatMap((transactions,offset)=>transactions.slice(1).map(raw=>rowAt(raw,offset+1)));
 if(q.op==='electrum_transaction'){
  const transaction=confirmed.find(row=>row.txid===q.txid&&row.location.height===q.height)??null;
  return envelope({format:'regtest-electrum-transaction-v1',tip,transaction});
 }
 const rows=[...confirmed,...pending.map(({txid,wtxid,tx_hex})=>({txid,wtxid,tx_hex,location:{status:'mempool'}}))];
 const decoded=new Map(rows.map(row=>[row,JSON.parse(wasm.decode_electrum_mempool_transaction(row.tx_hex,row.txid,row.wtxid))]));
 const outputs=new Set(rows.flatMap(row=>decoded.get(row).outputs.filter(output=>output.script_pubkey===q.script_pubkey)
  .map(output=>row.txid+':'+output.vout)));
 const related=rows.filter(row=>decoded.get(row).outputs.some(output=>output.script_pubkey===q.script_pubkey)||
  decoded.get(row).inputs.some(input=>outputs.has(input.txid+':'+input.vout)));
 const base={tip,script_pubkey:q.script_pubkey};
 if(q.op==='electrum_script_transaction')return envelope({...base,format:'regtest-electrum-script-transaction-v1',
  txid:q.txid,transaction:related.find(row=>row.txid===q.txid)??null});
 if(q.op==='electrum_script_mempool')return envelope({...base,format:'regtest-electrum-script-mempool-v1',
  transactions:related.filter(row=>row.location.status==='mempool')});
 if(q.op==='electrum_script_history')return envelope({...base,format:'regtest-electrum-script-history-v1',from_height:q.from_height,
  next_height:String(height+1),transactions:related.filter(row=>row.location.status==='confirmed'&&Number(row.location.height)>=Number(q.from_height))
   .map(({txid,tx_hex,location})=>({txid,tx_hex,height:location.height,block_hash:location.block_hash}))});
 let funding=outputs.has(q.txid+':'+q.vout)?rows.find(row=>row.txid===q.txid):null;
 if(!funding&&q.op==='electrum_outpoint'){
  const offset=branch.transactions.slice(0,height).findIndex(([raw])=>raw&&(branch.txids?.[raw]??hash(raw))===q.txid);
  if(offset>=0){
   const coinbase=rowAt(branch.transactions[offset][0],offset+1);
   const output=JSON.parse(wasm.inspect_electrum_coinbase(coinbase.tx_hex,String(offset+1),q.vout));
   if(output.script_pubkey===q.script_pubkey)funding=coinbase;
  }
 }
 const spender=funding?rows.find(row=>decoded.get(row).inputs.some(input=>input.txid===q.txid&&input.vout===q.vout))??null:null;
 const spendHeight=spender?.location.status==='confirmed'?Number(spender.location.height):null;
 return envelope({...base,format:'regtest-electrum-outpoint-v1',txid:q.txid,vout:q.vout,funding,spender,
  available:funding!==null&&spender===null,spend_parent_mtp:spendHeight===null?null:mtp(spendHeight-1),
  spend_block_mtp:spendHeight===null?null:mtp(spendHeight)});
}

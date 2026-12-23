import {createHash} from 'node:crypto';
import {electrumEvidence,hash,profileId} from './browser-chain.mjs';
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;},u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
function merkle(leaves){let level=leaves;while(level.length>1){if(level.length%2)level=[...level,level.at(-1)];level=Array.from({length:level.length/2},(_,i)=>double(Buffer.concat([level[2*i],level[2*i+1]])));}return level[0];}
export function mineFundingObservation(f,leg,{funding=true,spend=false,wrongWitness=false,timestamp,coinbasePadding=0}={}){
  const b=f.legs[leg],candidate=f.candidates[leg],height=b.tipHeight+1,raw=Buffer.from(candidate.final.signed_tx_hex,'hex');
  if(wrongWitness)raw[raw.length-5]^=1;
  const spent=typeof spend==='object'?Buffer.from(spend.raw,'hex'):Buffer.concat([u32(2),Buffer.from([1]),Buffer.from(candidate.final.txid,'hex').reverse(),u32(0),Buffer.from([0]),u32(0xfffffffd),Buffer.from([1]),u64(100),Buffer.from([1,0x51]),u32(0)]);
  const txs=[...(funding?[raw]:[]),...(spend?[spent]:[])];
  const commitment=double(Buffer.concat([merkle([Buffer.alloc(32),...txs.map(double)]),Buffer.alloc(32)]));
  const script=Buffer.from([1,height]),vin=Buffer.concat([Buffer.from([1]),Buffer.alloc(32),u32(0xffffffff),Buffer.from([script.length]),script,u32(0xffffffff)]);
  const padding=coinbasePadding?Buffer.concat([u64(0),Buffer.from([0xfd,(coinbasePadding+1)&255,(coinbasePadding+1)>>8,0x6a]),Buffer.alloc(coinbasePadding)]):Buffer.alloc(0);
  const output=Buffer.concat([Buffer.from([coinbasePadding?3:2]),u64(5000000000),Buffer.from([1,0x51]),u64(0),Buffer.from([38,0x6a,0x24,0xaa,0x21,0xa9,0xed]),commitment,padding]);
  const cb=Buffer.concat([u32(2),vin,output,u32(0)]),witnessCb=Buffer.concat([u32(2),Buffer.from([0,1]),vin,output,Buffer.from([1,32]),Buffer.alloc(32),u32(0)]);
  const ids=[double(cb),...(funding?[Buffer.from(candidate.final.txid,'hex').reverse()]:[]),...(spend?[typeof spend==='object'?Buffer.from(spend.txid,'hex').reverse():double(spent)]:[])];
  const previous=Buffer.from(b.headers.at(-1),'hex'),header=Buffer.concat([u32(4),double(previous),merkle(ids),u32(timestamp??previous.readUInt32LE(68)+600),u32(0x207fffff),u32(0)]);
  for(let nonce=0;;nonce++){header.writeUInt32LE(nonce,76);if(BigInt('0x'+hash(header.toString('hex')))<=(0x7fffffn<<232n))break;}
  b.txids??={};if(funding)b.txids[raw.toString('hex')]=candidate.final.txid;if(typeof spend==='object')b.txids[spent.toString('hex')]=spend.txid;
  b.headers.push(header.toString('hex'));b.blocks.push(Buffer.concat([header,Buffer.from([txs.length+1]),witnessCb,...txs]).toString('hex'));b.transactions.push([witnessCb.toString('hex'),...txs.map(t=>t.toString('hex'))]);b.tipHeight=height;
  return {height:String(height),block_hash:hash(header.toString('hex')),spend_txid:typeof spend==='object'?spend.txid:hash(spent.toString('hex'))};
}
export function contractElectrumEnvelope(w,branch,now,contract,q){
 const height=branch.tipHeight,tipHash=hash(branch.headers.at(-1)),profile=profileId(branch.profile);
 const envelope=result=>({version:'experimental-1',network:'regtest',profile,result});
 if(q.op==='tip')return envelope({chain:'regtest',source:'electrum',blocks:height,bestblockhash:tipHash});
 if(q.expected_tip_hash!==tipHash)throw Error('contract tip changed');
 const time=at=>Buffer.from(branch.headers[at],'hex').readUInt32LE(68);
 const mtp=at=>{const times=branch.headers.slice(Math.max(0,at-10),at+1).map((_,i)=>time(Math.max(0,at-10)+i)).sort((a,b)=>a-b);return String(times[Math.floor(times.length/2)]);};
 const tip={hash:tipHash,height:String(height),mtp:mtp(height),block_time:String(time(height)),
  chainwork:((BigInt(height)+1n)*2n).toString(16).padStart(64,'0'),observed_at_utc:now};
 if(q.op==='electrum_positions')return envelope({tip,tip_hash:tipHash,tip_height:tip.height,
  positions:q.heights.map(at=>({height:at,block_hash:hash(branch.headers[Number(at)])}))});
 if(q.script_pubkey!==contract.script_pubkey)throw Error('unexpected contract script');
 let funding=null,spender=null;const scriptRows=[];
 for(const [offset,transactions] of branch.transactions.entries())for(const tx_hex of transactions.slice(1)){
  const wtxid=hash(tx_hex),txid=branch.txids?.[tx_hex]??wtxid,at=offset+1;
  const row={txid,wtxid,tx_hex,location:{status:'confirmed',block_hash:hash(branch.headers[at]),height:String(at),confirmations:String(height-at+1)}};
  if(txid===contract.txid)funding=row;
  const tx=JSON.parse(w.decode_electrum_mempool_transaction(tx_hex,txid,wtxid));
  const spends=tx.inputs.some(input=>input.txid===contract.txid&&input.vout==='0');
  if(spends)spender=row;
  if(spends||tx.outputs.some(output=>output.script_pubkey===contract.script_pubkey))scriptRows.push(row);
 }
 if(q.op==='electrum_outpoint'&&q.txid===contract.txid&&q.vout==='0')return envelope({format:'regtest-electrum-outpoint-v1',tip,
  script_pubkey:q.script_pubkey,txid:q.txid,vout:q.vout,available:funding!==null&&spender===null,funding,spender,
  spend_parent_mtp:spender===null?null:mtp(Number(spender.location.height)-1),
  spend_block_mtp:spender===null?null:mtp(Number(spender.location.height))});
 if(q.op==='electrum_script_history')return envelope({format:'regtest-electrum-script-history-v1',tip,script_pubkey:q.script_pubkey,
  from_height:q.from_height,next_height:String(height+1),transactions:scriptRows.filter(row=>Number(row.location.height)>=Number(q.from_height)).map(row=>({
   txid:row.txid,tx_hex:row.tx_hex,height:row.location.height,block_hash:row.location.block_hash,
  }))});
 throw Error('unexpected contract query '+q.op);
}
export function fundingElectrumProof(w,f,name,{complete=true,script}={}){
 const branch=f.legs[name],context=f.context;
 const agreement=JSON.parse(w.validate_swap_agreement(JSON.stringify(context.order),JSON.stringify(context.take),JSON.stringify(context.accept),JSON.stringify(context.asset_limits),context.now_utc));
 const script_pubkey=script??agreement[name].script_pubkey,txid=f.candidates[name].final.txid;
 const scope={script_pubkey,expected_tip_hash:hash(branch.headers.at(-1))};
 const query=op=>contractElectrumEnvelope(w,branch,f.now,{script_pubkey,txid},{...scope,...op}).result;
 const outpoint=query({op:'electrum_outpoint',txid,vout:'0'});
 const history=query({op:'electrum_script_history',from_height:'1'});
 const heights=history.transactions.map(row=>Number(row.height));
 const start_height=complete?'1':String(branch.tipHeight+1);
 return {profile:JSON.stringify(branch.profile),evidence:electrumEvidence(branch.headers,f.now,heights),
  max_age:'30',start_height,history,outpoint};
}
export function firstFundingArguments(wasm,f) {
 const {outpoint}=fundingElectrumProof(wasm,f,'first');
 return [JSON.stringify(outpoint),outpoint.funding.location.height,f.now];
}
export function fundingOutpointArguments(w,f,leg) {
 const {profile,evidence,outpoint}=fundingElectrumProof(w,f,leg);
 return [profile,JSON.stringify(evidence),f.now,'30',JSON.stringify({
  txid:outpoint.txid,vout:outpoint.vout,creation_height:outpoint.funding.location.height,
  script_pubkey:outpoint.script_pubkey,outpoint,
 })];
}
export function fundingElectrumSource(w,f,name,options){
 const {profile,history,...proof}=fundingElectrumProof(w,f,name,options);
 return {profile,proof};
}
export function observeIndexedFunding(w,f,name,source=fundingElectrumSource(w,f,name),overrides={}){
 const {built,final,...request}=f.candidates[name];
 const {profile,proof}=source;
 return JSON.parse(w.observe_electrum_browser_funding(
  overrides.context??JSON.stringify(f.context),overrides.request??JSON.stringify(request),overrides.actor??f.actor(name),
  overrides.frozenAt??f.context.now_utc,profile,JSON.stringify(proof),overrides.now??f.now));
}

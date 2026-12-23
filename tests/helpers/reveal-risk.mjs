import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import canonicalize from 'canonicalize';
import { schnorr } from '@noble/curves/secp256k1.js';
import { branch } from './isolation.mjs';
import { electrumEvidence, hash, indexedTransaction } from './browser-chain.mjs';
const sha=b=>createHash('sha256').update(b).digest(), double=b=>sha(sha(b));
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
export function signRiskEvent(event, change=()=>{}, scalar=1) {
  const {event_id,signature,...body}=structuredClone(event);change(body);
  const tag=sha(Buffer.from(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`));
  const id=sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(body))]));
  const key=Buffer.alloc(32);key[31]=scalar;
  return {...body,event_id:id.toString('hex'),signature:Buffer.from(schnorr.sign(id,key,Buffer.alloc(32))).toString('hex')};
}
function htlc(leg, secretHash) {
  let n=BigInt(leg.refund_locktime);const b=[];while(n){b.push(Number(n&255n));n>>=8n;}if(b.at(-1)&128)b.push(0);
  return Buffer.from(`6382012088a820${secretHash}8821${leg.redeem_pubkey}ac67${Buffer.from([b.length,...b]).toString('hex')}b17521${leg.refund_pubkey}ac68`,'hex');
}
function append(branch, transactions, time) {
  let hashes=transactions.map(raw=>double(raw));while(hashes.length>1){if(hashes.length%2)hashes.push(hashes.at(-1));hashes=hashes.flatMap((_,i)=>i%2?[]:[double(Buffer.concat(hashes.slice(i,i+2)))]);}
  const h=Buffer.concat([u32(4),double(Buffer.from(branch.headers.at(-1),'hex')),hashes[0],u32(time),u32(0x207fffff),u32(0)]);
  for(let n=0;;n++){h.writeUInt32LE(n,76);if(BigInt(`0x${hash(h.toString('hex'))}`)<=(0x7fffffn<<232n))break;}
  branch.headers.push(h.toString('hex'));branch.blocks.push(Buffer.concat([h,Buffer.from([transactions.length]),...transactions]).toString('hex'));
}
export function riskFixture(side='SELL',initiator='maker',{spent=false,wrongAmount=false,wrongScript=false,mtpNearRefund=false,mailboxNamespace,anchor=Number(process.env.PURITY_REGTEST_ANCHOR_UTC??1800000000)}={}) {
  const chains={bitcoin:branch('bitcoin',21,1),purity:branch('purity',22,1)};
  const root=resolve('target/phase7-risk-fixtures');mkdirSync(root,{recursive:true});const dir=mkdtempSync(join(root,`${side}-${initiator}-`));
  for(const [chain,b] of Object.entries(chains))writeFileSync(join(dir,`${chain}.json`),JSON.stringify(b.profile));
  const generated=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...process.env,PURITY_VECTOR_OUTPUT_DIR:dir,...(mailboxNamespace?{PURITY_REGTEST_MAILBOX_NAMESPACE:mailboxNamespace}:{}),PURITY_REGTEST_ANCHOR_UTC:String(anchor),PURITY_REGTEST_PROFILE_DIR:dir,PURITY_REGTEST_BUY_ORDER:side==='BUY'?'1':'0',PURITY_REGTEST_REVERSE_LEGS:initiator==='taker'?'1':'0'},encoding:'utf8'});
  if(generated.status!==0)throw Error('public risk fixture generation failed');
  const events=JSON.parse(readFileSync(join(dir,'events.json'))).map(v=>v.event),event=kind=>events.find(e=>e.message_type===kind);
  const order=event('ORDER'),take=event('TAKE'),accept=event('ACCEPT'),terms=accept.payload.settlement;
  const readies=['Initiator','Participant'].map(role=>events.find(e=>e.message_type==='READY'&&e.payload.sender_role===role));
  const context={order,take,accept,now_utc:String(anchor+1),asset_limits:{base_asset_profile:order.payload.context.base_asset_profile,quote_asset_profile:order.payload.context.quote_asset_profile,base_chain_profile:order.payload.context.base_chain_profile,quote_chain_profile:order.payload.context.quote_chain_profile,base_decimals:'8',quote_decimals:'8',base_max_money:'2100000000000000',quote_max_money:'2100000000000000',base_dust:'546',quote_dust:'546'}};
  const legs={};
  for(const name of ['first','second']) {
    const leg=terms[name],b=Object.values(chains).find(b=>b.profile.chain===(leg.chain_profile===order.payload.context.base_chain_profile?'purity':'bitcoin'));
    const contract=htlc(leg,terms.secret_hash),script=Buffer.concat([Buffer.from([0,32]),sha(contract)]);
    if(wrongScript&&name==='first')script[33]^=1;
    const tx=Buffer.concat([u32(2),Buffer.from([1]),Buffer.alloc(32,name==='first'?41:42),u32(0),Buffer.from([0]),u32(0xfffffffd),Buffer.from([1]),u64(BigInt(leg.amount)-(wrongAmount&&name==='first'?1n:0n)),Buffer.from([script.length]),script,u32(0)]);
    const txid=hash(tx.toString('hex'));
    const mtpTime=mtpNearRefund&&name==='second'?Number(leg.refund_locktime)-2:anchor;
    append(b,[Buffer.from(b.transactions[0][0],'hex'),tx],mtpTime);
    const suffix=[Buffer.from(b.transactions[0][0],'hex')];
    if(spent&&name==='first')suffix.push(Buffer.concat([u32(2),Buffer.from([1]),Buffer.from(txid,'hex').reverse(),u32(0),Buffer.from([0]),u32(0xfffffffd),Buffer.from([1]),u64(1),Buffer.from([1,0x51]),u32(0)]));
    append(b,suffix,mtpTime+1);
    const author=name==='first'?initiator:(initiator==='maker'?'taker':'maker');
    const notice=signRiskEvent(event('FUNDING_NOTICE'),body=>{body.author_pubkey=author==='maker'?order.author_pubkey:take.author_pubkey;body.payload={trade_id:terms.trade_id,agreement_id:accept.payload.agreement_id,leg:name,txid,vout:'0',amount:leg.amount,script_hash:sha(contract).toString('hex'),ready_events:readies};body.nonce=(name==='first'?'88':'99').repeat(32);},author==='maker'?1:2);
    const evidence={headers:b.headers,observed_at_utc:String(anchor+1)};
    const indexedEvidence=electrumEvidence(b.headers,evidence.observed_at_utc,[2]);
    const funding=indexedTransaction(indexedEvidence,'2',tx.toString('hex'));
    const spender=suffix.length>1?indexedTransaction(indexedEvidence,'3',suffix[1].toString('hex')):null;
    const script_pubkey=script.toString('hex');
    const outpoint={format:'regtest-electrum-outpoint-v1',tip:indexedEvidence.electrum.tip,
      txid,vout:'0',script_pubkey,available:spender===null,funding,spender,
      spend_parent_mtp:spender===null?null:indexedEvidence.electrum.tip.mtp};
    const indexedRequest={txid,vout:'0',creation_height:'2',script_pubkey,outpoint};
    legs[name]={profile:b.profile,evidence,indexedEvidence,indexedRequest,request:{txid,vout:'0',creation_height:'2',creation_block_hex:b.blocks[1]},remaining:[b.blocks[2]],notice,
      indexed_transactions:[{height:2,raw:tx.toString('hex')},...suffix.slice(1).map(raw=>({height:3,raw:raw.toString('hex')}))]};
  }
  const risk={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_mempool:false,require_replacement:false};
  return {context,legs,request:{first_notice:legs.first.notice,second_notice:legs.second.notice,policy:{first:{...risk},second:{...risk},latest_reveal:terms.deadlines.latest_reveal_utc,max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,first_fee_budget:'1000',second_fee_budget:'1000'},utc_lower:String(anchor),utc_upper:String(anchor+2)}};
}
export function scans(wasm,fixture,{complete=true}={}) {
  const pair=[];
  try{
    for(const name of ['first','second']){
      const leg=fixture.legs[name], request=structuredClone(leg.indexedRequest);
      const evidence={...leg.indexedEvidence,observed_at_utc:leg.evidence.observed_at_utc};
      if(!complete)delete request.outpoint.funding;
      pair.push(wasm.BrowserOutpointScan.from_electrum_unspent(JSON.stringify(leg.profile),
        JSON.stringify(evidence),fixture.context.now_utc,'30',JSON.stringify(request)));
    }
    return pair;
  }catch(error){pair.forEach(scan=>scan.free());throw error;}
}

export function riskBranch(leg) {
  const {headers}=leg.evidence,transactions=Array.from({length:headers.length-1},()=>[null]);
  for(const {height,raw} of leg.indexed_transactions)transactions[height-1].push(raw);
  return {profile:leg.profile,headers,transactions};
}

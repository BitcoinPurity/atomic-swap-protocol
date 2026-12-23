import {createHash} from 'node:crypto';
import {branch} from './isolation.mjs';
import {electrumEvidence,hash} from './browser-chain.mjs';
import {createRequire} from 'node:module';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
import {createServer} from 'node:http';
import {fundingReviewFixture} from './funding-review.mjs';
import {branchEnvelope,readerConfig} from './isolation-reader.mjs';
import {cancellationElectrumEnvelope} from './cancellation-review.mjs';
import {recoveryIndex} from './recovery-index.mjs';
export async function walletWatchServers(){
 const active={},servers=[],endpoints={},fundingCalls=[],envelopes=new WeakMap();let fundingSummary,replyState='accepted';const outpoints={},feeFunding={},cancelSources={},recoverySources={};
 for(const chain of ['bitcoin','purity']){const server=createServer(async(req,res)=>{res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-methods','POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type');if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}let raw='';try{for await(const c of req)raw+=c;}catch(error){if(req.aborted&&error?.code==='ECONNRESET')return;throw error;}res.setHeader('content-type','application/json');const q=JSON.parse(raw);let result;if(cancelSources[chain]){
  try{res.end(JSON.stringify(cancelSources[chain](q)));}
  catch{res.writeHead(503);res.end(JSON.stringify({error:'fixture cancellation query unavailable'}));}
  return;
 }
 if(q.op==='tip'||q.op.startsWith('electrum_')){
  try{
   if(['electrum_funding_broadcast','electrum_refund_broadcast','electrum_redeem_broadcast','electrum_cancel_broadcast','electrum_cpfp_broadcast'].includes(q.op)){
    const current=active[chain];
    if(!fundingSummary||q.expected_tip_hash!==hash(current.headers.at(-1))||q.txid!==fundingSummary.txid||
     q.wtxid!==fundingSummary.wtxid||(q.op!=='electrum_funding_broadcast'&&q.fee_sat!==fundingSummary.fee_sat)||hash(q.raw)!==q.wtxid||
     q.op==='electrum_cpfp_broadcast'&&q.parent_wtxid!==feeFunding[chain]?.parent.wtxid)
     throw Error('unexpected Electrum spend candidate');
    fundingCalls.push({chain,...q});
    const outcome=replyState==='rejected'?{state:'rejected',txid:q.txid,code:-26}:{state:replyState,txid:q.txid};
    res.end(JSON.stringify({version:'experimental-1',network:'regtest',profile:readerConfig(current).expected_profile_id,result:outcome}));
    return;
   }
   const fee=feeFunding[chain],parent=fee?.pending?fee.parent:null;
   const value=recoveryIndex(wasm,active[chain],recoverySources[chain]??String(Math.floor(Date.now()/1000)),
    parent?[{txid:parent.txid,wtxid:parent.wtxid,tx_hex:parent.signed_tx_hex}]:[],q);
   if(value===undefined)throw Error('unexpected recovery query');
   res.end(JSON.stringify(value));
  }catch{res.writeHead(503);res.end(JSON.stringify({error:'fixture recovery index query unavailable'}));}
  return;
 }
 const fee=feeFunding[chain];if(fee&&['fee_policy','mempool_snapshot','mempool_ancestors','mempool_package','outpoint_status'].includes(q.op)){const b=active[chain],now=String(Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)+3600),tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(b.profile),JSON.stringify(electrumEvidence(b.headers,now,[])),now,'30')),base={tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork,node_version:chain==='bitcoin'?'310100':'290400',mempool_sequence:'7',rbf:'always',funds_authorized:false,broadcast_authorized:false},parent=fee.parent;
 if(q.op==='fee_policy')result={source:'core_fee_policy_hint',requested_blocks:q.blocks,...Object.fromEntries(Object.entries(base).filter(([k])=>k.startsWith('tip_'))),mempool_min_sat_per_kvb:'10000',relay_min_sat_per_kvb:'1000',estimate:null,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};
 if(q.op==='mempool_snapshot')result={source:'core_mempool_snapshot_hint',...base,txids:[parent.txid],secret_exposure_authorized:false};
 if(q.op==='mempool_ancestors')result={source:'core_mempool_ancestors_hint',txid:parent.txid,...base,base_fee_sat:parent.fee_sat,base_vsize:parent.vsize,ancestor_fee_sat:parent.fee_sat,ancestor_vsize:parent.vsize,ancestor_count:'1'};
 if(q.op==='mempool_package')result={source:'core_mempool_package_hint',txid:parent.txid,...base,base_fee_sat:parent.fee_sat,package_fee_sat:parent.fee_sat,package_count:'1'};
 if(q.op==='outpoint_status'){const input=fee.inputs.find(i=>i.txid===q.txid&&i.vout===q.vout);if(input)result={source:'core_outpoint_hint',txid:q.txid,vout:q.vout,...base,chain_utxo:{amount_sat:input.amount,script_pubkey:input.script_pubkey,confirmations:'100',coinbase:true},mempool_utxo:null,spend:{txid:parent.txid,wtxid:parent.wtxid,raw_hex:parent.signed_tx_hex}};else if(q.txid===parent.txid&&q.vout==='1')result={source:'core_outpoint_hint',txid:q.txid,vout:q.vout,...base,chain_utxo:null,mempool_utxo:{amount_sat:parent.change_amount,script_pubkey:fee.change_script,confirmations:'0',coinbase:false},spend:null};}
 if(result){res.end(JSON.stringify({version:'experimental-1',profile:tip.profile,network:'regtest',result}));return;}}
 if(q.op==='mempool_snapshot'){res.writeHead(503);res.end(JSON.stringify({error:'fixture pool observation unavailable'}));return;}
 if(q.op==='outpoint_status'&&outpoints[chain]?.txid===q.txid&&q.vout==='0'){const b=active[chain],now=String(Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)+3600),tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(b.profile),JSON.stringify(electrumEvidence(b.headers,now,[])),now,'30')),v=outpoints[chain];result={source:'core_outpoint_hint',txid:q.txid,vout:q.vout,tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork,node_version:chain==='bitcoin'?'310100':'290400',mempool_sequence:'1',rbf:'always',chain_utxo:v.output,mempool_utxo:v.output,spend:null,funds_authorized:false,broadcast_authorized:false};res.end(JSON.stringify({version:'experimental-1',profile:tip.profile,network:'regtest',result}));}else if(['funding_preflight','broadcast'].includes(q.op)){fundingCalls.push({chain,...q});const b=active[chain],now=String(Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)+3600),tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(b.profile),JSON.stringify(electrumEvidence(b.headers,now,[])),now,'30'));if(q.op==='funding_preflight')result={source:'core_policy_hint',txid:fundingSummary.txid,wtxid:fundingSummary.wtxid,vsize:String(fundingSummary.vsize),fee_sat:fundingSummary.fee_sat,tip_hash:tip.tip_hash,tip_height:tip.height,tip_chainwork:tip.chainwork,requested_blocks:q.blocks,estimate:null,mempool_acceptance:'allowed',funds_authorized:false,broadcast_authorized:false};else result={state:replyState,txid:fundingSummary.txid,...(replyState==='rejected'?{code:-26}:{})};res.end(JSON.stringify({version:'experimental-1',profile:tip.profile,network:'regtest',result}));}else{
 const current=active[chain],tip=current.headers.at(-1);
 let cached=envelopes.get(current);
 if(cached?.tip!==tip){cached={tip,respond:branchEnvelope(current)};envelopes.set(current,cached);}
 res.end(JSON.stringify(cached.respond(q)));
 }});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[chain]=`http://127.0.0.1:${server.address().port}/v1/query`;}
 return {captureChain(chain){return structuredClone(active[chain]);},restoreChain(chain,saved){active[chain]=structuredClone(saved);delete recoverySources[chain];},fundingCalls,setRecoveryIndex(chain,now=String(Math.floor(Date.now()/1000))){recoverySources[chain]=now;},setFeeFunding(chain,value){feeFunding[chain]=structuredClone(value);},setOutpointHint(chain,value){outpoints[chain]=value;},setFundingSummary(v){fundingSummary=v;},setFundingOutcome(v){replyState=v;},setCancellationIndex(chain,now,candidate,contract){cancelSources[chain]=cancellationElectrumEnvelope(active[chain],now,candidate,contract);},mineFunding(chain,raw,txid,timestamp){
 const b=active[chain],height=b.tipHeight+1,label=chain==='bitcoin'?21:22,template=branch(chain,label,height,false,undefined,Buffer.from(b.headers[1],'hex').readUInt32LE(68)),coinbase=Buffer.from(template.transactions.at(-1)[0],'hex'),funding=Buffer.from(raw,'hex'),sha=v=>createHash('sha256').update(v).digest(),double=v=>sha(sha(v));let at=5+36;at+=1+coinbase[at]+4;
 const commitment=Buffer.concat([Buffer.from('6a24aa21a9ed','hex'),double(Buffer.concat([double(Buffer.concat([Buffer.alloc(32),double(funding)])),Buffer.alloc(32)]))]),amount=Buffer.alloc(8),base=Buffer.concat([coinbase.subarray(0,at),Buffer.from([2]),coinbase.subarray(at+1,-4),amount,Buffer.from([commitment.length]),commitment,coinbase.subarray(-4)]),cb=Buffer.concat([base.subarray(0,4),Buffer.from([0,1]),base.subarray(4,-4),Buffer.from([1,32]),Buffer.alloc(32),base.subarray(-4)]),header=Buffer.from(template.headers.at(-1),'hex');if(timestamp!==undefined)header.writeUInt32LE(timestamp,68);
 Buffer.from(hash(b.headers.at(-1)),'hex').reverse().copy(header,4);double(Buffer.concat([double(base),Buffer.from(txid,'hex').reverse()])).copy(header,36);for(let nonce=0;;nonce++){header.writeUInt32LE(nonce,76);if(BigInt('0x'+hash(header.toString('hex')))<=(0x7fffffn<<232n))break;}
 b.headers.push(header.toString('hex'));b.blocks.push(Buffer.concat([header,Buffer.from([2]),cb,funding]).toString('hex'));b.transactions.push([cb.toString('hex'),raw]);b.txids={...b.txids,[raw]:txid,[cb.toString('hex')]:hash(base.toString('hex'))};b.tipHeight=height;return {height:String(height),block_hash:hash(header.toString('hex'))};
 },mineEmpty(chain,timestamp){const b=active[chain],next=branch(chain,chain==='bitcoin'?21:22,b.tipHeight+1,false,undefined,Buffer.from(b.headers[1],'hex').readUInt32LE(68)),header=Buffer.from(next.headers.at(-1),'hex'),cb=Buffer.from(next.transactions.at(-1)[0],'hex');Buffer.from(hash(b.headers.at(-1)),'hex').reverse().copy(header,4);if(timestamp!==undefined)header.writeUInt32LE(timestamp,68);for(let n=0;;n++){header.writeUInt32LE(n,76);if(BigInt('0x'+hash(header.toString('hex')))<=(0x7fffffn<<232n))break;}b.headers.push(header.toString('hex'));b.blocks.push(Buffer.concat([header,Buffer.from([1]),cb]).toString('hex'));b.transactions.push([cb.toString('hex')]);b.tipHeight++;return String(b.tipHeight);},configsFor(now,side='SELL',initiator='maker'){const f=fundingReviewFixture(side,initiator,1,Number(now)),configs={};for(const b of Object.values(f.legs)){active[b.profile.chain]={...b,headers:b.headers.slice(0,4),blocks:b.blocks.slice(0,3),tipHeight:3};configs[b.profile.chain]=readerConfig(active[b.profile.chain],{endpoint:endpoints[b.profile.chain]});}return configs;},setBranches(branches){for(const chain of Object.keys(recoverySources))delete recoverySources[chain];for(const chain of Object.keys(cancelSources))delete cancelSources[chain];for(const chain of Object.keys(feeFunding))delete feeFunding[chain];for(const chain of Object.keys(outpoints))delete outpoints[chain];fundingCalls.length=0;fundingSummary=undefined;replyState='accepted';const configs={};for(const [chain,b] of Object.entries(branches)){active[chain]=b;configs[chain]=readerConfig(b,{endpoint:endpoints[chain]});}return configs;},async close(){for(const server of servers)await new Promise(resolve=>server.close(resolve));},setBroken(chain){active[chain]=undefined;}};
}

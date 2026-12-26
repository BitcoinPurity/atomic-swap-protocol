import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {blockHash,headerTime,mainnetCoinbases as coinbases,mainnetGateway,mainnetHeaders,mainnetNow} from '../helpers/mainnet-gateway.mjs';

globalThis.location={search:'?network=mainnet'};
const {BrowserSignetReader,SignetTipMovedError,authenticateRetainedHeaders,inspectSignetHeaderEvidence,inspectSignetScriptEvidence}=await import('../../web/dist/signet-reader.js');
const {PUBLIC_SIGNET_ELECTRUM}=await import('../../web/dist/signet-electrum.js');
const {publicNetwork}=await import('../../web/dist/public-network.js');
const require=createRequire(import.meta.url),module='../../target/wasm-node/purity_wasm.js';
const load=()=>{delete require.cache[require.resolve(module)];const wasm=require(module);wasm.select_public_network('mainnet');return wasm;};
const chains=['bitcoin','purity'],age='2000000';
const open=(chain,gateway,wasm=load(),now=mainnetNow)=>new BrowserSignetReader({chain,max_tip_age_seconds:age},wasm,gateway.fetch,()=>String(now));
const names=gateway=>gateway.requests.map(([name])=>name);
const scriptOf=(wasm,row)=>JSON.parse(wasm.inspect_electrum_outpoint(row.tx_hex,row.txid,'0')).script_pubkey;

test('the page address selects mainnet and its gateway sources',()=>{
 assert.equal(publicNetwork,'mainnet');
 assert.deepEqual({...PUBLIC_SIGNET_ELECTRUM},{bitcoin:'gateway:mainnet-bitcoin',purity:'gateway:mainnet-purity'});
});

test('the reader authenticates every header page once and then reads only the overlap',async()=>{
 for(const chain of chains){
  const gateway=mainnetGateway(),wasm=load(),reader=open(chain,gateway,wasm);gateway.page=40;
  const all=mainnetHeaders[chain];gateway.headers[chain]=all.slice(0,90);
  const first=await reader.getVerifiedSnapshot();
  assert.deepEqual([first.network,first.height,first.tip_hash,first.checkpoint_height],['mainnet','961726',blockHash(all[89]),'961636']);
  assert.deepEqual(gateway.requests.map(([name,body])=>[name,body.start]),[['header-page',961637],['header-page',961677],['header-page',961717]]);
  assert.equal(reader.getVerifiedBlockHash(first,'961650'),blockHash(all[13]));
  gateway.headers[chain]=all;gateway.page=2016;gateway.requests.length=0;
  await assert.rejects(reader.recheckVerifiedTip(first),SignetTipMovedError);
  const second=await reader.getWatchSnapshot('961638');
  assert.equal(second.height,'961737');
  assert.deepEqual(names(gateway),['headers','header-page']);
  // A service that falls behind on the same chain still yields a usable older tip.
  gateway.headers[chain]=all.slice(0,95);
  assert.equal((await reader.getVerifiedSnapshot()).height,'961731');
  assert.equal(wasm.mainnet_header_height(chain),'961737');
  reader.close();
 }
});

test('forged, foreign and missing headers never become a mainnet tip',async()=>{
 for(const [chain,other] of [chains,[...chains].reverse()]){
  const all=mainnetHeaders[chain],bent=[...all];
  bent[100]=bent[100].slice(0,-2)+(bent[100].endsWith('00')?'01':'00');
  for(const headers of [bent,mainnetHeaders[other],[...all.slice(0,50),...all.slice(51)]]){
   const gateway=mainnetGateway(),reader=open(chain,gateway);gateway.headers[chain]=headers;
   await assert.rejects(reader.getVerifiedSnapshot());reader.close();
  }
  for(const change of [{tip_hash:'11'.repeat(32)},{activation_block_hash:'22'.repeat(32)},{start:961638},{headers_hex:''}]){
   const gateway=mainnetGateway(),reader=open(chain,gateway);
   gateway.override['header-page']=reply=>({...reply,...change});
   await assert.rejects(reader.getVerifiedSnapshot());reader.close();
  }
  const reader=new BrowserSignetReader({chain,max_tip_age_seconds:'60'},load(),mainnetGateway().fetch,()=>String(headerTime(all.at(-1))+86400));
  await assert.rejects(reader.getVerifiedSnapshot(),/stale/);reader.close();
 }
});

test('a chain from the future is refused before this page adopts it',async()=>{
 for(const chain of chains){
  const newest=Math.max(...mainnetHeaders[chain].map(headerTime));
  for(const [now,height] of [[newest-7201,'961636'],[newest-7200,'961737']]){
   const wasm=load(),reader=open(chain,mainnetGateway(),wasm,now);
   const outcome=await reader.getVerifiedSnapshot().then(tip=>tip.height,String);
   assert.equal(wasm.mainnet_header_height(chain),height);
   if(height==='961636')assert.match(outcome,/invalid mainnet headers/);
   reader.close();
  }
 }
});

test('a service whose chain has less work is reported as a moved tip',async()=>{
 const gateway=mainnetGateway(),wasm=load(),reader=open('purity',gateway,wasm);
 await reader.getVerifiedSnapshot();
 const add=wasm.add_mainnet_headers;
 wasm.add_mainnet_headers=()=>false;gateway.requests.length=0;
 await assert.rejects(reader.getVerifiedSnapshot(),SignetTipMovedError);
 assert.deepEqual(names(gateway),['header-page']);
 wasm.add_mainnet_headers=add;
 assert.equal((await reader.getVerifiedSnapshot()).height,'961737');
 reader.close();
});

test('confirmed script history needs a valid proof for every row',async()=>{
 for(const chain of chains){
  const gateway=mainnetGateway(),wasm=load(),reader=open(chain,gateway,wasm),row=coinbases[chain],script=scriptOf(wasm,row);
  const tip=await reader.getVerifiedSnapshot();
  const found=await reader.discoverConfirmedScript(tip,script,'961637');
  assert.equal(found.network,'mainnet');assert.equal(found.matches[0].txid,row.txid);assert.equal(found.matches[0].confirmations,'100');
  const {output}=await reader.getConfirmedOutpoint(tip,script,'961638',row.txid,'0');
  assert.equal(output.is_coinbase,true);
  for(const merkle of [undefined,{...row.merkle,position:1},{position:0,branch:row.merkle.branch.slice(1)}]){
   gateway.override.history=reply=>({...reply,transactions:[{...reply.transactions[0],merkle}]});
   await assert.rejects(reader.discoverConfirmedScript(tip,script,'961637'));
  }
  const first={tx_hex:row.tx_hex,branch:row.merkle.branch},proven={...row.merkle,position:0,coinbase:first};
  gateway.override.history=reply=>({...reply,transactions:[{...reply.transactions[0],merkle:proven}]});
  const raw=await reader.captureScriptEvidence(tip,script,'961637');
  assert.deepEqual(JSON.parse(raw).transactions[0].merkle.coinbase,first);
  assert.equal(inspectSignetScriptEvidence(raw,wasm).discovery.matches[0].txid,row.txid);
  for(const coinbase of [null,{...first,tx_hex:'zz'},{...first,branch:['11']}]){
   gateway.override.history=reply=>({...reply,transactions:[{...reply.transactions[0],merkle:{...proven,coinbase}}]});
   await assert.rejects(reader.discoverConfirmedScript(tip,script,'961637'),/Merkle proof/);
  }
  assert(!names(gateway).some(name=>['positions','spend-time','window','mempool'].includes(name)));
  reader.close();
 }
});

test('coin status and ancestry hints are proven in the authenticated chain',async()=>{
 for(const chain of chains){
  const gateway=mainnetGateway(),wasm=load(),reader=open(chain,gateway,wasm),row=coinbases[chain];
  const tip=await reader.getVerifiedSnapshot();
  const hint=await reader.getPublicAncestryHint(tip,row.txid);
  assert.deepEqual([hint.height,hint.block_hash,hint.coinbase],['961638',row.block_hash,true]);
  const [status]=await reader.getOutpointStatusHints(tip,row.txid,'0');
  assert.equal(status.chain_utxo.confirmations,'100');assert.equal(status.endpoint,PUBLIC_SIGNET_ELECTRUM[chain]);
  const script=scriptOf(wasm,row);
  assert.equal((await reader.getIndexedTransactionPosition(tip,script,row.txid)).height,'961638');
  gateway.coinbases[chain].merkle.branch[0]='33'.repeat(32);
  await assert.rejects(reader.getPublicAncestryHint(tip,row.txid));
  await assert.rejects(reader.getOutpointStatusHints(tip,row.txid,'0'));
  await assert.rejects(reader.getIndexedTransactionPosition(tip,script,row.txid));
  delete gateway.coinbases[chain].merkle;
  await assert.rejects(reader.getOutpointStatusHints(tip,row.txid,'0'));
  reader.close();
 }
});

test('an ancestor that the service cannot place is reported as unavailable',async()=>{
 const gateway=mainnetGateway(),wasm=load(),reader=open('bitcoin',gateway,wasm);
 const serve=gateway.fetch;
 const tip=await reader.getVerifiedSnapshot();
 const {txid}=coinbases.bitcoin;
 wasm.inspect_electrum_coinbase_height=()=>undefined;
 const blocked=new BrowserSignetReader({chain:'bitcoin',max_tip_age_seconds:age},wasm,
  async(url,init)=>url.endsWith('/position')?new Response('',{status:502}):serve(url,init),()=>String(mainnetNow));
 const own=await blocked.getVerifiedSnapshot();
 assert.equal(own.tip_hash,tip.tip_hash);
 assert.equal(await blocked.getPublicAncestryHint(own,txid),'unavailable');
 reader.close();blocked.close();
});

test('an input is isolated only with coinbase proofs from both chains',async()=>{
 for(const [chain,other] of [chains,[...chains].reverse()]){
  const gateway=mainnetGateway(),wasm=load(),reader=open(chain,gateway,wasm),opposite=open(other,gateway,wasm);
  const [tip,otherTip]=[await reader.getVerifiedSnapshot(),await opposite.getVerifiedSnapshot()];
  const {txid}=coinbases[chain],locator={root_height:'961638',root_vout:'0',outpoint_txid:txid,outpoint_vout:'0',ancestry:[]};
  const verify=()=>reader.verifyIsolatedInput(tip,opposite,otherTip,locator,{intended_min_depth:'100',opposite_min_depth:'6'});
  const proof=await verify();
  assert.equal(proof.network,'mainnet');assert.equal(proof.root_txid,txid);assert.equal(proof.opposite_coinbase_txid,coinbases[other].txid);
  const {merkle}=gateway.coinbases[other];
  gateway.coinbases[other].merkle={...merkle,position:'1'};
  await assert.rejects(verify());
  delete gateway.coinbases[other].merkle;
  await assert.rejects(verify());
  reader.close();opposite.close();
 }
});

test('retained evidence reopens only against headers that this page authenticated',async()=>{
 for(const chain of chains){
  const gateway=mainnetGateway(),wasm=load(),reader=open(chain,gateway,wasm),row=coinbases[chain],script=scriptOf(wasm,row);
  gateway.headers[chain]=mainnetHeaders[chain].slice(0,100);
  const tip=await reader.getVerifiedSnapshot();
  const header=await reader.captureHeaderEvidence(tip),raw=await reader.captureScriptEvidence(tip,script,'961638');
  assert.equal(JSON.parse(raw).header.positions,undefined);
  gateway.headers[chain]=mainnetHeaders[chain];
  await reader.getVerifiedSnapshot();
  assert.equal(inspectSignetHeaderEvidence(header,wasm).tip.height,'961736');
  const view=inspectSignetScriptEvidence(raw,wasm);
  assert.equal(view.discovery.network,'mainnet');assert.equal(view.discovery.matches[0].txid,row.txid);
  const forged=JSON.parse(raw);forged.transactions[0].merkle.position='1';
  assert.throws(()=>inspectSignetScriptEvidence(JSON.stringify(forged),wasm));
  // A window that starts above the checkpoint needs the headers that a new page has not read yet.
  const later=load(),short=JSON.parse(raw);short.header.headers_hex=short.header.headers_hex.slice(-1920);
  const recent=JSON.stringify(short);
  assert.throws(()=>inspectSignetScriptEvidence(recent,later));
  const next=open(chain,gateway,later);await next.getVerifiedSnapshot();
  assert.equal(inspectSignetScriptEvidence(recent,later).discovery.matches[0].txid,row.txid);
  reader.close();next.close();
 }
});

test('retained evidence reads headers again only when the page does not know them',async()=>{
 const {fetch}=globalThis,signal=new AbortController().signal;
 try{
  for(const chain of chains){
   const gateway=mainnetGateway(),wasm=load(),first=load(),reader=open(chain,gateway,first);
   const raw=await reader.captureScriptEvidence(await reader.getVerifiedSnapshot(),scriptOf(first,coinbases[chain]),'961638');
   const short=JSON.parse(raw);short.header.headers_hex=short.header.headers_hex.slice(-1920);
   const recent=JSON.stringify(short);
   globalThis.fetch=gateway.fetch;gateway.requests.length=0;
   await authenticateRetainedHeaders(raw,wasm,signal);
   assert.deepEqual(names(gateway),[]);
   await authenticateRetainedHeaders(recent,wasm,signal);
   assert.deepEqual(names(gateway),['header-page']);
   assert.equal(inspectSignetScriptEvidence(recent,wasm).header.tip.height,'961737');
   await authenticateRetainedHeaders(recent,wasm,signal);
   assert.deepEqual(names(gateway),['header-page']);
   reader.close();
  }
 }finally{globalThis.fetch=fetch;}
});

test('windows at later tips start on the same stored header chunk',async()=>{
 const {fetch}=globalThis,windows=[];
 const verifier=height=>({mainnet_header_height:()=>String(height),add_mainnet_headers:()=>true,mainnet_header_window(_chain,tip,count){windows.push([Number(tip)-count+1,count]);return '';}});
 try{
  for(const height of [961780,961781,961844,965000,965001]){
   globalThis.fetch=async(_url,{body})=>{
    const {start}=JSON.parse(body);
    return Response.json({chain:'bitcoin',activation_block_hash:blockHash(mainnetHeaders.bitcoin[0]),tip_height:height,tip_hash:'11'.repeat(32),start,headers_hex:'00'.repeat(80*(height-start+1))});
   };
   const raw=JSON.stringify({header:{tip:{chain:'bitcoin',height:String(height+2)},headers_hex:'00'.repeat(80)}});
   await authenticateRetainedHeaders(raw,verifier(height),new AbortController().signal);
  }
 }finally{globalThis.fetch=fetch;}
 assert.deepEqual(windows,[[961637,144],[961701,81],[961701,144],[964901,100],[964901,101]]);
});

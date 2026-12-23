import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execute=promisify(execFile);
const helper=new URL('../helpers/wallet-watch-server.mjs',import.meta.url).href;
const scenario=`
import {createConnection} from 'node:net';
import {once} from 'node:events';
import {setImmediate as immediate} from 'node:timers/promises';
const {walletWatchServers}=await import(${JSON.stringify(helper)});
const errors=[];
let rejected;
const rejection=new Promise(resolve=>{rejected=resolve;});
process.on('unhandledRejection',reason=>{
 errors.push({name:reason?.name??typeof reason,code:reason?.code??null});
 rejected();
});
const [mode,chain]=process.argv.slice(1);
const service=await walletWatchServers();
const endpoint=new URL(service.configsFor('1700000000')[chain].endpoint);
let result;
try{
 if(mode!=='valid'){
  const socket=createConnection({host:endpoint.hostname,port:Number(endpoint.port)});
  await once(socket,'connect');
  if(mode==='abort'){
   const continued=once(socket,'data');
   socket.write('POST '+endpoint.pathname+' HTTP/1.1\\r\\nHost: '+endpoint.host+'\\r\\nExpect: 100-continue\\r\\nContent-Type: application/json\\r\\nContent-Length: 128\\r\\n\\r\\n');
   const [response]=await continued;
   if(!response.toString().startsWith('HTTP/1.1 100 Continue'))throw new Error('missing request-body handshake');
  }else{
   socket.write('POST '+endpoint.pathname+' HTTP/1.1\\r\\nHost: '+endpoint.host+'\\r\\nContent-Type: application/json\\r\\nContent-Length: 1\\r\\n\\r\\n{');
   await rejection;
  }
  const closed=once(socket,'close');
  socket.destroy();
  await closed;
 }
 if(mode!=='invalid'){
  const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({op:'mempool_snapshot'})});
  const body=await response.json();
  result={status:response.status,pool_unavailable:body.error==='fixture pool observation unavailable',funding_calls:service.fundingCalls.length};
 }
}finally{
 await service.close();
}
await immediate();
await immediate();
console.log(JSON.stringify({errors,result:result??null}));
`;

async function run(mode,chain='bitcoin'){
 const {stdout,stderr}=await execute(process.execPath,['--input-type=module','-e',scenario,mode,chain],{timeout:10000,maxBuffer:65536});
 assert.equal(stderr,'');
 return JSON.parse(stdout);
}

for(const chain of ['bitcoin','purity'])test(`wallet watch server handles an incomplete ${chain} request-body cancellation`,async()=>{
 assert.deepEqual(await run('abort',chain),{errors:[],result:{status:503,pool_unavailable:true,funding_calls:0}});
});

test('wallet watch server preserves complete valid request handling',async()=>{
 assert.deepEqual(await run('valid'),{errors:[],result:{status:503,pool_unavailable:true,funding_calls:0}});
});

test('wallet watch server keeps malformed complete JSON errors visible',async()=>{
 assert.deepEqual(await run('invalid'),{errors:[{name:'SyntaxError',code:null}],result:null});
});

test('wallet watch server indexes each fixture branch once per tip and refreshes it after restore',async()=>{
 const [{walletWatchServers},{branch}]=await Promise.all([
  import('../helpers/wallet-watch-server.mjs'),import('../helpers/isolation.mjs'),
 ]);
 const service=await walletWatchServers();
 try{
  const first=branch('bitcoin',21,4),second=branch('bitcoin',22,5);
  const original=first.headers.map;let indexes=0;
  first.headers.map=function(...args){indexes++;return original.apply(this,args);};
  const {bitcoin:{endpoint}}=service.setBranches({bitcoin:first});
  const query=async body=>(await(await fetch(endpoint,{method:'POST',body:JSON.stringify(body)})).json()).result;
  const tip=()=>query({op:'tip'});
  const prior=await tip();
  assert.deepEqual(await query({op:'block',hash:prior.bestblockhash}),first.blocks.at(-1));
  assert.deepEqual(await tip(),prior);
  assert.equal(indexes,1);
  service.mineEmpty('bitcoin');
  const extended=await tip();
  assert.equal(extended.blocks,5);
  assert.notEqual(extended.bestblockhash,prior.bestblockhash);
  assert.deepEqual(await query({op:'block',hash:extended.bestblockhash}),first.blocks.at(-1));
  assert.equal(indexes,2);
  service.restoreChain('bitcoin',second);
  const restored=await tip();
  assert.equal(restored.blocks,extended.blocks);
  assert.notEqual(restored.bestblockhash,extended.bestblockhash);
  assert.deepEqual(await query({op:'block',hash:restored.bestblockhash}),second.blocks.at(-1));
 }finally{await service.close();}
});

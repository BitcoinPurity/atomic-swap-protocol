import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fixture,hashes,txid} from './browser-chain.mjs';
import {scanFixture} from './outpoint-scan.mjs';

export async function electrumAccess(t,{spendHeight,chain=fixture.profile.chain,
  origin='http://127.0.0.1:8080',estimateSatPerKvb=1000}={}) {
  const calls=[], sockets=new Set();
  let correctAnchor=true;
  const model=spendHeight===undefined?null:scanFixture(spendHeight);
  const chainHashes=model?.hashes??hashes,headers=model?.proof.headers??fixture.proof.headers;
  const spender=model?.indexedEnvelope({op:'electrum_outpoint',expected_tip_hash:chainHashes[4],txid,vout:'0',script_pubkey:'0014'+'11'.repeat(20)}).result.spender;
  const server=createServer(socket=>{
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    const lines=createInterface({input:socket});
    lines.on('line',raw=>{
      const query=JSON.parse(raw), {id,method,params}=query;
      calls.push(method);
      let result;
      switch(method){
        case 'server.version': result=['fixture','1.4'];break;
        case 'blockchain.headers.subscribe': result={height:4,hex:headers[4]};break;
        case 'blockchain.block.header':
          result=headers[params[0]===1&&!correctAnchor?2:params[0]];
          break;
        case 'blockchain.block.headers': {
          const page=headers.slice(params[0],params[0]+params[1]);
          result={count:page.length,hex:page.join('')};
          break;
        }
        case 'blockchain.transaction.get_merkle':
          if(params[0]===txid&&params[1]===2)result={block_height:2,pos:1,merkle:[]};
          break;
        case 'blockchain.transaction.get':
          if(params[0]===txid)result=fixture.transaction;
          if(spender&&params[0]===spender.txid)result=spender.tx_hex;
          break;
        case 'blockchain.scripthash.get_history':
          result=[{tx_hash:txid,height:2},...(spender?[{tx_hash:spender.txid,height:spendHeight}]:[])];break;
        case 'blockchain.scripthash.listunspent':
          result=spender?[]:[{tx_hash:txid,tx_pos:0,height:2,value:1000}];break;
        case 'blockchain.estimatefee':
          if(params[0]===6)result=estimateSatPerKvb===null?-1:estimateSatPerKvb/100_000_000;
          break;
      }
      socket.write(JSON.stringify(result===undefined?{id,error:{code:1,message:'fixture method rejected'}}:{id,result})+'\n');
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root=await mkdtemp(join(tmpdir(),'purity-electrum-access-')), profilePath=join(root,'profile.json');
  t.after(async()=>{
    for(const socket of sockets)socket.destroy();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  const profile={...fixture.profile,chain,identity:{...fixture.profile.identity,anchor_hash:chainHashes[1]}};
  await writeFile(profilePath,JSON.stringify(profile));
  const env={...process.env,PURITY_ELECTRUM_URL:'tcp://127.0.0.1:'+server.address().port,
    PURITY_RUNTIME_PROFILE_PATH:profilePath,PURITY_ACCESS_ORIGINS:origin,PURITY_ACCESS_BIND:'127.0.0.1:0'};
  delete env.PURITY_ACCESS_SIGNET_CHAIN;
  const child=spawn(process.env.PURITY_CHAIN_ACCESS_BINARY??'target/debug/purity-chain-access',[],{env,stdio:['ignore','ignore','pipe']});
  const closed=once(child,'close');
  t.after(async()=>{child.kill();await closed;});
  const address=await new Promise((resolve,reject)=>{
    let stderr='';
    const timeout=setTimeout(()=>reject(Error('Electrum chain access startup timed out')),30000);
    child.stderr.on('data',bytes=>{
      stderr+=bytes;
      const match=stderr.match(/chain access listening (127\.0\.0\.1:\d+)/);
      if(match){clearTimeout(timeout);resolve(match[1]);}
    });
    child.once('close',()=>{clearTimeout(timeout);reject(Error(stderr));});
  });
  const endpoint='http://'+address+'/v1/query';
  return {origin,endpoint,profile,calls,setWrongAnchor:()=>{correctAnchor=false;},
    send:(request,requestOrigin=origin)=>fetch(endpoint,{
      method:'POST',headers:{origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify(request),
    }),
    expectedTip:chainHashes[4],headers,spender};
}

import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {startRelayProxy} from './relay_fault_proxy.mjs';
import {makeTestPki,startTlsProxy} from './browser_tls.mjs';
if(process.env.PURITY_PUBLIC_REGTEST_FIXTURES!=='1')throw Error('public isolated TLS fixture opt-in required');
const input=JSON.parse(readFileSync(process.argv[2],'utf8'));mkdirSync(input.directory,{mode:0o700});const pki=makeTestPki(input.directory),proxies=[];
try{
 const frontend=await startTlsProxy({host:'127.0.0.1',port:18080},pki,18443);proxies.push(frontend);
 const relays=[];for(const port of [18877,18878]){const proxy=await startTlsProxy({host:'127.0.0.1',port},pki);proxies.push(proxy);relays.push(`wss://127.0.0.1:${proxy.port}/ws`);}
 const chains=[];for(const endpoint of input.chains){const url=new URL(endpoint);if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/v1/query'||url.username||url.password||url.search||url.hash)throw Error('isolated chain-access required');const proxy=await startTlsProxy({host:'127.0.0.1',port:Number(url.port)},pki);proxies.push(proxy);chains.push(`https://127.0.0.1:${proxy.port}/v1/query`);}
 let control;if(input.control!==undefined){const url=new URL(input.control);if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.pathname!=='/control'||url.username||url.password||url.search||url.hash)throw Error('isolated Core control required');const proxy=await startTlsProxy({host:'127.0.0.1',port:Number(url.port)},pki);proxies.push(proxy);control=`https://127.0.0.1:${proxy.port}/control`;}
 let loss;const fault_relays=[];if(input.ready_exit===true){
  const loss_report=input.directory+'/ready-loss.json',counts={drop_count:0,handshakes:0};writeFileSync(loss_report,JSON.stringify(counts)+'\n');
  for(const port of [18877,18878]){const proxy=await startRelayProxy(`ws://127.0.0.1:${port}/ws`,'drop_publish',row=>{if(row.event==='dropped_publish')counts.drop_count++;else if(row.event==='welcome')counts.handshakes++;else return;writeFileSync(loss_report,JSON.stringify(counts)+'\n');});proxies.push(proxy);const secure=await startTlsProxy({host:'127.0.0.1',port:Number(new URL(proxy.url).port)},pki);proxies.push(secure);fault_relays.push(`wss://127.0.0.1:${secure.port}/ws`);}
  loss={ready_exit:true,fault_relays,loss_report};
 }
 process.stdout.write(JSON.stringify({...loss,...(control?{control}:{}),frontend:`https://127.0.0.1:${frontend.port}`,relays,chains,ca:pki.ca})+'\n');
 let closing=false;const close=async()=>{if(closing)return;closing=true;for(const proxy of proxies)await proxy.close();process.exit(0);};process.on('SIGTERM',close);process.on('SIGINT',close);
}catch(error){for(const proxy of proxies)await proxy.close();throw error;}

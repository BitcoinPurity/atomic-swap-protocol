import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {get as httpsGet} from 'node:https';
import {WebSocket,WebSocketServer} from 'ws';
import {makeTestPki,startTlsProxy,prepareTestChromeProfile} from '../regtest/browser_tls.mjs';
import {DatabaseSync} from 'node:sqlite';
import {X509Certificate,createHash} from 'node:crypto';

test('isolated TLS proxy preserves HTTP and WS; CA and hostname verification stay enabled',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'purity-browser-tls-')),pki=makeTestPki(directory),server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end(req.headers.origin??'ok');}),sockets=new WebSocketServer({server,perMessageDeflate:false});
 sockets.on('connection',socket=>socket.on('message',raw=>socket.send(raw.toString())));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const upstream=server.address().port,proxy=await startTlsProxy({host:'127.0.0.1',port:upstream},pki);
 const get=options=>new Promise((resolve,reject)=>httpsGet({hostname:'127.0.0.1',port:proxy.port,path:'/',...options},r=>{let text='';r.on('data',x=>text+=x);r.on('end',()=>resolve(text));}).on('error',reject));
 try{
  await assert.rejects(()=>get({}));await assert.rejects(()=>get({ca:readFileSync(pki.ca),servername:'wrong.test'}));assert.equal(await get({ca:readFileSync(pki.ca),servername:'localhost',headers:{Origin:'https://static.test'}}),'https://static.test');
  const socket=new WebSocket(`wss://127.0.0.1:${proxy.port}/ws`,{ca:readFileSync(pki.ca),perMessageDeflate:false});
  await new Promise((resolve,reject)=>{socket.once('error',reject);socket.once('open',()=>socket.send('signed bytes'));socket.once('message',x=>{try{assert.equal(x.toString(),'signed bytes');assert.equal(socket.extensions,'');socket.close();resolve();}catch(e){reject(e);}});});
  assert.equal(statSync(pki.key).mode&0o777,0o600);assert.equal(statSync(pki.ca_key).mode&0o777,0o600);
 }finally{await proxy.close();for(const c of sockets.clients)c.terminate();await new Promise(r=>sockets.close(r));await new Promise(r=>server.close(r));}
});

test('TLS fixtures reject non-loopback upstream and do not overwrite an existing PKI',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'purity-browser-tls-')),pki=makeTestPki(directory);assert.throws(()=>makeTestPki(directory));await assert.rejects(()=>startTlsProxy({host:'example.com',port:443},pki));
});

test('explicit CA trust is scoped to a new regular Chrome profile and refuses reuse',()=>{
 const directory=mkdtempSync(join(tmpdir(),'purity-browser-tls-')),pki=makeTestPki(directory),profile=join(directory,'profile');prepareTestChromeProfile(profile,pki.ca);assert.throws(()=>prepareTestChromeProfile(profile,pki.ca));
 const database=new DatabaseSync(join(profile,'Default','ServerCertificate'));
 try{const rows=database.prepare('select * from certificates').all(),der=new X509Certificate(readFileSync(pki.ca)).raw;assert.equal(rows.length,1);assert.equal(rows[0].sha256hash_hex,createHash('sha256').update(der).digest('hex'));assert.deepEqual(Buffer.from(rows[0].der_cert),der);assert.equal(Buffer.from(rows[0].trust_settings).toString('hex'),'0a020803');assert.equal(database.prepare("select value from meta where key='version'").get().value,'1');}finally{database.close();}
});

function coreTlsCapture(security,{tls=true}={}){
 const source=readFileSync(new URL('../regtest/browser_wallet_funding.spec.mjs',import.meta.url),'utf8'),body=source.match(/const captureTls=async\(\)=>\{([\s\S]*?)\n \};/);
 assert.ok(body);const AsyncFunction=(async()=>{}).constructor,capture=new AsyncFunction('fixture','pages','probeOfficialTlsDenial','readTlsNetwork','testInfo',body[1]),attachments=[],probes=[],networkReads=[];
 const fixture={tls:tls?{frontend:'https://127.0.0.1:18443',chains:['https://127.0.0.1:19001/v1/query','https://127.0.0.1:19002/v1/query'],relays:['wss://127.0.0.1:19003/ws','wss://127.0.0.1:19004/ws'],control:'https://127.0.0.1:19005/control'}:undefined},pages=Object.fromEntries(['maker','taker'].map(party=>[party,{party,context:()=>({tlsSecurity:security[party]}),evaluate:async()=>true}]));
 return {attachments,probes,networkReads,start:()=>capture(fixture,pages,async page=>{probes.push(page.party);},async page=>{networkReads.push(page.party);return {party:page.party};},{attach:async(name,value)=>{attachments.push({name,body:JSON.parse(value.body),contentType:value.contentType});}})};
}

const tlsIdentity={issuer:'Purity isolated browser test CA',subjectName:'localhost',protocol:'TLS 1.3'};

test('owned Core TLS capture resolves both response security promises before serializing identity',async()=>{
 const capture=coreTlsCapture({maker:Promise.resolve({...tlsIdentity}),taker:Promise.resolve({...tlsIdentity})});await capture.start();
 assert.equal(capture.attachments.length,1);const record=capture.attachments[0];assert.equal(record.name,'owned-wallet-core-tls');assert.equal(record.contentType,'application/json');
 assert.deepEqual(record.body.actors,{maker:{secure_context:true,security:tlsIdentity,network:{party:'maker'}},taker:{secure_context:true,security:tlsIdentity,network:{party:'taker'}}});
 assert.deepEqual(capture.probes,['maker','taker']);assert.deepEqual(capture.networkReads,['maker','taker']);
});

test('owned Core TLS capture waits for each delayed actor and never publishes partial identity',async()=>{
 let releaseMaker,releaseTaker;const maker=new Promise(resolve=>{releaseMaker=resolve;}),taker=new Promise(resolve=>{releaseTaker=resolve;}),capture=coreTlsCapture({maker,taker}),running=capture.start();
 try{
  await new Promise(resolve=>setImmediate(resolve));assert.equal(capture.attachments.length,0);assert.deepEqual(capture.networkReads,[]);
  releaseMaker({...tlsIdentity});await new Promise(resolve=>setImmediate(resolve));assert.equal(capture.attachments.length,0);assert.deepEqual(capture.networkReads,['maker']);
  releaseTaker({...tlsIdentity});await running;assert.deepEqual(capture.attachments[0].body.actors.taker.security,tlsIdentity);
 }finally{releaseMaker({...tlsIdentity});releaseTaker({...tlsIdentity});await running;}
});

test('owned Core TLS capture rejects failed security inspection without publishing evidence',async()=>{
 let reject;const taker=new Promise((_,failure)=>{reject=failure;}),capture=coreTlsCapture({maker:Promise.resolve({...tlsIdentity}),taker}),running=capture.start(),rejected=assert.rejects(running,/TLS inspection failed/);
 await new Promise(resolve=>setImmediate(resolve));reject(Error('TLS inspection failed'));await rejected;assert.equal(capture.attachments.length,0);
});

test('owned Core TLS capture preserves missing security for strict driver rejection',async()=>{
 const capture=coreTlsCapture({maker:Promise.resolve(null),taker:Promise.resolve({...tlsIdentity})});await capture.start();
 assert.equal(capture.attachments[0].body.actors.maker.security,null);assert.deepEqual(capture.attachments[0].body.actors.taker.security,tlsIdentity);
});

test('ordinary HTTP Core capture performs no TLS inspection or publication',async()=>{
 const capture=coreTlsCapture({}, {tls:false});await capture.start();assert.deepEqual(capture.attachments,[]);assert.deepEqual(capture.probes,[]);assert.deepEqual(capture.networkReads,[]);
});

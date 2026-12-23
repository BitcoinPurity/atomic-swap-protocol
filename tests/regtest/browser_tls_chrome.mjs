import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {createServer} from 'node:http';
import {WebSocketServer} from 'ws';
import {chromium} from '@playwright/test';
import {makeTestPki,startTlsProxy,prepareTestChromeProfile} from './browser_tls.mjs';

test('normal Chrome trusts only its isolated profile CA and rejects incorrect TLS identity',async()=>{
 assert.equal(process.env.PURITY_PUBLIC_REGTEST_FIXTURES,'1');
 const directory=mkdtempSync('target/phase7-browser-tls-'),pki=makeTestPki(directory),server=createServer((q,r)=>r.end('isolated TLS')),sockets=new WebSocketServer({server,perMessageDeflate:false});
 sockets.on('connection',socket=>socket.on('message',data=>socket.send(data.toString())));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const proxy=await startTlsProxy({host:'127.0.0.1',port:server.address().port},pki),options={executablePath:process.env.PURITY_CHROMIUM_EXECUTABLE,headless:true,ignoreHTTPSErrors:false,args:['--host-resolver-rules=MAP unrelated.invalid 127.0.0.1']};let context;
 try{
  context=await chromium.launchPersistentContext(directory+'/untrusted',options);let page=await context.newPage();await assert.rejects(()=>page.goto(`https://127.0.0.1:${proxy.port}`),/ERR_CERT_AUTHORITY_INVALID/);await context.close();
  prepareTestChromeProfile(directory+'/trusted',pki.ca);context=await chromium.launchPersistentContext(directory+'/trusted',options);page=await context.newPage();await page.goto(`https://127.0.0.1:${proxy.port}`);assert.equal(await page.locator('body').innerText(),'isolated TLS');
  const echo=await page.evaluate(url=>new Promise((resolve,reject)=>{const socket=new WebSocket(url),timer=setTimeout(()=>{socket.close();reject(Error('WSS timeout'));},5000);socket.onopen=()=>socket.send('signed message bytes');socket.onmessage=e=>{clearTimeout(timer);socket.close();resolve(e.data);};socket.onerror=()=>{clearTimeout(timer);reject(Error('WSS rejected'));};}),`wss://127.0.0.1:${proxy.port}/ws`);assert.equal(echo,'signed message bytes');
  await assert.rejects(()=>page.goto(`https://unrelated.invalid:${proxy.port}`),/ERR_CERT_COMMON_NAME_INVALID/);
  const isolated=await context.browser().newContext({ignoreHTTPSErrors:false});try{const other=await isolated.newPage();await other.goto(`https://127.0.0.1:${proxy.port}`);assert.equal(await other.locator('body').innerText(),'isolated TLS');}finally{await isolated.close();}
 }finally{await context?.close();await proxy.close();for(const socket of sockets.clients)socket.terminate();await new Promise(resolve=>sockets.close(resolve));await new Promise(resolve=>server.close(resolve));}
});

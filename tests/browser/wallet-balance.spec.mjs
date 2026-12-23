import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {branch} from '../helpers/isolation.mjs';
import {branchEnvelope} from '../helpers/isolation-reader.mjs';
import {profileId,hash} from '../helpers/browser-chain.mjs';
for(const electrum of [false,true])test(electrum
 ?'wallet UI reads regtest Electrum balances without requesting blocks'
 :'wallet UI refuses a legacy chain gateway without reading transaction data',async({page})=>{
 const base=[branch('bitcoin',11,102),branch('purity',12,102)],servers=[],endpoints=[],calls=[];let branches=base;
 try{
  for(let i=0;i<2;i++){
   const server=createServer(async(req,res)=>{
    res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');
    res.setHeader('access-control-allow-headers','content-type');
    if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
    let raw='';for await(const c of req)raw+=c;
    const q=JSON.parse(raw), b=branches[i];
    calls.push({i,op:q.op,raw:q.raw,authorization:req.headers.authorization,cookie:req.headers.cookie});
    res.setHeader('content-type','application/json');
    if(electrum&&q.op==='electrum_script_history'){
     const tipHash=hash(b.headers.at(-1));
     if(q.expected_tip_hash!==tipHash){res.writeHead(409);res.end();return;}
     const heights=i===0?[2,3,101,102]:[2,3,102];
     const transactions=heights.flatMap(height=>b.transactions[height-1].map(tx=>({
      txid:hash(tx),height:String(height),block_hash:hash(b.headers[height]),tx_hex:tx,
     })).filter(row=>row.tx_hex.includes(q.script_pubkey)));
     res.end(JSON.stringify({version:'experimental-1',profile:profileId(b.profile),network:'regtest',result:{
      format:'regtest-electrum-script-history-v1',tip:{hash:tipHash,height:String(b.tipHeight),chainwork:'ce'.padStart(64,'0')},
      script_pubkey:q.script_pubkey,from_height:q.from_height,next_height:String(b.tipHeight+1),transactions,
     }}));return;
    }
    if(electrum&&q.op==='electrum_coinbase'){
     const height=Number(q.height),tipHash=hash(b.headers.at(-1));
     if(q.expected_tip_hash!==tipHash){res.writeHead(409);res.end();return;}
     const raw=b.transactions[height-1][0],txid=hash(raw);
     res.end(JSON.stringify({version:'experimental-1',profile:profileId(b.profile),network:'regtest',result:{
      format:'regtest-electrum-coinbase-v1',tip:{hash:tipHash,height:String(b.tipHeight)},transaction:{
       txid,wtxid:txid,tx_hex:raw,location:{status:'confirmed',height:q.height,block_hash:hash(b.headers[height]),
        confirmations:String(b.tipHeight-height+1)}},
     }}));return;
    }
    if(electrum&&q.op==='electrum_outpoint'){
     const tipHash=hash(b.headers.at(-1)),root=b.transactions[0][0],spend=b.transactions[100][1];
     if(i!==0||q.expected_tip_hash!==tipHash||q.txid!==hash(root)||q.vout!=='0'||!root.includes(q.script_pubkey)){
      res.writeHead(409);res.end();return;
     }
     const record=(raw,height)=>({txid:hash(raw),wtxid:hash(raw),tx_hex:raw,location:{status:'confirmed',
      height:String(height),block_hash:hash(b.headers[height]),confirmations:String(b.tipHeight-height+1)}});
     res.end(JSON.stringify({version:'experimental-1',profile:profileId(b.profile),network:'regtest',result:{
      format:'regtest-electrum-outpoint-v1',tip:{hash:tipHash,height:String(b.tipHeight)},
      txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,available:false,funding:record(root,1),spender:record(spend,101),
     }}));return;
    }
    if(electrum&&q.op!=='tip'){res.writeHead(400);res.end();return;}
    const response=branchEnvelope(b)(q);
    if(electrum)response.result.source='electrum';
    res.end(JSON.stringify(response));
   });
   await new Promise(r=>server.listen(0,'127.0.0.1',r));servers.push(server);
   endpoints.push(`http://127.0.0.1:${server.address().port}/query`);
  }
  await page.clock.install();await loadTradingPage(page);await page.getByLabel('Relay URLs (one per line)').fill('wss://relay-a.example/ws\nwss://relay-b.example/ws');await page.getByLabel('Bitcoin Core chain data URL').fill(endpoints[0]);await page.getByLabel('Bitcoin Purity chain data URL').fill(endpoints[1]);await page.getByLabel('Bitcoin Core chain profile').fill(profileId(base[0].profile));await page.getByLabel('Bitcoin Purity chain profile').fill(profileId(base[1].profile));await page.getByRole('button',{name:'Save public settings'}).click();await page.getByLabel('Wallet unlock key').fill('47'.repeat(32));await page.getByLabel('I have stored the unlock key separately').check();await page.getByRole('button',{name:'Create Local Wallet'}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet unlocked');
  const scripts=await page.evaluate(async()=>{const t=JSON.parse(localStorage.getItem('purity-trading-public-v1')),w=await import('/wasm/purity_wasm.js'),{BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),wallet=await W.open(localStorage.getItem('purity-wallet-selected-v1'),t,new Uint8Array(32).fill(71),w);try{return await wallet.getPublic();}finally{wallet.close();}});
  branches=base.map((b,i)=>branch(i?'purity':'bitcoin',i?12:11,102,i===0,height=>[2,3,102].includes(height)?scripts[i?'purity':'bitcoin'].script_pubkey:undefined,undefined,i===0?scripts.bitcoin.script_pubkey:undefined));
  for(let i=0;i<2;i++)expect(profileId(branches[i].profile)).toBe(profileId(base[i].profile));
  await page.getByLabel('Bitcoin Core Local Chain Configuration JSON').fill(JSON.stringify(base[0].profile));await page.getByLabel('Bitcoin Purity Local Chain Configuration JSON').fill(JSON.stringify(base[1].profile));await page.getByRole('button',{name:'Verification of balance and source'}).click();
  if(!electrum){
   await expect(page.locator('#wallet-balance-status')).toContainText('Balance or source verification failed',{timeout:15000});
   await expect(page.locator('#wallet-balance-bitcoin')).toBeEmpty();
   await expect(page.locator('#wallet-balance-purity')).toBeEmpty();
   expect(calls.length).toBeGreaterThan(0);
   expect(calls.every(c=>c.op==='tip'&&!c.raw&&!c.authorization&&!c.cookie)).toBe(true);
   return;
  }
  await expect(page.locator('#wallet-balance-status')).toContainText('Read confirmed balances for both chains from Electrum',{timeout:15000});
  await expect(page.locator('#wallet-balance-bitcoin')).toContainText('19999999000');
  await expect(page.locator('#wallet-balance-bitcoin')).toContainText('Unresolved source: 4999999000');
  await expect(page.locator('#wallet-balance-purity')).toContainText('Immature coinbase: 5000000000');
  await expect(page.locator('#wallet-balance-bitcoin')).toContainText('Isolated mature candidates: 10000000000');
  expect(calls.filter(c=>c.op==='electrum_coinbase')).toHaveLength(8);
  expect(calls.filter(c=>c.op!=='electrum_coinbase').map(c=>c.op).sort()).toEqual(['electrum_script_history','electrum_script_history',...Array(6).fill('tip')]);
  await page.getByLabel('Segregation source path JSON').fill(JSON.stringify({bitcoin:[{root_height:'1',root_vout:'0',outpoint_txid:hash(branches[0].transactions[100][1]),outpoint_vout:'0',steps:[{txid:hash(branches[0].transactions[100][1]),height:'101',next_output_vout:'0'}]}],purity:[]}));
  await page.getByRole('button',{name:'Verification of balance and source'}).click();
  await expect(page.locator('#wallet-balance-bitcoin')).toContainText('Isolated mature candidates: 14999999000',{timeout:15000});
  await expect(page.locator('#wallet-balance-bitcoin')).toContainText('Unresolved source: 0');
  expect(calls.filter(c=>c.op==='electrum_outpoint')).toHaveLength(1);
  expect(calls.some(c=>c.op==='block'||c.op==='header')).toBe(false);
  await page.clock.fastForward(31000);await expect(page.locator('#wallet-balance-bitcoin')).toBeEmpty();await expect(page.locator('#wallet-balance-status')).toContainText('Balance proof expired');
  await page.getByRole('button',{name:'Lock wallet'}).click();await expect(page.locator('#wallet-balance-bitcoin')).toBeEmpty();await expect(page.getByRole('button',{name:'Verification of balance and source'})).toBeDisabled();expect(calls.every(q=>!q.raw&&!q.authorization&&!q.cookie&&!['broadcast','funding_preflight'].includes(q.op))).toBe(true);
 }finally{for(const s of servers)await new Promise(r=>s.close(r));}
});

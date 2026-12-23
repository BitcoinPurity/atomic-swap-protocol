import {expect,test as base} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {fixtureTransactions,indexedSignetScript} from '../helpers/signet-indexed-fixture.mjs';
import {checkpointHeaderWindow} from '../helpers/signet-evidence-fixture.mjs';

const fixture=name=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+name+'.json',import.meta.url),'utf8'));
const activation=fixture('signet-activation-coinbases');
const successors=fixture('signet-header-successors');
const bitcoinBlock=readFileSync(new URL('../fixtures/bitcoin-signet-327022.bin',import.meta.url)).toString('hex');
const purityBlock=readFileSync(new URL('../fixtures/purity-signet-327022.bin',import.meta.url)).toString('hex');
const puritySuccessor=readFileSync(new URL('../fixtures/purity-signet-327023.bin',import.meta.url)).toString('hex');
const fundingTxid='1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5';
const fundingWtxid='4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8';
const fundingScript='0014c84acadd8fd3ff61729e832e30e8515589a05eec';
const chains=['bitcoin','purity'];
const publicMempool={
  bitcoin:'https://mempool.space/signet/api',
  purity:'https://mempool.bitcoinpurity.org/signet/api',
};
const publicElectrum={
  bitcoin:'ssl://node202.fra.mempool.space:60602',
  purity:'ssl://electrum.bitcoinpurity.org:60002',
};

for (const previous of [false,true]) base(previous
  ?'a saved public Mempool preset migrates to the selected Electrum pair'
  :'a new Signet workbench uses the selected Electrum pair without saving connection settings',async({page})=>{
  const saved={version:'1',network:'signet',bitcoin_endpoints:[publicMempool.bitcoin],
    purity_endpoints:[publicMempool.purity],max_tip_age_seconds:'3600'};
  if(previous) await page.addInitScript(settings=>localStorage.setItem('purity-signet-observation-v1',JSON.stringify(settings)),saved);
  const requests=[];
  await page.route('**/electrum/signet/**',route=>{
    requests.push(route.request().url());
    return route.fulfill({json:{bitcoin:332001,purity:331999}});
  });
  await loadTradingPage(page);
  await page.getByText('Public Signet chain monitoring',{exact:true}).click();
  for(const chain of chains)await expect(page.locator('#signet-'+chain+'-endpoints')).toHaveValue(publicElectrum[chain]);
  if(previous) await expect(page.locator('#signet-max-tip-age')).toHaveValue('3600');
  expect(requests).toEqual([]);
  await page.locator('#signet-observation-verify').click();
  await expect(page.locator('#signet-observation-status')).toContainText('Both Signet chain tips are ready.');
  expect(requests.map(url=>new URL(url).pathname)).toEqual(['/electrum/signet/tips']);
});

base('a stored legacy custom Signet source migrates to the selected services without contacting the old endpoint',async({page})=>{
  const saved={version:'1',network:'signet',bitcoin_endpoints:['https://legacy-bitcoin.example/query'],
    purity_endpoints:['https://legacy-purity.example/query'],max_tip_age_seconds:'3600'};
  await page.addInitScript(settings=>localStorage.setItem('purity-signet-observation-v1',JSON.stringify(settings)),saved);
  const requests=[];
  await page.route(/legacy-(bitcoin|purity)\.example/,route=>{
    requests.push(route.request().url());
    return route.abort();
  });
  await page.route('**/electrum/signet/**',route=>{
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({json:{bitcoin:332001,purity:331999}});
  });
  await loadTradingPage(page);
  await page.getByText('Public Signet chain monitoring',{exact:true}).click();
  for(const chain of chains)await expect(page.locator('#signet-'+chain+'-endpoints')).toHaveValue(publicElectrum[chain]);
  await expect(page.locator('#signet-max-tip-age')).toHaveValue('3600');
  await page.locator('#signet-observation-verify').click();
  await expect(page.locator('#signet-observation-status')).toContainText('Both Signet chain tips are ready.');
  expect(requests).toEqual(['/electrum/signet/tips']);
});

base('the Signet SDK refuses retired public Mempool sources without network reads',async({page})=>{
  const requests=[];
  await page.route(/mempool\.(space|bitcoinpurity\.org)/, route=>{
    requests.push(route.request().url());
    return route.abort();
  });
  await loadTradingPage(page);
  const failures=await page.evaluate(async endpoints=>{
    const {BrowserSignetReader}=await import('/dist/signet-reader.js');
    return Object.entries(endpoints).map(([chain,endpoint])=>{
      try {new BrowserSignetReader({chain,endpoints:[endpoint],max_tip_age_seconds:'7200'},{});}
      catch(error){return error.message;}
      return null;
    });
  },publicMempool);
  expect(failures).toEqual(Array(2).fill('Signet requires the selected Electrum service'));
  expect(requests).toEqual([]);
});

for (const role of ['maker','taker']) base(`Signet demo ${role} prepares both chains automatically without changing the workbench settings`,async({page})=>{
  const calls = [];
  let blocked = role === 'taker';
  const saved = {version:'1', network:'signet', bitcoin_endpoints:['https://bitcoin.example/query'],
    purity_endpoints:['https://purity.example/query'], max_tip_age_seconds:'3600'};
  await page.addInitScript(settings => {
    Date.now = () => 1792402000000;
    localStorage.setItem('purity-signet-observation-v1',JSON.stringify(settings));
  },saved);
  await page.route('**/electrum/signet/**', route => {
    calls.push({path:new URL(route.request().url()).pathname, method:route.request().method()});
    if (blocked) return route.fulfill({status:502});
    return route.fulfill({json:{bitcoin:327022,purity:327022}});
  });
  await page.goto('/trading.html?demo='+role);
  const status = page.locator('#signet-demo-chain-status');
  const retry = page.getByRole('button',{name:'Retry connection',exact:true});
  await expect(page.locator('#signet-observation-panel')).toBeHidden();
  if (blocked) {
    await expect(status).toContainText('Could not connect to both chains');
    await expect(retry).toBeVisible();
    blocked = false;
    await retry.click();
  }
  await expect(status).toHaveText('Both chain connections are ready');
  await expect(retry).toBeHidden();
  expect(calls).toEqual(Array.from({length:role === 'maker' ? 1 : 3}, () => ({path:'/electrum/signet/tips',method:'GET'})));
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('purity-signet-observation-v1')))).toEqual(saved);
});

const test=base.extend({signet:async({page},use)=>{
  const calls=[], electrumCalls=[];
  let pending,indexedFunding,indexedHistory,wrong=false,damaged=false,badHint=false,shallowPair=false;
  await page.route('https://replacement-signet.example/**',route=>{
    calls.push(route.request().url());
    return route.abort();
  });
  await page.route('**/electrum/signet/**',async route=>{
    const request=route.request(), path=new URL(request.url()).pathname;
    const query=request.method()==='POST'?request.postDataJSON():null;
    electrumCalls.push({path,query});
    if(pending)await pending.promise;
    if(path==='/electrum/signet/tips'){
      return wrong?route.fulfill({status:502}):route.fulfill({json:{bitcoin:327022,purity:327022}});
    }
    const chain=query?.chain, start=activation[chain];
    if(!start)return route.fulfill({status:400});
    const rows=[start,...successors[chain].successors];
    const tip_height=shallowPair?327024:chain==='purity'?(indexedFunding?.tip_height??indexedHistory?.tip_height??327022):327022;
    const tip_hash=rows[tip_height-327022].block_hash,common={chain,activation_block_hash:start.block_hash,tip_hash,tip_height};
    if(path==='/electrum/signet/window'){
      if(wrong&&chain==='purity')return route.fulfill({status:502});
      return route.fulfill({json:{...common,
        headers_hex:[...checkpointHeaderWindow,...rows.slice(0,tip_height-327021).map(row=>row.header_hex)].slice(-12).join('')}});
    }
    if(path==='/electrum/signet/headers'){
      if(wrong&&chain==='purity')return route.fulfill({status:502});
      return route.fulfill({json:{...common,headers_start:327022,
        headers_hex:query.known_tip===tip_hash?null:rows.slice(0,tip_height-327021).map(row=>row.header_hex).join('')}});
    }
    if(path==='/electrum/signet/history'){
      if(damaged)return route.fulfill({status:502});
      if(indexedHistory&&chain===indexedHistory.chain&&query.scripthash===indexedHistory.scripthash&&query.height===indexedHistory.height)
        return route.fulfill({json:indexedHistory});
      return route.fulfill({json:{...common,scripthash:query.scripthash,height:query.height,transactions:[]}});
    }
    if(path==='/electrum/signet/transaction'&&indexedFunding&&chain==='purity'&&query.height===327022&&query.txid===fundingTxid)
      return route.fulfill({json:{...common,...indexedFunding,height:327022,txid:fundingTxid,position:1}});
    if(path==='/electrum/signet/raw'&&indexedFunding&&query.txid===fundingTxid)
      return route.fulfill({json:{...common,txid:fundingTxid,tx_hex:indexedFunding.tx_hex}});
    if((path==='/electrum/signet/position'||path==='/electrum/signet/status')&&indexedFunding&&query.txid===fundingTxid)
      return route.fulfill({json:{...common,txid:badHint?'00'.repeat(32):fundingTxid,scripthash:query.scripthash,
        height:327022,block_hash:start.block_hash,mempool:false,
        ...(path.endsWith('/status')?{available:true,vout:query.vout}:{})}});
    return route.fulfill({status:400});
  });
  try{
    await page.clock.setFixedTime(new Date(1792404000*1000));
    const ui=await setup(page);
    await use({...ui,calls,electrumCalls,breakPurity:()=>{wrong=true;},damageBlock:()=>{damaged=true;},damageHint:()=>{badHint=true;},
      useShallowPair:()=>{shallowPair=true;},
      useIndexedScan(){
        const proofs=[activation.purity,successors.purity.successors[0]].map(({block_hash,...proof})=>proof);
        indexedHistory=indexedSignetScript({chain:'purity',proofs,script:fundingScript,startHeight:'327022',
          blocks:{327022:purityBlock,327023:puritySuccessor}});
      },
      useIndexedFunding(tip_height,badPlacement=false){
        const {block_hash}=activation.purity;
        const tx=fixtureTransactions(purityBlock,327022).find(row=>row.txid===fundingTxid&&row.wtxid===fundingWtxid);
        indexedFunding={tip_height,tip_hash:successors.purity.successors[tip_height-327023].block_hash,
          block_hash:badPlacement?'00'.repeat(32):block_hash,tx_hex:tx.tx_hex};
      },hold(){
      let release;
      const promise=new Promise(resolve=>{release=resolve;});
      pending={promise,release};
      return ()=>{pending=undefined;release();};
    }});
  }finally{
    pending?.release();
  }
}});

async function setup(page){
  await loadTradingPage(page);
  const open=()=>page.getByText('Public Signet chain monitoring',{exact:true}).click();
  await open();
  const inputs={bitcoin:page.getByLabel('Bitcoin Core Signet endpoints (one per line)'),purity:page.getByLabel('Bitcoin Purity Signet endpoints (one per line)')};
  const status=page.getByRole('status',{name:'Signet observation status'});
  const verify=page.getByRole('button',{name:'Verify both Signet chain tips',exact:true});
  await expect(verify).toBeEnabled();
  return {open,inputs,status,verify};
}

test('public Signet settings persist and dual verification stays separate from the wallet',async({page,signet:ui})=>{
  expect(ui.calls).toHaveLength(0);
  const previous=await page.evaluate(()=>localStorage.getItem('purity-trading-public-v1'));
  await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
  await page.reload();
  await ui.open();
  for(const chain of chains)await expect(ui.inputs[chain]).toHaveValue(publicElectrum[chain]);
  expect(ui.calls).toHaveLength(0);
  await ui.verify.focus();
  await page.keyboard.press('Enter');
  await expect(ui.status).toContainText('Both Signet chain tips are ready.');
  for(const chain of chains){
    await expect(page.locator('#signet-'+chain+'-tip')).toHaveText('Height 327022');
  }
  expect(ui.electrumCalls).toEqual([{path:'/electrum/signet/tips',query:null}]);
  await expect(page.locator('#wallet-watch-start')).toBeDisabled();
  await expect(page.locator('#funding-prepare')).toBeDisabled();
  expect(await page.evaluate(()=>localStorage.getItem('purity-trading-public-v1'))).toBe(previous);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('purity-signet-observation-v1')))).toEqual({
    version:'1',network:'signet',bitcoin_endpoints:[publicElectrum.bitcoin],purity_endpoints:[publicElectrum.purity],max_tip_age_seconds:'7200',
  });
  await page.setViewportSize({width:375,height:812});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('public Electrum preset saves both sources, cancels the prior read, and only waits for chain tips',async({page,signet:ui})=>{
  const preset=page.getByRole('button',{name:'Use Electrum for both chains',exact:true});
  await expect(preset).toBeVisible();
  await page.getByLabel('Maximum chain tip MTP age (seconds)',{exact:true}).fill('9000');
  await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
  const release=ui.hold();
  try{
    await ui.verify.click();
    await expect.poll(()=>ui.electrumCalls.length).toBe(1);
    await preset.focus();
    await page.keyboard.press('Enter');
    await expect(ui.status).toContainText('Saved Electrum endpoints for both chains');
    await expect(ui.verify).toBeEnabled();
    for(const chain of chains){
      await expect(ui.inputs[chain]).toHaveValue(publicElectrum[chain]);
      await expect(page.locator('#signet-'+chain+'-tip')).toBeEmpty();
    }
  }finally{release();}
  expect(ui.electrumCalls).toEqual([{path:'/electrum/signet/tips',query:null}]);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('purity-signet-observation-v1')))).toEqual({
    version:'1',network:'signet',bitcoin_endpoints:[publicElectrum.bitcoin],purity_endpoints:[publicElectrum.purity],max_tip_age_seconds:'9000',
  });
  await page.reload();
  await ui.open();
  for(const chain of chains)await expect(ui.inputs[chain]).toHaveValue(publicElectrum[chain]);
  await expect(ui.verify).toBeEnabled();
  expect(ui.electrumCalls).toHaveLength(1);
  await ui.verify.click();
  await expect(ui.status).toContainText('Both Signet chain tips are ready.');
  for(const chain of chains){
    await expect(page.locator('#signet-'+chain+'-tip')).toHaveText('Height 327022');
  }
  expect(ui.electrumCalls).toEqual(Array.from({length:2},()=>({path:'/electrum/signet/tips',query:null})));
  expect(ui.calls).toHaveLength(0);
});

test('a Signet snapshot reads the exact confirmed transaction from Electrum without fetching its block',async({page,signet:ui})=>{
  ui.useIndexedFunding(327024);
  const read=()=>page.evaluate(async()=>{
    const [{BrowserSignetReader},wasm]=await Promise.all([
      import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const reader=new BrowserSignetReader({chain:'purity',max_tip_age_seconds:'7200'},wasm);
    try{
      const tip=await reader.getVerifiedSnapshot();
      const transaction=await reader.getVerifiedTransaction(tip,'327022',
        '1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5',
        '4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8');
      return {height:transaction.height,tip:transaction.tip_hash,raw:transaction.tx_hex,authorized:transaction.funds_authorized};
    }finally{reader.close();}
  });
  const proof=await read();
  expect(proof).toMatchObject({height:'327022',tip:successors.purity.successors[1].block_hash,authorized:false});
  expect(purityBlock).toContain(proof.raw);
  ui.useIndexedFunding(327024,true);
  await expect(read()).rejects.toThrow('Electrum block position differs from the selected tip');
  expect(ui.calls).toHaveLength(0);
  expect(ui.electrumCalls.filter(call=>call.path==='/electrum/signet/transaction')).toHaveLength(2);
});

test('Signet script discovery observes a cross-block spend through the Electrum index',async({page,signet:ui})=>{
  ui.useIndexedScan();
  ui.useIndexedFunding(327023);
  const script=fundingScript;
  const result=await page.evaluate(async script=>{
    const [{BrowserSignetReader},wasm]=await Promise.all([
      import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const reader=new BrowserSignetReader({chain:'purity',max_tip_age_seconds:'7200'},wasm);
    try{
      const tip=await reader.getVerifiedSnapshot();
      const scan=await reader.discoverConfirmedScript(tip,script,'327022');
      const match=scan.matches.find(row=>row.txid==='1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5'&&row.vout==='15');
      const proof=await reader.getVerifiedTransaction(tip,match.creation_height,match.txid,match.wtxid);
      return {scan,proof};
    }finally{reader.close();}
  },script);
  const tip_hash=successors.purity.successors[0].block_hash;
  expect(result.scan).toMatchObject({tip_hash,tip_height:'327023',funds_authorized:false,utxo_status:'unknown'});
  expect(result.scan.matches).toContainEqual(expect.objectContaining({
    txid:'1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5',
    vout:'15',chain_status:'spent',creation_height:'327022',
    spend:expect.objectContaining({height:'327023',txid:'61b6fa1a909f1b9aff4673693abebd51ef10faccc8d7014da0a77b4b213fe34e'}),
  }));
  expect(result.proof).toMatchObject({tip_hash,tip_height:'327023',height:'327022',block_hash:activation.purity.block_hash,
    txid:'1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5',
    wtxid:'4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8',funds_authorized:false});
  expect(result.proof.tx_hex).toMatch(/^[0-9a-f]+$/);
  expect(purityBlock).toContain(result.proof.tx_hex);
  expect(ui.calls).toHaveLength(0);
  expect(ui.electrumCalls.filter(call=>call.path==='/electrum/signet/history')).toHaveLength(1);
  expect(JSON.stringify(ui.electrumCalls)).not.toContain(script);
  expect(JSON.stringify(ui.calls)).not.toContain(result.proof.txid);
});

test('Signet wallet derives both local scripts and observes them only on their verified branches',async({page,signet:ui})=>{
  const view=await page.evaluate(async chains=>{
    const [{BrowserSignetReader},{deriveSignetWalletPublic,observeSignetWallet},wasm]=await Promise.all([
      import('/dist/signet-reader.js'),import('/dist/signet-wallet.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const seed=new Uint8Array(32).fill(17);
    const wallet=deriveSignetWalletPublic(seed,wasm);
    seed.fill(0);
    const readers=Object.fromEntries(chains.map(chain=>[chain,
      new BrowserSignetReader({chain,max_tip_age_seconds:'7200'},wasm)]));
    try{
      const observed=await observeSignetWallet(wallet,readers,{bitcoin:'327022',purity:'327022'});
      return {wallet,observed};
    }finally{
      for(const reader of Object.values(readers))reader.close();
    }
  },chains);
  expect(view.wallet.bitcoin.pubkey).not.toBe(view.wallet.purity.pubkey);
  expect(ui.electrumCalls.filter(call=>call.path==='/electrum/signet/window').map(call=>call.query.chain).sort()).toEqual(chains);
  expect(ui.electrumCalls.filter(call=>call.path==='/electrum/signet/headers')).toHaveLength(0);
  for(const chain of chains){
    const pin=activation[chain].block_hash;
    expect(view.wallet[chain].activation_block_hash).toBe(pin);
    expect(view.observed[chain]).toMatchObject({chain,tip_hash:pin,script_pubkey:view.wallet[chain].script_pubkey,
      matches:[],utxo_status:'unknown',funds_authorized:false});
    expect(ui.calls).toHaveLength(0);
    expect(ui.electrumCalls.filter(call=>call.path==='/electrum/signet/history'&&call.query.chain===chain)).toHaveLength(1);
    expect(JSON.stringify(ui.electrumCalls)).not.toContain(view.wallet[chain].script_pubkey);
  }
  await expect(page.locator('#funding-prepare')).toBeDisabled();
});

test('cancellation, verification failure and edits clear the displayed pair',async({page,signet:ui})=>{
  const release=ui.hold();
  try{
    await ui.verify.click();
    await expect.poll(()=>ui.electrumCalls.length).toBe(1);
    await page.getByRole('button',{name:'Cancel Signet query',exact:true}).click();
    await expect(ui.status).toContainText('Canceled');
    await expect(ui.verify).toBeEnabled();
  }finally{release();}
  for(const chain of chains)await expect(page.locator('#signet-'+chain+'-tip')).toBeEmpty();
  await ui.verify.click();
  await expect(ui.status).toContainText('Both Signet chain tips are ready.');
  await ui.inputs.purity.fill('https://replacement-signet.example/v1/query');
  await expect(ui.status).toContainText('Save before querying again');
  await expect(ui.verify).toBeDisabled();
  for(const chain of chains)await expect(page.locator('#signet-'+chain+'-tip')).toBeEmpty();
  await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
  await expect(ui.status).toContainText('Use the configured Electrum services for both chains');
  await expect(ui.verify).toBeDisabled();
  await ui.inputs.purity.fill(publicElectrum.purity);
  await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
  await ui.verify.click();
  await expect(ui.status).toContainText('Both Signet chain tips are ready.');
  ui.breakPurity();
  await ui.verify.click();
  await expect(ui.status).toContainText('Could not read Electrum chain tips');
  for(const chain of chains)await expect(page.locator('#signet-'+chain+'-tip')).toBeEmpty();
});

test('Select Electrum without hiding the ordinary refund and redeem panels',async({page,signet:ui})=>{
  await page.getByText('Public Signet wallet',{exact:true}).click();
  await page.evaluate(()=>{
    for(const operation of ['refund','redeem']){
      const input=document.querySelector('#signet-wallet-'+operation+'-endpoint');
      input.value='ssl://electrum.bitcoinpurity.org:60002';
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
  });
  for(const [operation,label] of [['refund','Refund'],['redeem','redemption']]){
    await expect(page.getByRole('heading',{name:'Signet '+label,exact:true})).toBeVisible();
    await expect(page.locator('#signet-wallet-'+operation+'-preflight-id')).toBeHidden();
    await expect(page.locator('#signet-wallet-'+operation+'-endpoint')).toBeHidden();
  }
  expect(ui.calls).toHaveLength(0);
});

test('Signet UI creates a local wallet and scans only on explicit request',async({page,signet:ui})=>{
  await page.getByText('Public Signet wallet',{exact:true}).click();
  const status=page.getByRole('status',{name:'Signet Wallet Status',exact:true});
  const scanStatus=page.getByRole('status',{name:'Signet Wallet Scan Status',exact:true});
  const key=page.getByLabel('Signet Unlock Key',{exact:true});
  const create=page.getByRole('button',{name:'Create Signet Wallet',exact:true});
  const scan=page.getByRole('button',{name:'Scan Signet Wallet',exact:true});
  const lock=page.getByRole('button',{name:'Lock Signet Wallet',exact:true});
  await key.fill('47'.repeat(32));
  await expect(create).toBeDisabled();
  await page.getByLabel('I have stored these Signet keys separately').check();
  await create.press('Enter');
  await expect(status).toContainText('Signet wallet unlocked');
  await expect(key).toHaveValue('');
  await expect(page.locator('#signet-wallet-bitcoin-address')).toHaveText(/^tb1q/);
  await expect(page.locator('#signet-wallet-purity-address')).toHaveText(/^tb1q/);
  expect(ui.electrumCalls).toHaveLength(0);
  const release=ui.hold();
  try{
    await scan.press('Enter');
    await expect.poll(()=>ui.electrumCalls.length).toBe(2);
    await page.getByRole('button',{name:'Stop Signet Wallet Scan',exact:true}).press('Enter');
    await expect(scanStatus).toContainText('stopped');
  }finally{release();}
  await expect(scan).toBeEnabled();
  await scan.press('Enter');
  await expect(scanStatus).toContainText('Double-chain read-only scan complete.');
  for(const chain of chains){
    await expect(page.locator('#signet-wallet-'+chain+'-scan')).toContainText('Matching outputs: 0');
    const history=ui.electrumCalls.filter(call=>call.query?.chain===chain&&call.path==='/electrum/signet/history');
    expect(history).toHaveLength(1);
    expect(history[0].query).toMatchObject({height:327022,scripthash:expect.stringMatching(/^[0-9a-f]{64}$/)});
  }
  expect(ui.calls).toHaveLength(0);
  expect(JSON.stringify(ui.electrumCalls)).not.toContain('47'.repeat(32));
  await expect(page.locator('#funding-prepare')).toBeDisabled();
  await ui.inputs.purity.fill('https://replacement-signet.example/v1/query');
  await expect(page.locator('#signet-wallet-purity-scan')).toBeEmpty();
  await ui.inputs.purity.fill(publicElectrum.purity);
  await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
  const before=ui.electrumCalls.length,finish=ui.hold();
  try{
    await scan.press('Enter');
    await expect.poll(()=>ui.electrumCalls.length).toBe(before+2);
    await lock.press('Enter');
    await expect(status).toContainText('Signet Wallet Locked');
    await expect(key).toBeFocused();
  }finally{finish();}
  await expect(page.locator('#signet-wallet-bitcoin-address')).toBeEmpty();
  await page.setViewportSize({width:375,height:812});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for(const phase of ['tip','history'])test(`Signet wallet displays the failing scan phase ${phase}`,async({page,signet:ui})=>{
  await page.getByText('Public Signet wallet',{exact:true}).click();
  await page.getByLabel('Signet Unlock Key',{exact:true}).fill('47'.repeat(32));
  await page.getByLabel('I have stored these Signet keys separately').check();
  await page.getByRole('button',{name:'Create Signet Wallet',exact:true}).click();
  await expect(page.getByRole('status',{name:'Signet Wallet Status',exact:true})).toContainText('Signet wallet unlocked');
  if(phase==='tip')ui.breakPurity();else ui.damageBlock();
  await page.getByRole('button',{name:'Scan Signet Wallet',exact:true}).click();
  const status=page.getByRole('status',{name:'Signet Wallet Scan Status',exact:true});
  await expect(status).toContainText(phase==='tip'?/Bitcoin Purity Signet chain tip read failed/:/(Bitcoin Core|Bitcoin Purity) Signet script history read failed/);
  for(const chain of chains)await expect(page.locator('#signet-wallet-'+chain+'-scan')).toBeEmpty();
  await expect(page.getByRole('button',{name:'Scan Signet Wallet',exact:true})).toBeEnabled();
});

test('Signet isolation refuses a real shallow pair before reading any full blocks',async({page,signet:ui})=>{
  ui.useShallowPair();
  const result=await page.evaluate(async chains=>{
    const [{BrowserSignetReader},wasm]=await Promise.all([
      import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const readers=Object.fromEntries(chains.map(chain=>[chain,
      new BrowserSignetReader({chain,max_tip_age_seconds:'7200'},wasm)]));
    try{
      const [bitcoin,purity]=await Promise.all([readers.bitcoin.getVerifiedSnapshot(),readers.purity.getVerifiedSnapshot()]);
      const refused=await readers.purity.verifyIsolatedInput(purity,readers.bitcoin,bitcoin,{
        root_height:'327023',root_vout:'0',outpoint_txid:'00'.repeat(32),outpoint_vout:'0',ancestry:[],
      },{intended_min_depth:'1',opposite_min_depth:'1'}).then(()=>'',error=>String(error.message));
      return {refused,bitcoin:bitcoin.tip_hash,purity:purity.tip_hash};
    }finally{readers.bitcoin.close();readers.purity.close();}
  },chains);
  expect(result).toEqual({refused:'insufficient Signet root depth or maturity',
    bitcoin:successors.bitcoin.successors[1].block_hash,purity:successors.purity.successors[1].block_hash});
  expect(ui.electrumCalls.map(call=>call.path)).toEqual(Array(2).fill('/electrum/signet/window'));
});

test('Signet outpoint evidence reports a real confirmed spend and preserves unknown live state',async({page,signet:ui})=>{
  ui.useIndexedScan();
  const view=await page.evaluate(async()=>{
    const [{BrowserSignetReader},wasm]=await Promise.all([
      import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const reader=new BrowserSignetReader({chain:'purity',max_tip_age_seconds:'7200'},wasm);
    try{
      const tip=await reader.getVerifiedSnapshot();
      return await reader.getConfirmedOutpoint(tip,'0014c84acadd8fd3ff61729e832e30e8515589a05eec','327022',
        '1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5','15');
    }finally{reader.close();}
  });
  const tip_hash=successors.purity.successors[0].block_hash;
  expect(view).toMatchObject({network:'signet',chain:'purity',tip_hash,tip_height:'327023',
    output:{vout:'15',chain_status:'spent',spend:{height:'327023'}},
    utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false});
  expect(ui.calls).toHaveLength(0);
  expect(ui.electrumCalls.filter(call=>call.path==='/electrum/signet/history')).toHaveLength(1);
});

test('Signet outpoint status uses the elected service and rejects a mismatched outpoint',async({page,signet:ui})=>{
  ui.useIndexedFunding(327023);
  const collect=()=>page.evaluate(async txid=>{
    const [{BrowserSignetReader},wasm]=await Promise.all([
      import('/dist/signet-reader.js'),import('/wasm/purity_wasm.js'),
    ]);
    await wasm.default();
    const reader=new BrowserSignetReader({chain:'purity',max_tip_age_seconds:'7200'},wasm);
    try{
      const tip=await reader.getVerifiedSnapshot();
      return await reader.getOutpointStatusHints(tip,txid,'15');
    }finally{reader.close();}
  },fundingTxid);
  const hints=await collect();
  expect(hints).toHaveLength(1);
  expect(hints[0]).toMatchObject({endpoint:publicElectrum.purity,txid:fundingTxid,vout:'15',mempool_sequence:null,
    spending_txid:null,funds_authorized:false,broadcast_authorized:false,chain_utxo:{amount_sat:'100006052'}});
  expect(ui.electrumCalls.map(call=>call.path)).toEqual([
    '/electrum/signet/window','/electrum/signet/raw','/electrum/signet/status',
  ]);
  ui.damageHint();
  await expect(collect()).rejects.toThrow('invalid Electrum transaction position');
});

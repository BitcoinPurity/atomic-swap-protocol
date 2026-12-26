import {expect,test} from '@playwright/test';
import {createHash} from 'node:crypto';
import {mainnetGateway,mainnetNow} from '../helpers/mainnet-gateway.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

const mainnetPage='/trading.html?network=mainnet',unlockKey='29'.repeat(32),backupKey='2a'.repeat(32);

async function databases(page){
 return page.evaluate(async()=>{
  const found={};
  for(const {name} of (await indexedDB.databases()).filter(({name})=>/-wallet-v1$/.test(name)&&/signet|mainnet/.test(name))){
   const db=await new Promise((resolve,reject)=>{const q=indexedDB.open(name);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
   const keys=store=>new Promise((resolve,reject)=>{const q=db.transaction(store).objectStore(store).getAllKeys();q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
   found[name]={vaults:await keys('vaults'),slots:await keys('funding')};db.close();
  }
  return found;
 });
}

const visible=page=>page.locator('main > *').evaluateAll(nodes=>nodes.filter(node=>node.checkVisibility()).map(node=>node.id));

async function createThroughUI(page){
 await page.locator('#signet-wallet-panel > summary').click();
 await page.locator('#signet-wallet-key').fill(unlockKey);
 await page.locator('#signet-wallet-retained').check();
 await page.locator('#signet-wallet-create').click();
 await expect(page.locator('#signet-wallet-bitcoin-address')).not.toBeEmpty();
}

test('the mainnet page names mainnet, warns about real funds and shows only the public wallet',async({page})=>{
 await loadTradingPage(page);
 await page.getByRole('navigation',{name:'Page navigation'}).getByRole('link',{name:'Mainnet wallet',exact:true}).click();
 await expect(page).toHaveURL(/\/trading\.html\?network=mainnet$/);
 await expect(page).toHaveTitle(/mainnet/);
 await expect(page.locator('header .tag')).toHaveText('BTC1 / BTC · MAINNET');
 await expect(page.getByRole('note',{name:'Mainnet warning'})).toContainText('Mainnet uses real funds.');
 await expect(page.getByRole('note',{name:'Mainnet warning'})).toContainText('Start that server with --mainnet-electrum-bitcoin.');
 await expect(page.getByRole('note',{name:'Mainnet warning'})).toContainText('Purity uses the official service electrum.bitcoinpurity.org unless you set --mainnet-electrum-purity.');
 await expect(page.getByRole('note',{name:'Mainnet warning'})).toContainText('set the minimum added chain work to several blocks');
 expect(await visible(page)).toEqual(['mainnet-notice','signet-observation-panel','signet-wallet-panel']);
 for(const chain of ['bitcoin','purity']){
  await expect(page.locator(`#signet-wallet-${chain}-start`)).toHaveValue('961637');
  await expect(page.locator(`#signet-${chain}-endpoints`)).toHaveValue(`gateway:mainnet-${chain}`);
 }
 await expect(page.locator('#signet-max-tip-age')).toHaveValue('21600');
 await page.locator('#signet-observation-panel > summary').click();
 await createThroughUI(page);
 const leftovers=()=>page.locator('body').evaluate(body=>[body.innerText,...Array.from(body.querySelectorAll('[aria-label],[placeholder]'),node=>node.getAttribute('aria-label')+' '+node.getAttribute('placeholder'))]
  .filter(text=>/\bSignet\b|tb1|test coin|Mainnet is disabled/.test(text)));
 expect(await leftovers()).toEqual([]);
 await expect(page.getByText('Bitcoin Core Mainnet wallet address',{exact:true})).toBeVisible();
 await expect(page.getByRole('status',{name:'Mainnet Wallet Status',exact:true})).toBeVisible();
});

test('the demo and mainnet cannot be combined',async({page})=>{
 await page.goto('/trading.html?demo=maker&network=mainnet');
 await expect(page.getByRole('alert')).toContainText('unavailable on mainnet');
 expect(await visible(page)).toEqual(['mainnet-notice','mainnet-demo-refused']);
 expect(await databases(page)).toEqual({});
 expect(await page.evaluate(async()=>{
  const {useSignetDemoWallets}=await import('/dist/signet-demo-state.js');
  try{useSignetDemoWallets();return false;}catch{return true;}
 })).toBe(true);
});

test('mainnet wallets use bc1 addresses and a separate database, and hide their slot names',async({page,browser})=>{
 await page.goto(mainnetPage);
 await createThroughUI(page);
 for(const chain of ['bitcoin','purity'])await expect(page.locator(`#signet-wallet-${chain}-address`)).toHaveText(/^bc1q[0-9a-z]{38}$/);
 const signed=await page.evaluate(async({unlockKey,backupKey})=>{
  const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
  const bytes=hex=>Uint8Array.from(hex.match(/../g),value=>parseInt(value,16)),[id]=await Wallet.list();
  let wallet=await Wallet.open(id,bytes(unlockKey),wasm);
  const nonces=['a1','a2','a3'].map(value=>value.repeat(32)),draft={side:'SELL',price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:String(Math.floor(Date.now()/1000)+600)};
  const orders=[];
  for(const nonce of nonces)orders.push(await wallet.stageMakerOrder(nonce,'Initiator',draft,request=>request.network==='mainnet'));
  wallet.close();
  wallet=await Wallet.open(id,bytes(unlockKey),wasm);
  const reopened=await Promise.all(nonces.map(nonce=>wallet.getMakerOrder(nonce)));
  const listed=(await wallet.listNegotiations()).length;
  const repeated=await wallet.stageMakerOrder(nonces[0],'Initiator',draft,()=>true).then(()=>false,error=>/already has an ORDER intent/.test(String(error)));
  const backup=await wallet.exportBackup(bytes(backupKey)),packet=await wallet.exportRecoveryBackup(bytes(backupKey));
  wallet.close();
  return {id,nonces,orders,reopened,listed,repeated,backup,packet};
 },{unlockKey,backupKey});
 expect(signed.reopened).toEqual(signed.orders);
 expect(signed.listed).toBe(3);
 expect(signed.repeated).toBe(true);
 const stored=await databases(page);
 expect(Object.keys(stored)).toEqual(['purity-mainnet-wallet-v1']);
 const {vaults,slots}=stored['purity-mainnet-wallet-v1'];
 expect(vaults).toEqual([signed.id]);
 expect(slots.length).toBeGreaterThanOrEqual(3);
 const digests=[signed.nonces,signed.orders.map(({event_json})=>JSON.parse(event_json).event_id)].flat().map(value=>createHash('sha256').update(JSON.stringify([value])).digest('hex'));
 for(const slot of slots){
  expect(slot).toMatch(new RegExp(`^${signed.id}(/[0-9a-f]{160}){2,3}$`));
  for(const digest of digests)expect(slot).not.toContain(digest);
 }

 const clean=await browser.newContext();
 try{
  const target=await clean.newPage();
  await target.goto(mainnetPage);
  const restored=await target.evaluate(async({packet,nonces,backupKey})=>{
   const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
   await wasm.default();wasm.select_public_network('mainnet');
   const wallet=await Wallet.restoreRecoveryBackup(packet,Uint8Array.from(backupKey.match(/../g),value=>parseInt(value,16)),new Uint8Array(32).fill(43),wasm);
   try{return {recovery:wallet.recoveryOnly,orders:await Promise.all(nonces.map(nonce=>wallet.getMakerOrder(nonce)))};}finally{wallet.close();}
  },{...signed,backupKey});
  expect(restored).toEqual({recovery:true,orders:signed.orders});
  const copied=(await databases(target))['purity-mainnet-wallet-v1'].slots;
  expect(copied).toHaveLength(slots.length);
  expect(copied.filter(slot=>slots.includes(slot))).toEqual([]);
 }finally{await clean.close();}

 // The same browser profile keeps the Signet wallet list empty and refuses mainnet files there.
 const signet=await page.context().newPage();
 await loadTradingPage(signet);
 await expect(signet.locator('#signet-wallet-select option')).toHaveCount(1);
 const crossed=await signet.evaluate(async({backup,packet,backupKey})=>{
  const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
  await wasm.default();
  const key=Uint8Array.from(backupKey.match(/../g),value=>parseInt(value,16)),refused=work=>work.then(()=>false,()=>true);
  const results=[await refused(Wallet.restore(backup,key,key,wasm)),await refused(Wallet.restoreRecoveryBackup(packet,key,key,wasm))];
  const wallet=await Wallet.create(key,wasm),own=await wallet.exportBackup(key),ownPacket=await wallet.exportRecoveryBackup(key);wallet.close();
  return {results,own,ownPacket};
 },{...signed,backupKey});
 expect(crossed.results).toEqual([true,true]);
 expect(await page.evaluate(async({own,ownPacket,backupKey})=>{
  const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
  const key=Uint8Array.from(backupKey.match(/../g),value=>parseInt(value,16)),refused=work=>work.then(()=>false,()=>true);
  return [await refused(Wallet.restore(own,key,key,wasm)),await refused(Wallet.restoreRecoveryBackup(ownPacket,key,key,wasm)),(await Wallet.list()).length];
 },{...crossed,backupKey})).toEqual([true,true,1]);
});

test('a mainnet record read ends when the wallet is locked or a stored name is damaged',async({page})=>{
 await page.goto(mainnetPage);
 await createThroughUI(page);
 expect(await page.evaluate(async unlockKey=>{
  const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
  const [id]=await Wallet.list(),records=IDBObjectStore.prototype,{getAll}=records,outcomes=[];
  let sealed;
  const verifier={...wasm,seal_wallet_slot:(names,slot)=>{sealed=wasm.seal_wallet_slot(names,`record/${id}/${'b1'.repeat(32)}`);return wasm.seal_wallet_slot(names,slot);}};
  const open=()=>Wallet.open(id,Uint8Array.from(unlockKey.match(/../g),value=>parseInt(value,16)),verifier);
  const settled=read=>Promise.race([read.then(()=>'finished',()=>'refused'),new Promise(resolve=>setTimeout(resolve,5000,'pending'))]);
  const put=(name,remove)=>new Promise((resolve,reject)=>{
   const q=indexedDB.open('purity-mainnet-wallet-v1');q.onerror=()=>reject(q.error);
   q.onsuccess=()=>{const tx=q.result.transaction('funding','readwrite');if(remove)tx.objectStore('funding').delete(remove);tx.objectStore('funding').put({},name);
    tx.oncomplete=()=>{q.result.close();resolve();};tx.onabort=()=>reject(tx.error);};
  });
  let wallet=await open();
  outcomes.push(await settled(wallet.listFrozenFunding()));
  await put(sealed);
  records.getAll=function(...range){const request=getAll.apply(this,range);if(this.name==='funding')queueMicrotask(()=>wallet.close());return request;};
  outcomes.push(await settled(wallet.listFrozenFunding()));
  records.getAll=getAll;
  wallet=await open();
  await put(sealed.slice(0,-2)+(sealed.endsWith('00')?'11':'00'),sealed);
  outcomes.push(await settled(wallet.listFrozenFunding()));
  wallet.close();
  return outcomes;
 },unlockKey)).toEqual(['finished','refused','refused']);
});

test('mainnet chain tips come only from authenticated headers',async({page})=>{
 const gateway=mainnetGateway();
 await page.route('**/electrum/**',async route=>{
  const request=route.request(),response=await gateway.fetch(new URL(request.url()).pathname,{body:request.postData()});
  await route.fulfill({contentType:'application/json',body:await response.text()});
 });
 await page.goto(mainnetPage);
 await page.clock.setFixedTime(new Date(mainnetNow*1000));
 await page.locator('#signet-observation-panel > summary').click();
 await page.locator('#signet-observation-verify').click();
 // The recorded Bitcoin tip is days older than the recorded Purity tip.
 await expect(page.locator('#signet-observation-status')).toContainText('Could not read Electrum chain tips.');
 await expect(page.locator('#signet-observation-status')).toContainText('raise the maximum chain tip MTP age in the chain monitoring settings');
 for(const chain of ['bitcoin','purity'])await expect(page.locator(`#signet-${chain}-tip`)).toBeEmpty();
 expect(gateway.requests.map(([name,{chain,start}])=>[name,chain,start]).sort()).toEqual([['header-page','bitcoin',961637],['header-page','purity',961637]]);
 expect(await page.evaluate(async()=>{
  const wasm=await import('/wasm/purity_wasm.js');
  return [wasm.selected_public_network(),wasm.mainnet_header_height('bitcoin'),wasm.mainnet_header_height('purity')];
 })).toEqual(['mainnet','961737','961737']);
});

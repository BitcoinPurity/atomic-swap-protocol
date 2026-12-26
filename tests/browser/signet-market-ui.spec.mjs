import {test,expect} from '@playwright/test';
import {expectSignetNarrowText} from '../helpers/signet-narrow-text.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {installSignetFundingUI} from '../helpers/signet-funding-ui.mjs';

test.setTimeout(60000);

test('Signet maker direction and amount have distinct names from the regtest form',async ({page}) => {
 await loadTradingPage(page);
 await page.locator('#signet-wallet-panel > summary').press('Enter');
 const market=page.getByRole('region',{name:'Signet Orders and Consultations',exact:true});
 await expect(market.getByRole('combobox',{name:'Signet Hang One Direction',exact:true})).toHaveId('signet-market-order-side');
 await expect(market.getByRole('textbox',{name:'Number of Signet mount sheets (BTC1)',exact:true})).toHaveId('signet-market-order-amount');
 await expect(page.getByLabel('Direction of the order')).toHaveId('maker-side');
 await expect(page.getByLabel('Number of orders (BTC1)')).toHaveId('maker-amount');
});

const relays='ws://127.0.0.1:18877/ws\nws://127.0.0.1:18878/ws';
const field=(p,n)=>p.locator('#signet-market-'+n);
async function decision(p,title,yes=true){const d=p.getByRole('dialog',{name:title,exact:true});await expect(d).toBeVisible();await expect(d).toContainText('Signet');await d.getByRole('button',{name:yes?'Approve '+title:'Decline',exact:true}).click();await expect(d).toHaveCount(0);}
async function open(p,key='71'.repeat(32)){
 await loadTradingPage(p);await expect(field(p,'panel')).toHaveCount(1,{timeout:1000});
 await p.locator('#signet-wallet-panel').evaluate(n=>n.open=true);
 await p.getByLabel('Signet Unlock Key',{exact:true}).fill(key);await p.getByLabel('I have stored these Signet keys separately',{exact:true}).check();
 await p.getByRole('button',{name:'Create Signet Wallet',exact:true}).click();await expect(p.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked');
 await field(p,'relays').fill(relays);
}

test('Signet order expiry validates an absolute future timestamp beside the field before approval',async({page})=>{
 await open(page);
 await page.clock.setFixedTime(new Date());
 for(const [name,value] of Object.entries({price:'1000',amount:'0.01',minimum:'0.01'}))await field(page,'order-'+name).fill(value);
 const expiry=field(page,'order-expiry'),sign=field(page,'order-sign');
 const now=await page.evaluate(()=>Math.floor(Date.now()/1000));
 for(const value of ['3600',String(now),String(now+86401),'18446744073709551616']){
  await expiry.fill(value);
  await sign.click();
  await expect(expiry).toBeFocused();
  expect(await expiry.evaluate(node=>node.validationMessage)).toContain('Unix timestamp within the next 24 hours');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(field(page,'sessions')).not.toContainText('ORDER');
 }
 await expiry.fill(String(now+3600));
 expect(await expiry.evaluate(node=>node.validationMessage)).toBe('');
 await sign.click();
 await decision(page,'Sign Signet Orders',false);
 await expect(field(page,'sessions')).not.toContainText('ORDER');
});

test('a signed Signet order reveals the separate publication action',async({page})=>{
 await open(page);
 const now=await page.evaluate(()=>Math.floor(Date.now()/1000));
 for(const [name,value] of Object.entries({price:'1000',amount:'0.01',minimum:'0.01',expiry:String(now+3600)}))await field(page,'order-'+name).fill(value);
 await field(page,'order-sign').click();
 await decision(page,'Sign Signet Orders');
 await expect(field(page,'status')).toContainText('Next click Send Current Signet Message');
 await expect(field(page,'status')).toBeFocused();
 await expect(field(page,'send')).toBeEnabled();
 await expect(field(page,'delivery')).not.toContainText('accepted');
 await field(page,'send').click();
 await decision(page,'Issue Signet Orders',false);
 await expect(field(page,'delivery')).not.toContainText('accepted');
 await field(page,'send').click();
 await decision(page,'Issue Signet Orders');
 await expect(field(page,'status')).toContainText('2/2 Relay confirmed receiving');
 await expect(field(page,'status')).toBeFocused();
 await expect(field(page,'delivery')).toContainText('accepted');
});

test('Signet wallets publish and discover an order through one selected relay',async({page,browser})=>{
 const context=await browser.newContext(),peer=await context.newPage();
 try{
  await open(page);await open(peer,'72'.repeat(32));
  for(const p of [page,peer])await field(p,'relays').fill(relays.split('\n')[0]);
  const now=await page.evaluate(()=>Math.floor(Date.now()/1000));
  for(const [name,value] of Object.entries({price:'1000',amount:'0.01',minimum:'0.01',expiry:String(now+3600)}))await field(page,'order-'+name).fill(value);
  await field(page,'order-sign').click();await decision(page,'Sign Signet Orders');
  await field(page,'send').click();await decision(page,'Issue Signet Orders');
  await expect(field(page,'status')).toContainText('1/1 Relay confirmed receiving');
  const orderId=JSON.parse(await field(page,'record').textContent()).record.event_id;
  await field(peer,'discover').click();
  await expect(field(peer,'sources')).toContainText('1/1');
  const order=field(peer,'orders').locator('li').filter({hasText:orderId});
  const choose=order.getByRole('button',{name:'Select this Signet order',exact:true});
  await expect(choose).toHaveCount(1);
  await choose.focus();
  expect(await choose.evaluate(button=>new Promise(resolve=>setTimeout(()=>resolve(document.activeElement===button),1200)))).toBe(true);
  await expect(order).toContainText('1000/1 sat/BTC1');
  await field(peer,'stop').click();
  await field(peer,'relays').fill('ws://remote.example/ws');
  await field(peer,'discover').click();
  await expect(field(peer,'sources')).toContainText('Could not start order discovery');
 }finally{await context.close();}
});

function proposal(side,initiator){
 const anchor=Math.floor(Date.now()/1000)-1,f=signetFundingFixture(true,side,initiator==='taker',anchor),t=f.context.accept.payload.settlement;
 return {order:{side,role:initiator==='maker'?'Initiator':'Participant',price:'100000',amount:'1',minimum:'0.1',expiry:String(anchor+600)},
 take:{fill:'1',expiry:String(anchor+300),constraints:f.context.take.payload.constraints},accept:{expiry:String(anchor+300),reservation:f.context.accept.payload.reservation_deadline,
 first_locktime:t.first.refund_locktime,second_locktime:t.second.refund_locktime,...t.deadlines}};
}
async function fillTake(p,input){
 await field(p,'take-fill').fill(input.fill);await field(p,'take-expiry').fill(input.expiry);
 const c=input.constraints;
 for(const n of ['min_lock_gap','max_lock_gap','latest_first_funding_utc','latest_second_funding_utc','latest_reveal_utc'])await field(p,'take-'+n).fill(c[n]);
 await field(p,'clock_uncertainty_seconds').fill(c.risk.clock_uncertainty_seconds);
 const market=await p.evaluate(async()=>{const w=await import('/wasm/purity_wasm.js');await w.default();return JSON.parse(w.public_signet_market_profile());});
 for(const chain of ['bitcoin','purity']){
  const profile=market.profiles[chain].id,risk=c.risk.chains.find(r=>r.chain_profile===profile),fee=c.fees.find(r=>r.chain_profile===profile);
  for(const [n,v]of Object.entries(risk))if(!['chain_profile','required_observation','require_replacement'].includes(n))await field(p,chain+'-'+n).fill(v);
  await field(p,chain+'-required_observation').selectOption(risk.required_observation);
  await field(p,chain+'-require_replacement').setChecked(risk.require_replacement);
  for(const [n,v]of Object.entries(fee))if(n!=='chain_profile')await field(p,chain+'-'+n).fill(v);
 }
}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet market UI ${side}/${initiator} negotiates through two relays with independent approvals and cold history`,async({page,browser})=>{
 const context=await browser.newContext(),peer=await context.newPage(),input=proposal(side,initiator);
 try{
  await open(page);await open(peer,'72'.repeat(32));
  for(const p of [page,peer]){await field(p,'discover').click();await expect(field(p,'sources')).toContainText('2/2');}
  for(const [n,v]of Object.entries(input.order))if(n==='side'||n==='role')await field(page,'order-'+n).selectOption(v);else await field(page,'order-'+n).fill(v);
  await field(page,'order-sign').click();await decision(page,'Sign Signet Orders',false);await expect(field(page,'sessions')).not.toContainText('ORDER');
  await field(page,'order-sign').click();await decision(page,'Sign Signet Orders');await expect(field(page,'status')).toContainText('signed');
  const parent=await field(page,'sessions').inputValue();expect(parent).toMatch(/^order:[0-9a-f]{64}$/);
  await field(page,'send').click();await decision(page,'Issue Signet Orders',false);await expect(field(page,'delivery')).not.toContainText('accepted');
  await field(page,'send').click();await decision(page,'Issue Signet Orders');await expect(field(page,'delivery')).toContainText('accepted');
  const id=await page.evaluate(async value=>{const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
    const id=document.querySelector('#signet-wallet-select').value,x=await W.open(id,new Uint8Array(32).fill(0x71),w);try{return(await x.getMakerOrder(value.split(':')[1])).event_id;}finally{x.close();}},parent);
  const row=field(peer,'orders').locator('li').filter({hasText:id});await expect(row).toHaveCount(1);await expect(row).toContainText(side);await expect(row).toContainText('100000/1 sat/BTC1');
  await row.getByRole('button',{name:'Select this Signet order',exact:true}).click();
  await expectSignetNarrowText(field(peer,'selection'),id,'selected-order-320.png');
  await fillTake(peer,input.take);
  await field(peer,'take-sign').click();await decision(peer,'Signature Signet TAKE');await expect(field(peer,'status')).toContainText('signed');
  const take=await field(peer,'sessions').inputValue();expect(take).toMatch(/^take:[0-9a-f]{64}$/);
  await field(peer,'send').click();await decision(peer,'Send Signet TAKE');await expect(field(peer,'delivery')).toContainText('accepted');
  await field(page,'receive').click();await expect(field(page,'inbox')).toContainText('TAKE');
  await field(page,'inbox').getByRole('button',{name:'Select this TAKE',exact:true}).click();
  const selectedTake = field(page,'selection');
  await expect(selectedTake).toHaveText(/^Maker Local Selection TAKE [0-9a-f]{64}; Not accepted. $/);
  const takeId = (await selectedTake.textContent()).match(/[0-9a-f]{64}/)[0];
  await expectSignetNarrowText(selectedTake,takeId,'selected-take-320.png');
  for(const [n,v]of Object.entries(input.accept))await field(page,'accept-'+n).fill(v);
  await field(page,'accept-sign').click();await decision(page,'Accept Signet TAKE',false);await expect(field(page,'record')).toContainText('reserved_amount');expect(JSON.parse(JSON.parse(await field(page,'record').textContent()).ledger.ledger_json).reserved_amount).toBe('0');
  await field(page,'accept-sign').click();await decision(page,'Accept Signet TAKE');await expect(field(page,'status')).toContainText('reserved');
  const accept=await field(page,'sessions').inputValue();expect(accept).toMatch(/^accept:[0-9a-f]{64}$/);
  await field(page,'send').click();await decision(page,'Send Signet ACCEPT');await expect(field(page,'delivery')).toContainText('accepted');
  await field(peer,'receive').click();await expect(field(peer,'inbox')).toContainText('ACCEPT');await expect(field(peer,'bind')).toBeEnabled();
  await field(peer,'bind').click();await decision(peer,'Tie Signet ACCEPT');await expect(field(peer,'status')).toContainText('has been bound');
  const original={maker:await field(page,'record').textContent(),taker:await field(peer,'record').textContent()};
  for(const [p,key,session,record]of [[page,'71'.repeat(32),accept,original.maker],[peer,'72'.repeat(32),take,original.taker]]){
   await p.reload();await p.locator('#signet-wallet-panel').evaluate(n=>n.open=true);await p.getByLabel('Signet Unlock Key',{exact:true}).fill(key);
   await p.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).click();await expect(p.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked');
   await field(p,'list').click();await field(p,'sessions').selectOption(session);await field(p,'read').click();await expect(field(p,'record')).toHaveText(record);
   await expect(field(p,'delivery')).toContainText('accepted');
  }
  await registerWatch(page,'71');await registerWatch(peer,'72');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await context.close();}
});

test('Signet market UI cancels signing on edits and locking without retaining a new session',async({page})=>{
 const input=proposal('SELL','maker');await open(page);
 for(const [n,v]of Object.entries(input.order))if(n==='side'||n==='role')await field(page,'order-'+n).selectOption(v);else await field(page,'order-'+n).fill(v);
 await field(page,'order-sign').click();await expect(page.getByRole('dialog',{name:'Sign Signet Orders',exact:true})).toBeVisible();
 await field(page,'order-price').evaluate(n=>{n.value='200000';n.dispatchEvent(new Event('input',{bubbles:true}));});
 await expect(page.getByRole('dialog',{name:'Sign Signet Orders',exact:true})).toHaveCount(0);await expect(field(page,'sessions')).not.toContainText('ORDER');
 await field(page,'order-sign').click();await expect(page.getByRole('dialog',{name:'Sign Signet Orders',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Lock Signet Wallet',exact:true}).evaluate(n=>n.click());await expect(page.getByRole('dialog',{name:'Sign Signet Orders',exact:true})).toHaveCount(0);
 await expect(field(page,'record')).toBeEmpty();await expect(field(page,'order-sign')).toBeDisabled();await expect(field(page,'sessions')).not.toContainText('ORDER');
});

test('Signet market shows why the original swap observation could not be registered',async({page})=>{
 const source=await installSignetFundingUI(page,{ready:false});
 await page.locator('#signet-wallet-panel').evaluate(panel=>panel.open=true);
 await page.locator('#signet-wallet-select').selectOption(source.wallet_id);
 await page.getByLabel('Signet Unlock Key',{exact:true}).fill('2a'.repeat(32));
 await page.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).click();
 await expect(page.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked');
 await field(page,'list').click();
 await field(page,'sessions').selectOption('accept:'+'a2'.repeat(32));
 await field(page,'read').click();
 await page.getByText('Public Signet chain monitoring',{exact:true}).click();
 await page.getByRole('button',{name:'Use Electrum for both chains',exact:true}).click();
 await page.evaluate(async()=>{
  const {BrowserSignetWallet}=await import('/dist/signet-wallet-vault.js');
  BrowserSignetWallet.prototype.installSwapWatch=async()=>{throw Error('Signet negotiation exceeds the portable recovery limit');};
 });
 await field(page,'watch').click();
 await expect(field(page,'status')).toContainText('Signet negotiation exceeds the portable recovery limit');
 await expect(field(page,'status')).toContainText('Read the persistent record and check it');
 await expect(field(page,'read')).toBeEnabled();
 await page.evaluate(async()=>{
  const {BrowserSignetWallet}=await import('/dist/signet-wallet-vault.js');
  BrowserSignetWallet.prototype.installSwapWatch=async()=>{throw 'Signet script witness verification failed';};
 });
 await field(page,'watch').click();
 await expect(field(page,'status')).toContainText('Signet script witness verification failed');
 await expect(field(page,'status')).not.toContainText('chain monitoring settings');
 await page.evaluate(async()=>{
  const {BrowserSignetWallet}=await import('/dist/signet-wallet-vault.js');
  BrowserSignetWallet.prototype.installSwapWatch=async()=>{throw Error('stale Signet tip');};
 });
 await field(page,'watch').click();
 await expect(field(page,'status')).toContainText('raise the maximum chain tip MTP age in the chain monitoring settings');
});

test('Signet market UI reads prepared originals and encrypted recovery without enabling negotiation writes',async({page,browser})=>{
 const input=proposal('SELL','maker');await open(page);
 const prepared=await page.evaluate(async input=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
  const id=document.querySelector('#signet-wallet-select').value,wallet=await W.open(id,new Uint8Array(32).fill(0x71),{...w,sign_signet_maker_order(){throw Error('injected incomplete signature');}});
  const nonce='f1'.repeat(32);
  try{
   const failed=await wallet.stageMakerOrder(nonce,'Initiator',{side:'SELL',price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:input.order.expiry},()=>true).then(()=>false,()=>true);
   const rows=await wallet.listNegotiations();if(!failed||rows.length!==1||rows[0].status!=='prepared')throw Error('prepared not retained');
   return {nonce,packet:await wallet.exportRecoveryBackup(new Uint8Array(32).fill(0x73))};
  }finally{wallet.close();}
 },input);
 await field(page,'list').click();await field(page,'sessions').selectOption('order:'+prepared.nonce);await field(page,'read').click();
 await expect(field(page,'status')).toContainText('signature intent not completed');await expect(field(page,'record')).toContainText('prepared');await expect(field(page,'send')).toBeDisabled();
 const clean=await browser.newContext();
 try{
  const target=await clean.newPage();await loadTradingPage(target);await target.locator('#signet-wallet-panel').evaluate(n=>n.open=true);
  await target.getByLabel('Signet Unlock Key',{exact:true}).fill('74'.repeat(32));await target.getByLabel('Signet Backup Key',{exact:true}).fill('73'.repeat(32));
  await target.getByLabel('I have stored these Signet keys separately',{exact:true}).check();
  await target.locator('#signet-wallet-recovery-file').setInputFiles({name:'recovery.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(prepared.packet))});
  await target.getByRole('button',{name:'Restore Signet transaction log',exact:true}).click();await expect(target.locator('#signet-wallet-status')).toContainText('Signet transaction log restored');
  await field(target,'list').click();await field(target,'sessions').selectOption('order:'+prepared.nonce);await field(target,'read').click();
  await expect(field(target,'record')).toHaveText(await field(page,'record').textContent());
  for(const name of ['order-sign','take-sign','accept-sign','send','receive','bind','watch'])await expect(field(target,name)).toBeDisabled();
  expect(await target.evaluate(()=>Object.keys(localStorage).some(k=>/signet.*(market|session|nonce)/.test(k)))).toBe(false);
 }finally{await clean.close();}
});

test('Signet market UI keeps keyboard decisions and structured risk forms usable on narrow screens',async({page},info)=>{
 const input=proposal('SELL','maker');await open(page);
 for(const [n,v]of Object.entries(input.order))if(n==='side'||n==='role')await field(page,'order-'+n).selectOption(v);else await field(page,'order-'+n).fill(v);
 const sign=field(page,'order-sign');await sign.focus();await sign.press('Enter');
 const dialog=page.getByRole('dialog',{name:'Sign Signet Orders',exact:true});await expect(dialog).toBeVisible();
 await expect(dialog.getByRole('heading',{name:'Sign Signet Orders',exact:true})).toBeFocused();
 await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Decline',exact:true})).toBeFocused();
 await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Approve Sign Signet Orders',exact:true})).toBeFocused();
 await page.keyboard.press('Shift+Tab');await page.keyboard.press('Enter');await expect(dialog).toHaveCount(0);await expect(sign).toBeFocused();
 await sign.press('Enter');await expect(dialog).toBeVisible();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(sign).toBeFocused();
 await sign.press('Enter');await decision(page,'Sign Signet Orders');await field(page,'send').click();await decision(page,'Issue Signet Orders');await expect(field(page,'delivery')).toContainText('accepted');
 await field(page,'discover').click();await expect(field(page,'sources')).toContainText('2/2');await expect(field(page,'orders').locator('li').first()).toBeVisible();
 for(const width of [375,1280]){
  await page.setViewportSize({width,height:900});
  expect(await field(page,'panel').evaluate(n=>n.scrollWidth<=n.clientWidth)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  for(const index of [0,1,2,3,4])await page.locator('#signet-market-panel > fieldset').nth(index).screenshot({path:info.outputPath('market-'+width+'-'+index+'.png')});
 }
 await page.getByRole('button',{name:'Lock Signet Wallet',exact:true}).click();await expect(field(page,'orders')).toBeEmpty();await expect(field(page,'order-price')).toHaveValue('');
});

async function registerWatch(page,hexByte){
 const row=JSON.parse(await field(page,'record').textContent()).record,context=JSON.parse(row.context_json??row.binding.context_json);
 await page.locator('#signet-observation-settings').evaluate(n=>n.closest('details').open=true);
 await page.getByRole('button',{name:'Save Signet monitoring settings',exact:true}).click();
 await page.evaluate(async({context,hexByte})=>{
  const [{BrowserSignetReader:R},{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-reader.js'),import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
  const id=document.querySelector('#signet-wallet-select').value,wallet=await W.open(id,new Uint8Array(32).fill(parseInt(hexByte,16)),w);
  let identity;try{identity=await wallet.getPublic();}finally{wallet.close();}
  const market=JSON.parse(w.public_signet_market_profile()),legs=context.accept.payload.settlement,chains=[legs.first,legs.second].map(leg=>['bitcoin','purity'].find(chain=>market.profiles[chain].id===leg.chain_profile));
  const tips=new WeakMap();window.signetMarketWatchCounts={tips:0,scans:0,rechecks:0};
  R.prototype.getVerifiedSnapshot=async function(signal){signal.throwIfAborted();const chain=chains.shift();if(!chain)throw Error('unexpected extra snapshot');
   const tip={network:'signet',chain,tip_hash:(chain==='bitcoin'?'11':'22').repeat(32),height:'327023',activation_block_hash:identity[chain].activation_block_hash,funds_authorized:false};
   tips.set(this,tip);window.signetMarketWatchCounts.tips++;return tip;
  };
  R.prototype.assertCurrentSnapshot=function(tip){if(tips.get(this)!==tip)throw Error('wrong modeled snapshot');};
  R.prototype.captureScriptEvidence=undefined;
  R.prototype.discoverConfirmedScript=async function(tip,script,start,signal){signal.throwIfAborted();this.assertCurrentSnapshot(tip);window.signetMarketWatchCounts.scans++;
   return {network:'signet',chain:tip.chain,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,outputs:[],funds_authorized:false};
  };
  R.prototype.recheckVerifiedTip=async function(tip,signal){signal.throwIfAborted();this.assertCurrentSnapshot(tip);window.signetMarketWatchCounts.rechecks++;};
 },{context,hexByte});
 await expect(field(page,'watch')).toBeEnabled();await field(page,'watch').click();await expect(field(page,'status')).toContainText('watch registered');
 const proof=await page.evaluate(async hexByte=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
  const id=document.querySelector('#signet-wallet-select').value,wallet=await W.open(id,new Uint8Array(32).fill(parseInt(hexByte,16)),w);
  try{return {counts:window.signetMarketWatchCounts,watches:(await wallet.listSwapWatches()).map(row=>({role:row.ownership.role,party:row.ownership.party,funds:row.funds_authorized,signing:row.signing_authorized,broadcast:row.broadcast_authorized}))};}finally{wallet.close();}
 },hexByte);
 expect(proof.counts).toEqual({tips:2,scans:2,rechecks:2});expect(proof.watches).toHaveLength(1);expect(proof.watches[0]).toMatchObject({funds:false,signing:false,broadcast:false});
}

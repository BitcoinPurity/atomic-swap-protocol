import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';

test.setTimeout(60000);
const endpoints=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];
const field=(p,n)=>p.locator('#signet-market-'+n);
async function decision(p,title,yes=true){const d=p.getByRole('dialog',{name:title,exact:true});await expect(d).toBeVisible();await expect(d).toContainText('Signet');await d.getByRole('button',{name:yes?'Approve '+title:'Decline',exact:true}).click();await expect(d).toHaveCount(0);}
async function open(p){
 await loadTradingPage(p);await expect(field(p,'control-update')).toHaveCount(1,{timeout:1000});
 await p.locator('#signet-wallet-panel').evaluate(n=>n.open=true);
 await p.getByLabel('Signet Unlock Key',{exact:true}).fill('71'.repeat(32));await p.getByLabel('I have stored these Signet keys separately',{exact:true}).check();
 await p.getByRole('button',{name:'Create Signet Wallet',exact:true}).click();await expect(p.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked');await field(p,'relays').fill(endpoints.join('\n'));
}
function proposal(side='SELL',initiator='maker'){
 const anchor=Math.floor(Date.now()/1000)-1,f=signetFundingFixture(true,side,initiator==='taker',anchor),terms=f.context.accept.payload.settlement;
 const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),market=JSON.parse(w.public_signet_market_profile()),constraints=structuredClone(f.context.take.payload.constraints);
 for(const fee of constraints.fees)fee.min_net_amount=fee.chain_profile===market.context.quote_chain_profile?'49000':'49999000';
 return {order:{side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:String(anchor+600)},
 take:{observed_revision:'0',fill_amount:'50000000',expires_at:String(anchor+300),constraints},
 accept:{expires_at:String(anchor+300),reservation_deadline:f.context.accept.payload.reservation_deadline,first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines},expiry:String(anchor+300),initiator};
}
async function seed(p,input,prepared=false){return p.evaluate(async({input,prepared,endpoints})=>{
 const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
 const id=document.querySelector('#signet-wallet-select').value,key=new Uint8Array(32).fill(0x71),maker=await W.open(id,key,w),taker=await W.create(new Uint8Array(32).fill(0x72),w),parent='a1'.repeat(32);
 try{
  const order=await maker.stageMakerOrder(parent,input.initiator==='maker'?'Initiator':'Participant',input.order,()=>true);
  const a=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true),b=await taker.stageTakerTake('b2'.repeat(32),order.event_json,'[]',input.take,()=>true);
  if(prepared==='accept'){const faulty=await W.open(id,key,{...w,sign_signet_accept(){throw Error('injected pending acceptance');}});try{if(!await faulty.stageMakerAccept(parent,'a2'.repeat(32),a.event_json,input.accept,()=>true).then(()=>false,()=>true))throw Error('ACCEPT intent missing');}finally{faulty.close();}}else await maker.stageMakerAccept(parent,'a2'.repeat(32),a.event_json,input.accept,()=>true);await taker.sendTakerTake(a.session_nonce,endpoints,()=>true);await maker.publishMakerOrder(parent,endpoints,()=>true);await taker.sendTakerTake(b.session_nonce,endpoints,()=>true);
  if(prepared===true){
   const faulty=await W.open(id,key,{...w,sign_signet_order_control(){throw Error('injected control signing failure');},sign_signet_reject(){throw Error('injected reject signing failure');}});
   try{
    const results=await Promise.allSettled([faulty.stageMakerControl(parent,'c1'.repeat(32),{message_type:'ORDER_UPDATE',expires_at:input.expiry},()=>true),faulty.stageMakerReject(parent,'c2'.repeat(32),b.event_json,{reason_code:'MAKER_DECLINED',expires_at:input.expiry},()=>true)]);
    if(results.some(r=>r.status!=='rejected'))throw Error('unknown intents not retained');
   }finally{faulty.close();}
  }
  return {parent,maker_id:id,order_id:order.event_id,take_id:b.event_id,accepted_take_id:a.event_id,taker_id:taker.id};
 }finally{maker.close();taker.close();}
 },{input,prepared,endpoints});}
async function readOrder(p,parent){await field(p,'list').click();await field(p,'sessions').selectOption('order:'+parent);await field(p,'read').click();await expect(field(p,'record')).toContainText('reserved_amount');}
async function readAction(p,nonce){await field(p,'actions').selectOption(nonce);await field(p,'action-read').click();await expect(field(p,'action-record')).toContainText(nonce);}
async function restore(p,packet){
 await loadTradingPage(p);await p.locator('#signet-wallet-panel').evaluate(n=>n.open=true);
 await p.getByLabel('Signet Unlock Key',{exact:true}).fill('74'.repeat(32));await p.getByLabel('Signet Backup Key',{exact:true}).fill('73'.repeat(32));await p.getByLabel('I have stored these Signet keys separately',{exact:true}).check();
 await p.locator('#signet-wallet-recovery-file').setInputFiles({name:'recovery.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(packet))});
 await p.getByRole('button',{name:'Restore Signet transaction log',exact:true}).click();await expect(p.locator('#signet-wallet-status')).toContainText('Signet transaction log restored');
}
async function backup(p){return p.evaluate(async()=>{const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();const x=await W.open(document.querySelector('#signet-wallet-select').value,new Uint8Array(32).fill(0x71),w);try{return await x.exportRecoveryBackup(new Uint8Array(32).fill(0x73));}finally{x.close();}});}

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet actions UI ${side}/${initiator} independently signs and transports controls and rejection while preserving reservations and cold recovery`,async({page,browser})=>{
 const input=proposal(side,initiator);await open(page);const source=await seed(page,input);await readOrder(page,source.parent);
 await field(page,'control-expiry').fill(input.expiry);await field(page,'control-update').click();await decision(page,'Sign Signet inventory update',false);await expect(field(page,'actions')).not.toContainText('ORDER_UPDATE');
 await field(page,'control-update').click();await decision(page,'Sign Signet inventory update');await expect(field(page,'status')).toContainText('Signet control signed');await expect(field(page,'action-overview')).toContainText('ORDER_UPDATE');
 await expect(field(page,'inventory')).toContainText('Reserved 50000000');const update=await field(page,'actions').inputValue();
 await field(page,'action-send').click();await decision(page,'Publish Signet Controls',false);await expect(field(page,'action-delivery')).not.toContainText('accepted');
 await field(page,'action-send').click();await decision(page,'Publish Signet Controls');await expect(field(page,'action-delivery')).toContainText('accepted');
 await field(page,'receive').click();const incoming=field(page,'inbox').locator('li').filter({hasText:source.take_id});await incoming.getByRole('button',{name:'Select this TAKE',exact:true}).click();
 await field(page,'reject-expiry').fill(input.expiry);await field(page,'reject-reason').selectOption('MAKER_DECLINED');
 await field(page,'reject-sign').click();await decision(page,'Sign Signet Denied',false);await expect(field(page,'actions')).not.toContainText('REJECT');
 await field(page,'reject-sign').click();await decision(page,'Sign Signet Denied');await expect(field(page,'action-overview')).toContainText('REJECT');const rejected=await field(page,'actions').inputValue();
 await expect(field(page,'inventory')).toContainText('Reserved 50000000');await expect(field(page,'reject-sign')).toBeDisabled();
 for(const [n,v]of Object.entries({expiry:input.accept.expires_at,reservation:input.accept.reservation_deadline,...Object.fromEntries(Object.entries(input.accept).filter(([n])=>!['expires_at','reservation_deadline'].includes(n)))}))await field(page,'accept-'+n).fill(v);
 await expect(field(page,'accept-sign')).toBeDisabled();await expect(field(page,'inbox').locator('li').filter({hasText:source.take_id})).toContainText('Declined');
 await field(page,'action-send').click();await decision(page,'Send Signet Rejected');await expect(field(page,'action-delivery')).toContainText('accepted');
 const inbox=await page.evaluate(async({source,endpoints})=>{const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();const x=await W.open(source.taker_id,new Uint8Array(32).fill(0x72),w);try{for(const relay of endpoints)await x.receiveTakerReplies('b2'.repeat(32),relay);const r=await x.getNegotiationInbox('taker','b2'.repeat(32));return {rejected:r.rejected,count:r.messages.length};}finally{x.close();}},{source,endpoints});expect(inbox).toEqual({rejected:true,count:1});
 await field(page,'discover').click();await expect(field(page,'sources')).toContainText('2/2');await field(page,'control-cancel').click();await decision(page,'Sign Signet Cancel');await expect(field(page,'inventory')).toContainText('Cancelled');await expect(field(page,'inventory')).toContainText('Reserved 50000000');
 const cancelled=await field(page,'actions').inputValue();await expect(field(page,'control-update')).toBeDisabled();await expect(field(page,'control-cancel')).toBeDisabled();await expect(field(page,'accept-sign')).toBeDisabled();
 await field(page,'action-send').click();await decision(page,'Publish Signet Controls');await expect(field(page,'action-delivery')).toContainText('accepted');await expect(field(page,'orders').locator('li').filter({hasText:source.order_id})).toContainText('CANCELLED');
 const original={root:await field(page,'record').textContent(),cancel:await field(page,'action-record').textContent(),delivery:await field(page,'action-delivery').textContent()};
 await field(page,'sessions').selectOption('accept:'+'a2'.repeat(32));await field(page,'read').click();await expect(field(page,'watch')).toBeEnabled();await field(page,'send').click();await decision(page,'Send Signet ACCEPT');await expect(field(page,'delivery')).toContainText('accepted');
 await page.reload();await page.locator('#signet-wallet-panel').evaluate(n=>n.open=true);await page.locator('#signet-wallet-select').selectOption(source.maker_id);await page.getByLabel('Signet Unlock Key',{exact:true}).fill('71'.repeat(32));await page.getByRole('button',{name:'Unlock Signet Wallet',exact:true}).click();await expect(page.locator('#signet-wallet-status')).toContainText('Signet wallet unlocked');
 await readOrder(page,source.parent);await expect(field(page,'record')).toHaveText(original.root);await expect(field(page,'actions').locator('option')).toHaveCount(4);const options=await field(page,'actions').locator('option').allTextContents();expect(options.slice(1).map(s=>s.split(' · ').slice(0,2).join(' · '))).toEqual(['ORDER_UPDATE · Revision 1','CANCEL · Revision 2','REJECT · signed']);await readAction(page,cancelled);await expect(field(page,'action-record')).toHaveText(original.cancel);await expect(field(page,'action-delivery')).toHaveText(original.delivery);
 await readAction(page,rejected);const rejectOriginal=await field(page,'action-record').textContent(),packet=await backup(page),clean=await browser.newContext();
 try{const p=await clean.newPage();await restore(p,packet);await readOrder(p,source.parent);await expect(field(p,'record')).toHaveText(original.root);await readAction(p,rejected);await expect(field(p,'action-record')).toHaveText(rejectOriginal);await expect(field(p,'action-delivery')).toContainText('accepted');for(const name of ['control-update','control-cancel','reject-sign','action-send','accept-sign'])await expect(field(p,name)).toBeDisabled();await readAction(p,update);await expect(field(p,'action-overview')).toContainText('ORDER_UPDATE');}
 finally{await clean.close();}
});

test('Signet actions UI retains prepared control and rejection in cold and recovery history without enabling writes',async({page,browser})=>{
 const input=proposal();await open(page);const source=await seed(page,input,true);await readOrder(page,source.parent);
 await expect(field(page,'inventory')).toContainText('Inventory not signed');await expect(field(page,'inventory')).toContainText('Reserved 50000000');
 for(const nonce of ['c1'.repeat(32),'c2'.repeat(32)]){await readAction(page,nonce);await expect(field(page,'action-overview')).toContainText('prepared');await expect(field(page,'action-overview')).toContainText('manual check');await expect(field(page,'action-send')).toBeDisabled();}
 await field(page,'control-expiry').fill(input.expiry);for(const name of ['control-update','control-cancel','accept-sign'])await expect(field(page,name)).toBeDisabled();
 await field(page,'receive').click();await expect(field(page,'inbox').locator('li').filter({hasText:source.take_id})).toContainText('Refusal to sign incomplete');
 const packet=await backup(page),clean=await browser.newContext();try{const p=await clean.newPage();await restore(p,packet);await readOrder(p,source.parent);for(const nonce of ['c1'.repeat(32),'c2'.repeat(32)]){await readAction(p,nonce);await expect(field(p,'action-overview')).toContainText('prepared');await expect(field(p,'action-send')).toBeDisabled();}await expect(field(p,'control-update')).toBeDisabled();await expect(field(p,'reject-sign')).toBeDisabled();}finally{await clean.close();}
});

test('Signet actions UI cancels approvals on edits selection and lock and keeps keyboard and narrow views usable',async({page},info)=>{
 const input=proposal();await open(page);const source=await seed(page,input);await readOrder(page,source.parent);await field(page,'control-expiry').fill(input.expiry);
 await field(page,'control-reason').selectOption('OTHER');const trigger=field(page,'control-update');await trigger.focus();await trigger.press('Enter');const dialog=page.getByRole('dialog',{name:'Sign Signet inventory update',exact:true});await expect(dialog).toBeVisible();await expect(dialog.getByRole('heading')).toBeFocused();await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Decline',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Approve Sign Signet inventory update',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
 await trigger.click();await expect(dialog).toBeVisible();await field(page,'control-expiry').evaluate(n=>{n.value=String(BigInt(n.value)-1n);n.dispatchEvent(new Event('input',{bubbles:true}));});await expect(dialog).toHaveCount(0);await expect(field(page,'actions')).not.toContainText('ORDER_UPDATE');
 await trigger.click();await decision(page,'Sign Signet inventory update');await expect(field(page,'action-record')).toContainText('ORDER_UPDATE');const original=await field(page,'action-record').textContent();
 for(const width of [375,1280]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await field(page,'action-overview').locator('..').screenshot({path:info.outputPath('actions-'+width+'.png')});}
 await field(page,'action-send').focus();await page.keyboard.press('Enter');await expect(page.getByRole('dialog',{name:'Publish Signet Controls',exact:true})).toBeVisible();await field(page,'actions').evaluate(n=>{n.value='';n.dispatchEvent(new Event('change',{bubbles:true}));});await expect(page.getByRole('dialog',{name:'Publish Signet Controls',exact:true})).toHaveCount(0);await expect(field(page,'action-record')).toBeEmpty();
 await field(page,'receive').click();await field(page,'inbox').locator('li').filter({hasText:source.take_id}).getByRole('button',{name:'Select this TAKE',exact:true}).click();await field(page,'reject-expiry').fill(input.expiry);await field(page,'reject-reason').selectOption('OTHER');await field(page,'reject-sign').click();await expect(page.getByRole('dialog',{name:'Sign Signet Denied',exact:true})).toBeVisible();await page.getByRole('button',{name:'Lock Signet Wallet',exact:true}).evaluate(n=>n.click());await expect(page.getByRole('dialog',{name:'Sign Signet Denied',exact:true})).toHaveCount(0);await expect(field(page,'action-record')).toBeEmpty();await expect(field(page,'actions').locator('option')).toHaveCount(1);await expect(field(page,'inventory')).toBeEmpty();await expect(field(page,'control-update')).toBeDisabled();
 await expect(field(page,'control-expiry')).toHaveValue('');await expect(field(page,'reject-expiry')).toHaveValue('');await expect(field(page,'control-reason')).toHaveValue('USER_CANCEL');await expect(field(page,'reject-reason')).toHaveValue('MAKER_DECLINED');
 expect(original).toContain('ORDER_UPDATE');
});

test('Signet actions UI preserves pending ACCEPT inventory while independently rejecting a different TAKE',async({page})=>{
 const input=proposal();await open(page);const source=await seed(page,input,'accept');await readOrder(page,source.parent);await expect(field(page,'inventory')).toContainText('Inventory not signed');await expect(field(page,'inventory')).toContainText('Reserved 0');
 await field(page,'control-expiry').fill(input.expiry);for(const name of ['control-update','control-cancel','accept-sign'])await expect(field(page,name)).toBeDisabled();
 await field(page,'receive').click();const pending=field(page,'inbox').locator('li').filter({hasText:source.accepted_take_id});await expect(pending).toContainText('Acceptance of signature not completed');await expect(pending.getByRole('button',{name:'Select this TAKE',exact:true})).toBeDisabled();
 await field(page,'inbox').locator('li').filter({hasText:source.take_id}).getByRole('button',{name:'Select this TAKE',exact:true}).click();await field(page,'reject-expiry').fill(input.expiry);await field(page,'reject-sign').click();await decision(page,'Sign Signet Denied');await expect(field(page,'action-record')).toContainText('REJECT');await expect(field(page,'inventory')).toContainText('Inventory not signed');await expect(field(page,'inventory')).toContainText('Reserved 0');await expect(field(page,'control-update')).toBeDisabled();
 const ledger=JSON.parse(await field(page,'record').textContent()).ledger;expect(ledger.pending_accept_nonce).toBe('a2'.repeat(32));expect(ledger.completed_accepts).toBe(0);
});

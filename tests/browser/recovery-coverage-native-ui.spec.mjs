import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
import {provisionMakerAccept} from '../helpers/wallet-accept-browser.mjs';
import {provisionMakerTake} from '../helpers/wallet-maker-inbox.mjs';

async function configure(page,settings){
 await loadTradingPage(page);await page.locator('#trading-relays').fill(settings.relays.join('\n'));for(const name of ['bitcoin-chain','purity-chain','bitcoin-profile','purity-profile'])await page.locator('#'+name).fill(settings[name.replace('-','_')]);await page.getByRole('button',{name:'Save public settings',exact:true}).click();
}
async function reviewWithEffectsProbe(page){
 await page.evaluate(async()=>{
  const {BrowserWalletRecoveryArchive:R}=await import('/dist/local-wallet.js'),methods=['reviewSession','reviewWalletHistory','reviewMarketHistory','reviewTerminalHistory'],originals=Object.fromEntries(methods.map(name=>[name,R.prototype[name]]));window.coverageReviewDone=false;window.coverageReviewCalls=[];for(const name of methods)R.prototype[name]=function(...args){coverageReviewCalls.push(name);return originals[name].apply(this,args).then(value=>{if(name==='reviewTerminalHistory')coverageReviewDone=true;return value;},error=>{coverageReviewDone=true;throw error;});};
  const transaction=IDBDatabase.prototype.transaction,open=IDBFactory.prototype.open,fetcher=fetch,send=WebSocket.prototype.send,lock=navigator.locks.request;window.coverageEffects={writes:0,sessions:0,queries:0,publishes:0,locks:0};navigator.locks.request=()=>{coverageEffects.locks++;throw Error('readonly archive review attempted a writer lock');};
  IDBDatabase.prototype.transaction=function(stores,mode,...args){if(mode!==undefined&&mode!=='readonly'){coverageEffects.writes++;throw Error('readonly archive review attempted a write');}return transaction.call(this,stores,mode,...args);};
  IDBFactory.prototype.open=function(name,...args){if(name==='purity-local-wallet-sessions-v1'){coverageEffects.sessions++;throw Error('archive review opened live sessions');}return open.call(this,name,...args);};
  globalThis.fetch=function(url,init){if(typeof init?.body==='string'){const body=JSON.parse(init.body);if(body.op)coverageEffects.queries++;}return fetcher.call(this,url,init);};
  WebSocket.prototype.send=function(raw){if(JSON.parse(raw)[0]==='EVENT')coverageEffects.publishes++;return send.call(this,raw);};
  window.restoreCoverageProbe=()=>{IDBDatabase.prototype.transaction=transaction;IDBFactory.prototype.open=open;globalThis.fetch=fetcher;WebSocket.prototype.send=send;navigator.locks.request=lock;for(const name of methods)R.prototype[name]=originals[name];};
 });
 try{
  await page.locator('#recovery-review').click();await page.waitForFunction(()=>coverageReviewDone===true);await expect(page.locator('#recovery-status')).toContainText('Market history certified');
  const result=await page.evaluate(()=>({source:JSON.parse(document.getElementById('recovery-source').textContent),market:JSON.parse(document.getElementById('recovery-market').textContent),funds:JSON.parse(document.getElementById('recovery-funds').textContent),terminal:JSON.parse(document.getElementById('recovery-terminal').textContent),summary:document.getElementById('recovery-audit-summary').textContent,effects:{...coverageEffects},review_calls:[...coverageReviewCalls]}));
  expect(result.effects).toEqual({writes:0,sessions:0,queries:0,publishes:0,locks:0});expect(result.review_calls).toEqual(['reviewSession','reviewWalletHistory','reviewMarketHistory','reviewTerminalHistory']);
  const reports=[result.market,result.funds,result.terminal],domain=new Set(reports.flatMap(r=>r.scoped_rows)),verified=new Set(reports.flatMap(r=>r.reviewed_rows));result.remaining=[...domain].filter(key=>!verified.has(key)).sort();
  expect(result.summary).toContain('Additional '+result.remaining.length+' unreviewed entries');
  for(const [field,label]of [['market','Incomplete market records: '],['funds','funding records: '],['terminal','terminal records: ']])expect(result.summary).toContain(label+result[field].unresolved_count);
  for(const r of reports){expect(r.recovery_only).toBe(true);for(const flag of ['records_validated','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])expect(r[flag]).toBe(false);expect(r.archive_id).toBe(result.source.archive_id);expect(r.wallet_id).toBe(result.source.wallet_id);}
  for(const id of ['recovery-migrate','recovery-authorize','recovery-refund-send','recovery-redeem-send'])await expect(page.locator('#'+id)).toBeDisabled();
  return result;
 }finally{await page.evaluate(()=>restoreCoverageProbe());}
}

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const kind of ['parent','child-unknown','pending-inbox'])test(`Native recovery coverage UI ${side}/${initiator}/${kind} keeps selected domains pending knowledge and cold records local`,async({page,browser})=>{
 if(kind==='pending-inbox')await provisionMakerTake(page,side,initiator);else await provisionMakerAccept(page,side,initiator);
 const data=await page.evaluate(async kind=>{
  const t=kind==='pending-inbox'?makerTake:makerAccept,relays=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];await t.maker.publishMakerOrder(t.pub.session_id,relays,{approve:()=>true,clock:()=>t.context.now_utc});if(kind==='pending-inbox'){await t.taker.publishTake(t.taker_pub.session_id,relays,{approve:()=>true,clock:()=>t.context.now_utc});await t.maker.receiveMakerTakes(t.pub.session_id,relays,{clock:()=>t.context.now_utc});}else await t.maker.publishAccept(t.child.session_id,relays,{approve:()=>true,clock:()=>t.context.now_utc});
  const session=kind==='child-unknown'?t.child.session_id:t.pub.session_id,backup=new Uint8Array(32).fill(84),packet=JSON.parse(await t.maker.exportRecoveryArchive(backup)),unknown=kind==='child-unknown'?'future-market/'+t.maker.id+'/'+session+'/opaque':null;
  if(unknown){
   const encode=new TextEncoder(),bytes=s=>Uint8Array.from(s.match(/../g),v=>parseInt(v,16)),hex=b=>[...new Uint8Array(b)].map(v=>v.toString(16).padStart(2,'0')).join(''),key=await crypto.subtle.importKey('raw',backup,'AES-GCM',false,['encrypt','decrypt']),aad=encode.encode(JSON.stringify(['Purity/LocalWalletRecoveryArchive/v1',packet.wallet_id,packet.bitcoin_profile,packet.purity_profile])),plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(packet.iv),additionalData:aad},key,bytes(packet.ciphertext)));
   try{const body=JSON.parse(new TextDecoder().decode(plain));body.session_rows.push({key:unknown,value:{opaque:'retained local forward-compatible record'}});body.session_rows.sort((a,b)=>a.key<b.key?-1:1);const iv=crypto.getRandomValues(new Uint8Array(12)),canonical=(await import('/dist/canonical.js')).canonicalJson;packet.iv=hex(iv);packet.ciphertext=hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,encode.encode(canonical(body))));}finally{plain.fill(0);}
  }
  const canonical=(await import('/dist/canonical.js')).canonicalJson;t.maker.close();t.taker.close();const source_closed=await t.maker.getPublic().then(()=>false,()=>true)&&await t.taker.getPublic().then(()=>false,()=>true);return {settings:t.settings,archive:canonical(packet),session,wallet:t.maker.id,unknown,source_closed};
 },kind);expect(data.source_closed).toBe(true);
 const destination=await browser.newContext();
 try{
  const p=await destination.newPage();await configure(p,data.settings);await p.locator('#recovery-backup-key').fill('54'.repeat(32));await p.locator('#recovery-unlock-key').fill('47'.repeat(32));await p.locator('#recovery-file').setInputFiles({name:'market-history.json',mimeType:'application/json',buffer:Buffer.from(data.archive)});await p.locator('#recovery-import').click();await expect(p.locator('#recovery-status')).toContainText('Archive authenticated and isolated');await p.locator('#recovery-session').selectOption(data.session);
  const warm=await reviewWithEffectsProbe(p);expect(warm.market.wallet_id).toBe(data.wallet);expect(warm.market.session_id).toBe(data.session);expect(warm.market.records.some(r=>r.kind===(kind==='child-unknown'?'accept':'order'))).toBe(true);
  if(kind==='pending-inbox'){expect(warm.market.records.filter(r=>r.kind==='maker-inbox'&&r.status==='candidate'&&r.unresolved)).toHaveLength(1);expect(warm.market.unresolved_count).toBe(1);expect(warm.summary).toContain('Incomplete market records: 1');}
  if(data.unknown){expect(warm.remaining).toContain(data.unknown);expect(warm.market.reviewed_rows).not.toContain(data.unknown);}else expect(warm.remaining).toEqual([]);
  const archiveId=await p.locator('#recovery-archive-id').inputValue();await p.locator('#recovery-close').click();await expect(p.locator('#recovery-market')).toHaveText('');await p.reload();await p.locator('#recovery-backup-key').fill('54'.repeat(32));await p.locator('#recovery-unlock-key').fill('47'.repeat(32));await p.locator('#recovery-archive-id').fill(archiveId);await p.locator('#recovery-open').click();await expect(p.locator('#recovery-status')).toContainText('Archive authenticated and isolated');await p.locator('#recovery-session').selectOption(data.session);const cold=await reviewWithEffectsProbe(p);
  expect(cold.source).toEqual(warm.source);expect(cold.funds).toEqual(warm.funds);expect(cold.terminal).toEqual(warm.terminal);const {evaluated_at_utc:now,...market}=cold.market,{evaluated_at_utc:before,...old}=warm.market;expect(market).toEqual(old);expect(BigInt(now)>=BigInt(before)).toBe(true);expect(cold.remaining).toEqual(warm.remaining);await expect(p.locator('#wallet-status')).toContainText('Wallet locked');
  await p.setViewportSize({width:375,height:812});await p.locator('details').filter({has:p.locator('#recovery-market')}).locator('summary').click();expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await test.info().attach('recovery-coverage-ui',{body:JSON.stringify({side,initiator,kind,warm,cold,cold_equal:true}),contentType:'application/json'});
 }finally{await destination.close();}
});

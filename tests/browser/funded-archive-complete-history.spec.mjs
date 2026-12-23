import {prepareOwnedLineageArchiveHistory,reviewPreparedLineageArchiveHistory} from '../helpers/lineage-archive-history-browser.mjs';
import {reviewOwnedWorkspaceArchiveHistory} from '../helpers/workspace-archive-history-browser.mjs';
import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionTwoWalletUI} from '../helpers/wallet-two-leg-ui.mjs';
import {provisionParticipantRedeemUI} from '../helpers/wallet-participant-redeem-ui.mjs';
import {prepareOwnedArchiveHistory,reviewOwnedArchiveHistory} from '../helpers/funded-archive-history-browser.mjs';
import {verifyWholeArchiveHistory} from '../helpers/funded-archive-history-proof.mjs';
let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
async function closeOwnedSources(pair){for(const p of Object.values(pair.pages)){await p.getByRole('button',{name:'Stop foreground monitoring of both chains',exact:true}).click();await expect(p.locator('#wallet-watch-status')).toContainText('Stopped');await p.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(p.locator('#wallet-status')).toContainText('Wallet locked');}}
async function archiveAckObserver(page,delay=0){await page.evaluate(async delay=>{
 const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),run=BrowserLocalWallet.prototype.runSwapWatch,send=WebSocket.prototype.send;
 window.archiveAckObservation={records:[],history_errors:0,signing_calls:0};
 WebSocket.prototype.send=function(raw){const frame=JSON.parse(raw),record=window.archiveAckActive;if(record&&frame[0]==='EVENT')record.publish_frames++;return send.call(this,raw);};
 BrowserLocalWallet.prototype.runSwapWatch=function(id,configs,options){return run.call(this,id,configs,{...options,observe:async(status,actions)=>{
  let finishConsumer;
  const observed={...actions,queueAbortAck:(...args)=>{window.archiveAckObservation.signing_calls++;return actions.queueAbortAck(...args);},sendAbortAck:async(urls,request)=>{
   const started=performance.now(),record={finished:false,approved:false,publish_frames:0};window.archiveAckObservation.records.push(record);window.archiveAckActive=record;
   let finishApi;window.archiveAckApiDone=new Promise(resolve=>finishApi=resolve);window.archiveAckConsumerDone=new Promise(resolve=>finishConsumer=resolve);
   try{const out=await actions.sendAbortAck(urls,{...request,approve:async(...args)=>{const approved=await request.approve(...args);record.approved=approved;record.approved_at_ms=Math.round(performance.now()-started);if(approved&&delay){record.delay_started=true;const at=performance.now();await new Promise(resolve=>setTimeout(resolve,delay));record.delay_ms=Math.round(performance.now()-at);record.delay_finished=true;}return approved;}});record.accepted=out?.accepted??null;record.outcomes=out?.outcomes?.map(x=>x.status)??[];record.outcome=out===null?'declined':'completed';return out;}
   catch(error){record.error_sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(error?.message??error)))),n=>n.toString(16).padStart(2,'0')).join('');record.error_locations=[...String(error?.stack??'').matchAll(/\/dist\/([a-z0-9-]+\.js):(\d+):(\d+)/g)].map(m=>({file:m[1],line:Number(m[2]),column:Number(m[3])}));throw error;}
   finally{record.finished=true;record.duration_ms=Math.round(performance.now()-started);window.archiveAckActive=undefined;finishApi();}
  },getAbortHistory:async(...args)=>{try{const history=await actions.getAbortHistory(...args);if(window.archiveAckObservation.records.length)window.archiveAckObservation.publication_statuses=history.publications.filter(x=>x.kind==='ABORT_ACK').map(x=>x.status);return history;}catch(error){window.archiveAckObservation.history_errors++;throw error;}}};
  try{return await options.observe(status,observed);}finally{finishConsumer?.();}
 }});};
 },delay);}
test.afterEach(async({context},testInfo)=>{
 const pages=context.pages().filter(p=>!p.isClosed());if(!(await Promise.all(pages.map(p=>p.evaluate(()=>!!window.archiveAckObservation)))).some(Boolean))return;
 const capture=()=>Promise.all(pages.map(p=>p.evaluate(()=>{const text=document.getElementById('terminal-status')?.textContent??'';return {...window.archiveAckObservation,status_class:text==='Waiting for the original activity to observe back-to-back processing of exit control; This request has not yet been signed or delivered. '?'waiting':text.startsWith('2/2 relay')?'received_both':text.startsWith('Exit operation incomplete')?'failed':'other'};})));
 const before=await capture();await testInfo.attach('archive-ack-before-cleanup',{body:Buffer.from(JSON.stringify(before)),contentType:'application/json'});
 await Promise.all(pages.map(p=>p.evaluate(()=>window.archiveAckConsumerDone)));
 const after=await capture();await testInfo.attach('archive-ack-after-request-completion',{body:Buffer.from(JSON.stringify(after)),contentType:'application/json'});
});


const lineageSourcePages=new Map();
test.afterEach(async({},testInfo)=>{
 const pages=lineageSourcePages.get(testInfo.testId);if(!pages)return;
 try{for(const page of pages)if(!page.isClosed())await page.close();expect(pages.every(page=>page.isClosed())).toBe(true);}finally{lineageSourcePages.delete(testInfo.testId);}
});

function registerLineageStages(title,fixture,timeout){
 test.afterAll(async()=>{for(const entry of fixture.entries){entry.data.backup_bytes.fill(0);entry.data.unlock_bytes.fill(0);}fixture.entries.length=0;fixture.pages.length=0;fixture.original=undefined;});
 for(const carrier of ['legacy','v3'])test(`${title} [lineage ${carrier}]`,async({browser},testInfo)=>{
  test.setTimeout(timeout);expect(fixture.entries).toHaveLength(2);expect(fixture.pages).toHaveLength(2);expect(fixture.pages.every(page=>page.isClosed())).toBe(true);expect(service.fundingCalls.length).toBe(fixture.funding_baseline);
  const proofs=[];
  for(const entry of fixture.entries){const data={...entry.data,backup_bytes:[...entry.data.backup_bytes],unlock_bytes:[...entry.data.unlock_bytes]},proof=await reviewPreparedLineageArchiveHistory(browser,data,carrier);const actual={...proof.initial.archive.warm.report},original={...entry.archive.warm.report};delete actual.evaluated_at_utc;delete original.evaluated_at_utc;expect(actual).toEqual(original);proofs.push({party:entry.party,proofs:[{carrier,...proof}]});}
  expect(service.fundingCalls.length).toBe(fixture.funding_baseline);
  await testInfo.attach('owned-whole-archive-history',{body:JSON.stringify(fixture.original),contentType:'application/json'});
  await testInfo.attach('abort-redeem-owned-lineage-carrier-history',{body:JSON.stringify({mode:fixture.original.mode,side:fixture.original.side,initiator:fixture.original.initiator,source_test_id:fixture.source_test_id,carrier,source_pages_closed:true,proofs}),contentType:'application/json'});
 });
}

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const delayed of side==='BUY'&&initiator==='maker'?[false,true]:[false]){test.describe.serial('',()=>{
 const fixture={entries:[],pages:[],original:undefined,source_test_id:undefined,funding_baseline:undefined},title=`whole archive ${side}/${initiator} binds original nonempty ABORT and ACK without runtime activation${delayed?' waits for ACK send request completion':''}`;
 test(title,async({page,context})=>{
 test.setTimeout(180000);fixture.source_test_id=test.info().testId;const baseline=service.fundingCalls.length,pair=await provisionTwoWalletUI(page,context,service,side,initiator,p=>archiveAckObserver(p,delayed?6500:0)),first=pair.firstPage,second=pair.secondPage;
 await first.locator('#terminal-sign-abort').click();await first.getByRole('button',{name:'Confirm Sign and queue locally ABORT',exact:true}).click();await expect(first.locator('#terminal-abort-record')).toHaveText('queued');const abortId=await first.locator('#terminal-abort-id').textContent();
 await first.locator('#terminal-send-abort').click();await first.getByRole('button',{name:'Confirm Private Send source ABORT',exact:true}).click();await expect(first.locator('#terminal-status')).toContainText('2/2');await second.locator('#terminal-receive').click();await expect(second.locator('#terminal-peer-abort-id')).toHaveText(abortId,{timeout:15000});
 await second.locator('#terminal-sign-ack').click();await second.getByRole('button',{name:'Confirm Signature and queue for receipt ACK',exact:true}).click();await expect(second.locator('#terminal-ack-record')).toHaveText('queued');const ackId=await second.locator('#terminal-ack-id').textContent();await second.locator('#terminal-send-ack').click();await second.getByRole('button',{name:'Confirm Private Send source ACK',exact:true}).click();await second.evaluate(()=>window.archiveAckConsumerDone);const ackObservation=await second.evaluate(()=>window.archiveAckObservation);expect(ackObservation.records).toHaveLength(1);expect(ackObservation).toMatchObject({signing_calls:1,history_errors:0});expect(ackObservation.records[0]).toMatchObject({finished:true,approved:true,publish_frames:2,accepted:2,outcomes:['accepted','accepted'],outcome:'completed'});expect(ackObservation.records[0].duration_ms).toBeLessThan(30000);if(delayed){expect(ackObservation.records[0]).toMatchObject({delay_started:true,delay_finished:true});expect(ackObservation.records[0].delay_ms).toBeGreaterThanOrEqual(6500);}await expect(second.locator('#terminal-status')).toContainText('2/2');await first.locator('#terminal-receive').click();await expect(first.locator('#terminal-peer-ack-id')).toHaveText(ackId,{timeout:15000});
 await closeOwnedSources(pair);for(const name of ['maker','taker'])await prepareOwnedArchiveHistory(pair.pages[name],pair.parties[name]);const proofs=[];fixture.pages=Object.values(pair.pages);
 for(const name of ['maker','taker']){const proof=await reviewOwnedArchiveHistory(pair.pages[name]),kind=name===initiator?'abort':'abort-ack';proof.expected={...proof.expected,funding_released:false,required_families:[kind],controls:[{kind,status:'queued'}],disclosures:[]};verifyWholeArchiveHistory(proof);proof.workspace=await reviewOwnedWorkspaceArchiveHistory(pair.pages[name],proof);fixture.entries.push({party:name,archive:proof,data:await prepareOwnedLineageArchiveHistory(pair.pages[name],proof)});proofs.push({party:name,...proof});}
 fixture.original={mode:'abort',side,initiator,abort_id:abortId,ack_id:ackId,proofs};
 lineageSourcePages.set(fixture.source_test_id,fixture.pages);
 expect(service.fundingCalls.length).toBe(baseline);fixture.funding_baseline=baseline;await test.info().attach('owned-whole-archive-history',{body:JSON.stringify({mode:'abort',side,initiator,abort_id:abortId,ack_id:ackId,proofs}),contentType:'application/json'});
});
 registerLineageStages(title,fixture,180000);
});}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){test.describe.serial('',()=>{
 const fixture={entries:[],pages:[],original:undefined,source_test_id:undefined,funding_baseline:undefined},title=`whole funded archive ${side}/${initiator} binds both original redeem disclosures after source close`;
 test(title,async({page,context})=>{
 test.setTimeout(300000);fixture.source_test_id=test.info().testId;const pair=await provisionParticipantRedeemUI(page,context,service,side,initiator),p=pair.participant;
 await p.locator('#participant-redeem-stage').click();await p.getByRole('button',{name:'Approve Preparation of Participant candidate for conversion',exact:true}).click();await p.getByRole('button',{name:'Approve signature',exact:true}).click();await expect(p.locator('#participant-redeem-status')).toContainText('Original redeem candidate saved');const participantTxid=await p.locator('#participant-redeem-txid').textContent();service.setFundingSummary(await p.evaluate(()=>window.participantRedeemSummary));
 await p.locator('#participant-redeem-send').click();await p.getByRole('button',{name:'Approve Disclose Participant’s original redeem transaction',exact:true}).click();await p.getByRole('button',{name:'Approve Broadcast of Participant’s original exchange transactions',exact:true}).click();await expect(p.locator('#participant-redeem-status')).toContainText('reported receipt of the Participant original redeem transaction');const firstTxid=await pair.firstPage.locator('#first-redeem-txid').textContent(),baseline=service.fundingCalls.length;
 await closeOwnedSources(pair);for(const name of ['maker','taker'])await prepareOwnedArchiveHistory(pair.pages[name],pair.parties[name]);const proofs=[];fixture.pages=Object.values(pair.pages);
 for(const name of ['maker','taker']){const proof=await reviewOwnedArchiveHistory(pair.pages[name]),kind=name===initiator?'first-redeem':'participant',txid=name===initiator?firstTxid:participantTxid;proof.expected={...proof.expected,funding_released:true,required_families:['funding-disclosure',kind+'-disclosure'],controls:[],disclosures:[{kind,txid}]};verifyWholeArchiveHistory(proof);proof.workspace=await reviewOwnedWorkspaceArchiveHistory(pair.pages[name],proof);fixture.entries.push({party:name,archive:proof,data:await prepareOwnedLineageArchiveHistory(pair.pages[name],proof)});proofs.push({party:name,...proof});}
 fixture.original={mode:'redeem',side,initiator,first_redeem_txid:firstTxid,participant_redeem_txid:participantTxid,proofs};
 lineageSourcePages.set(fixture.source_test_id,fixture.pages);
 expect(service.fundingCalls.length).toBe(baseline);fixture.funding_baseline=baseline;await test.info().attach('owned-whole-archive-history',{body:JSON.stringify({mode:'redeem',side,initiator,first_redeem_txid:firstTxid,participant_redeem_txid:participantTxid,proofs}),contentType:'application/json'});
});
 registerLineageStages(title,fixture,300000);
});}

import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionParticipantRedeemUI} from '../helpers/wallet-participant-redeem-ui.mjs';
import {receiptReviewSource} from '../helpers/wallet-receipt-review-source.mjs';

let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());

test('receipt private rejection waits for actual approval after six-second preparation',async({page,context},testInfo)=>{
 test.setTimeout(480000);let pair,lastProbe,baseline;
 await context.exposeBinding('receiptApprovalDelayProgress',({page},probe)=>{if(pair&&page===pair.pages.maker)lastProbe=structuredClone(probe);});
 const onLoaded=async p=>p.evaluate(async()=>{
  const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),run=BrowserLocalWallet.prototype.runSwapWatch;
  window.receiptApprovalDelay={calls:0,started:false,completed:false,delay_ms:null};
  BrowserLocalWallet.prototype.runSwapWatch=function(id,configs,options){return run.call(this,id,configs,{...options,observe:(status,actions)=>options.observe(status,{...actions,stageReceiptProposal:async request=>{
   const at=performance.now(),result=await actions.stageReceiptProposal({...request,approve:async(...args)=>{
    const probe=window.receiptApprovalDelay;probe.calls++;probe.started=true;await window.receiptApprovalDelayProgress({...probe});const begin=performance.now();await new Promise(resolve=>setTimeout(resolve,6500));probe.completed=true;probe.delay_ms=Math.round(performance.now()-begin);await window.receiptApprovalDelayProgress({...probe});return request.approve(...args);
   }});
   await window.receiptApprovalDelayProgress({...window.receiptApprovalDelay,operation_returned:true,rejected:result===null,operation_ms:Math.round(performance.now()-at)});return result;
  }})});};
 });
 try{
  pair=await provisionParticipantRedeemUI(page,context,service,'SELL','maker',onLoaded);const p=pair.participant;
  await p.locator('#participant-redeem-stage').click();await p.getByRole('button',{name:'Approve Preparation of Participant candidate for conversion',exact:true}).click();await p.getByRole('button',{name:'Approve signature',exact:true}).click();await expect(p.locator('#participant-redeem-status')).toContainText('Original redeem candidate saved');
  const txid=await p.locator('#participant-redeem-txid').textContent();service.setFundingSummary(await p.evaluate(()=>window.participantRedeemSummary));await p.locator('#participant-redeem-send').click();await p.getByRole('button',{name:'Approve Disclose Participant’s original redeem transaction',exact:true}).click();await p.getByRole('button',{name:'Approve Broadcast of Participant’s original exchange transactions',exact:true}).click();await expect(p.locator('#participant-redeem-status')).toContainText('reported receipt');
  const raw=service.fundingCalls.findLast(q=>q.chain===pair.firstChain&&q.op==='electrum_redeem_broadcast'&&q.txid===txid).raw;await pair.hold(()=>service.mineFunding(pair.firstChain,raw,txid));baseline=service.fundingCalls.length;
  const review=receiptReviewSource(expect),terms=pair.parties.context.accept.payload.settlement;for(const p of [pair.pages.maker,pair.pages.taker])await review.fillReceipt(p,terms);
  await review.rejectPrivate(pair.pages.maker);
  expect(lastProbe).toMatchObject({calls:1,started:true,completed:true,operation_returned:true,rejected:true});expect(lastProbe.delay_ms).toBeGreaterThanOrEqual(6500);expect(service.fundingCalls.length).toBe(baseline);
 }finally{
  await testInfo.attach('receipt-approval-completion',{body:Buffer.from(JSON.stringify({delay:lastProbe??null,funding_calls_before:baseline??null,funding_calls_after:service.fundingCalls.length,actual_core_used:false,private_signer_counters_instrumented:false})),contentType:'application/json'});
 }
});

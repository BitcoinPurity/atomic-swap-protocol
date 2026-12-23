import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionParticipantRedeemUI} from '../helpers/wallet-participant-redeem-ui.mjs';

let service;
test.beforeAll(async()=>{service=await walletWatchServers();});
test.afterAll(async()=>service.close());

test('first redeem dispatch helper waits for its original request after six-second approved work',async({page,context},testInfo)=>{
 test.setTimeout(360000);let initiatorPage,lastProbe;
 await context.exposeBinding('firstRedeemDelayProgress',({page},probe)=>{initiatorPage=page;lastProbe=structuredClone(probe);});
 const onLoaded=async p=>p.evaluate(async()=>{
  const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),run=BrowserLocalWallet.prototype.runSwapWatch;
  BrowserLocalWallet.prototype.runSwapWatch=function(id,configs,options){return run.call(this,id,configs,{...options,observe:(status,actions)=>options.observe(status,{...actions,dispatchFirstRedeem:async request=>{
   const started=performance.now(),probe={dispatch_calls:(window.firstRedeemDelayDispatches??0)+1,approval_calls:0,approved:false,delay_started:false,delay_finished:false,operation_finished:false,outcome:'pending',state:null};window.firstRedeemDelayDispatches=probe.dispatch_calls;
   let finish;window.firstRedeemDelayDone=new Promise(resolve=>finish=resolve);await window.firstRedeemDelayProgress({...probe});
   try{
    const result=await actions.dispatchFirstRedeem({...request,approve:async(...args)=>{
     probe.approval_calls++;const approved=await request.approve(...args);probe.approved=approved;
     if(approved){probe.delay_started=true;await window.firstRedeemDelayProgress({...probe});const at=performance.now();await new Promise(resolve=>setTimeout(resolve,6500));probe.delay_finished=true;probe.delay_ms=Math.round(performance.now()-at);await window.firstRedeemDelayProgress({...probe});}
     return approved;
    }});
    probe.outcome=result===null?'declined':'returned';probe.state=result?.state??null;return result;
   }catch(error){probe.outcome='error';throw error;}
   finally{probe.operation_finished=true;probe.operation_ms=Math.round(performance.now()-started);await window.firstRedeemDelayProgress({...probe});finish();}
  }})});};
 });
 try{
  await provisionParticipantRedeemUI(page,context,service,'BUY','taker',onLoaded);
  expect(lastProbe).toMatchObject({dispatch_calls:1,approval_calls:1,approved:true,delay_started:true,delay_finished:true,operation_finished:true,outcome:'returned',state:'accepted'});
  expect(lastProbe.delay_ms).toBeGreaterThanOrEqual(6500);expect(lastProbe.operation_ms).toBeLessThan(30000);
 }finally{
  if(initiatorPage&&!initiatorPage.isClosed())await initiatorPage.evaluate(()=>window.firstRedeemDelayDone);
  await testInfo.attach('first-redeem-completion',{body:Buffer.from(JSON.stringify(lastProbe??{observed:false})),contentType:'application/json'});
 }
});

test('first redeem hold waits for its original UI callback after accepted dispatch',async({page,context},testInfo)=>{
 test.setTimeout(300000);let initiatorPage,lastProbe,minesDuringRead=0;
 await context.exposeBinding('firstRedeemUiReadProgress',({page},probe)=>{initiatorPage=page;lastProbe=structuredClone(probe);});
 const mine=service.mineFunding;
 service.mineFunding=function(...args){if(lastProbe?.delay_started&&!lastProbe.delay_finished)minesDuringRead++;return mine.apply(this,args);};
 const onLoaded=async p=>p.evaluate(async()=>{
  const {BrowserLocalWallet}=await import('/dist/local-wallet.js'),run=BrowserLocalWallet.prototype.runSwapWatch,history=BrowserLocalWallet.prototype.getFirstRedeemDisclosures;
  BrowserLocalWallet.prototype.getFirstRedeemDisclosures=async function(...args){
   const result=await history.apply(this,args),probe=window.firstRedeemUiReadProbe;
   if(probe?.accepted&&!probe.delay_started){
    let finish;window.firstRedeemUiReadDone=new Promise(resolve=>finish=resolve);probe.delay_started=true;await window.firstRedeemUiReadProgress({...probe});const at=performance.now();
    try{await new Promise(resolve=>setTimeout(resolve,17000));probe.delay_ms=Math.round(performance.now()-at);probe.delay_finished=true;probe.read_completed=true;await window.firstRedeemUiReadProgress({...probe});}
    finally{finish();}
   }
   return result;
  };
  BrowserLocalWallet.prototype.runSwapWatch=function(id,configs,options){return run.call(this,id,configs,{...options,observe:(status,actions)=>options.observe(status,{...actions,dispatchFirstRedeem:async request=>{
   const at=performance.now(),probe=window.firstRedeemUiReadProbe={dispatch_calls:(window.firstRedeemUiReadDispatches??0)+1,disclosure_approvals:0,broadcast_approvals:0,sdk_completed:false,accepted:false,delay_started:false,delay_finished:false,read_completed:false};window.firstRedeemUiReadDispatches=probe.dispatch_calls;
   const result=await actions.dispatchFirstRedeem({...request,approveDisclosure:async(...args)=>{probe.disclosure_approvals++;return request.approveDisclosure(...args);},approve:async(...args)=>{probe.broadcast_approvals++;return request.approve(...args);}});
   probe.sdk_completed=true;probe.accepted=result?.state==='accepted';probe.dispatch_ms=Math.round(performance.now()-at);await window.firstRedeemUiReadProgress({...probe});return result;
  }})});};
 });
 try{
  await provisionParticipantRedeemUI(page,context,service,'BUY','taker',onLoaded);
  expect(lastProbe).toMatchObject({dispatch_calls:1,disclosure_approvals:1,broadcast_approvals:1,sdk_completed:true,accepted:true,delay_started:true,delay_finished:true,read_completed:true});
  expect(lastProbe.delay_ms).toBeGreaterThanOrEqual(17000);expect(lastProbe.dispatch_ms).toBeLessThan(30000);expect(minesDuringRead).toBe(0);
 }finally{
  service.mineFunding=mine;
  if(initiatorPage&&!initiatorPage.isClosed())await initiatorPage.evaluate(()=>window.firstRedeemUiReadDone);
  await testInfo.attach('first-redeem-ui-read-completion',{body:Buffer.from(JSON.stringify({...lastProbe,mines_during_read:minesDuringRead})),contentType:'application/json'});
 }
});

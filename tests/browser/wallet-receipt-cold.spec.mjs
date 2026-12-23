import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionReadyPair} from '../helpers/wallet-ready-pair.mjs';
import {participantParameters} from '../helpers/participant-redeem.mjs';
let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
test('cold owned wallet receipt methods refuse before either signature approval and preserve encrypted history',async({page})=>{
 const {configs}=await provisionReadyPair(page,service);
 const result=await page.evaluate(async({configs,parameters})=>{
  const t=makerAccept,id=t.child.session_id,clock=()=>t.context.now_utc,stop=new AbortController();
  await t.maker.runSwapWatch(id,configs,{signal:stop.signal,clock,observe:async()=>stop.abort()});
  await t.maker.openSwapJournal(id);
  const coldStop=new AbortController();let approvals=0,denied=0,cold=false;
  await t.maker.runSwapWatch(id,configs,{signal:coldStop.signal,clock,observe:async(status,actions)=>{
   cold=status.recovery_only;
   for(const method of ['stageReceiptProposal','stagePublicReceiptSignature']){
    try{await actions[method]({parameters,lifetime_seconds:'300',approve:()=>{approvals++;return true;}});}catch{denied++;}
   }
   coldStop.abort();
  }});
  return {approvals,denied,cold,history:await t.maker.getReceiptSigningHistory(id)};
 },{configs,parameters:participantParameters});
 expect(result).toEqual({approvals:0,denied:2,cold:true,history:[]});
});

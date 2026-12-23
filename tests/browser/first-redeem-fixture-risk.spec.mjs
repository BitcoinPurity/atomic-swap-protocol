import {test,expect} from '@playwright/test';
import {provisionMakerAccept} from '../helpers/wallet-accept-browser.mjs';
for(const {side,party,risk} of [{side:'SELL',party:'maker',risk:undefined},...['BUY','SELL'].flatMap(side=>['maker','taker'].map(party=>({side,party,risk:{clock_uncertainty_seconds:'30'}})))]){
 test(`explicit fixture risk ${side}/${party}/${risk?'override':'default'} binds the signed TAKE and ACCEPT before funding`,async({page})=>{
  await provisionMakerAccept(page,side,party,undefined,risk);
  const result=await page.evaluate(()=>{const t=makerAccept,take=JSON.parse(t.take.take_json),accept=JSON.parse(t.record.accept_json);t.w.validate_swap_agreement(t.order.order_json,t.take.take_json,t.record.accept_json,JSON.stringify(t.context.asset_limits),t.context.now_utc);return {take_clock:take.payload.constraints.risk.clock_uncertainty_seconds,accepted_clock:accept.payload.settlement.risk.clock_uncertainty_seconds,role:JSON.parse(t.order.order_json).payload.initiator_party};});
  expect(result).toEqual({take_clock:risk?'30':'2',accepted_clock:risk?'30':'2',role:party});
 });
}

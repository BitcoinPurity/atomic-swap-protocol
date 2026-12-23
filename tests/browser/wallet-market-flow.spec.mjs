import {test,expect} from '@playwright/test';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {runWalletMarketUI} from '../helpers/wallet-market-ui.mjs';
async function refuseMarketApproval(page,id,title,statusId,message,tab,testInfo){
 await page.setViewportSize({width:375,height:812});
 await page.bringToFront();
 const trigger=page.locator('#'+id);
 await trigger.focus();
 await expect(trigger).toBeFocused();
 await page.keyboard.press('Enter');
 const dialog=page.getByRole('dialog',{name:title,exact:true});
 const heading=dialog.getByRole('heading',{name:title,exact:true});
 await expect(heading).toBeFocused();
 expect(await dialog.evaluate(node=>node.matches(':modal')&&node.scrollWidth<=node.clientWidth)).toBe(true);
 await page.keyboard.press(tab);
 if(id.endsWith('-create')){
  const summary=dialog.locator('summary'),detail=summary.locator('xpath=following-sibling::p');
  await expect(summary).toBeFocused();
  await expect.soft(summary).toHaveCSS('outline-width','3px',{timeout:350});
  await page.keyboard.press('Enter');
  await expect(detail).toBeVisible();
  expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(detail).toBeHidden();
  await page.keyboard.press(tab);
 }
 const refusal=dialog.getByRole('button',{name:'Decline',exact:true});
 await expect(refusal).toBeFocused();
 await expect(refusal).toBeInViewport({ratio:1});
 await page.screenshot({path:testInfo.outputPath(id+'-refusal-focus.png'),scale:'css'});
 await page.keyboard.press('Escape');
 await expect(dialog).toHaveCount(0);
 await expect(page.locator('#'+statusId)).toContainText(message);
 await expect(trigger).toBeEnabled();
 await expect.soft(trigger).toBeFocused({timeout:350});
}
for(const partial of [false,true])for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`${partial?'actual isolated partial-fill wallet market':'actual isolated wallet market'} ${side}/${initiator} binds the same signed trade before any funding`,async({browser,browserName},testInfo)=>{
 const f=fundingReviewFixture(side,initiator,1,Math.floor(Date.now()/1000)),fixture={side,initiator,partial_fill:partial,context:f.context,chains:Object.values(f.legs).map(b=>({chain:b.profile.chain,profile:b.profile,profile_id:f.context.order.payload.context[b.profile.chain==='bitcoin'?'quote_chain_profile':'base_chain_profile'],endpoint:'https://'+b.profile.chain+'.example/api'}))};
 const contexts=await Promise.all([browser.newContext({baseURL:'http://127.0.0.1:18080'}),browser.newContext({baseURL:'http://127.0.0.1:18080'})]);
 if(!partial&&side==='SELL'&&initiator==='maker'){
  const tab=browserName==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab';
  fixture.checkKeyboardRefusal=(...args)=>refuseMarketApproval(...args,tab,testInfo);
 }
 try{const pages={maker:await contexts[0].newPage(),taker:await contexts[1].newPage()},r=await runWalletMarketUI(pages,fixture);
  await expect(pages.maker.getByRole('status',{name:'ACCEPT Signature and dispatch status',exact:true})).toContainText('2/2');
  await expect(pages.taker.getByRole('status',{name:'TAKE Response and binding status',exact:true})).toContainText('Binding independently approved');
  expect(r.maker.id).not.toBe(r.taker.id);expect(r.maker.session.role).toBe(initiator==='maker'?'Initiator':'Participant');expect(r.taker.session.role).toBe(initiator==='taker'?'Initiator':'Participant');
  expect(r.context.order.payload.side).toBe(side);expect(r.context.order.payload.amount).toBe(partial?'200000000':'100000000');expect(r.context.accept.payload.settlement.initiator_party).toBe(initiator);expect(r.context.take.payload.fill_amount).toBe('100000000');expect(r.context.accept.payload.settlement.trade_id).toBe(r.maker.binding.trade_id);expect(r.maker.binding.agreement_id).toBe(r.taker.binding.agreement_id);
  const inventory=await pages.maker.evaluate(async party=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),wallet=await W.open(party.id,JSON.parse(localStorage.getItem('purity-trading-public-v1')),Uint8Array.from(party.unlock.match(/../g),x=>parseInt(x,16)),w);try{const l=JSON.parse((await wallet.getMakerState(party.parent_session_id)).ledger_json);return {remaining:l.remaining_amount,reserved:l.reserved_amount,available:l.available_amount};}finally{wallet.close();}},r.maker);expect(inventory).toEqual({remaining:partial?'200000000':'100000000',reserved:'100000000',available:partial?'100000000':'0'});
  for(const [name,p] of Object.entries(pages)){const ids=await p.locator('#wallet-id option').evaluateAll(rows=>rows.map(x=>x.value).filter(Boolean));expect(ids).toEqual([r[name].id]);await expect(p.locator('#funding-txid')).toBeEmpty();await expect(p.locator('#wallet-ready-id')).toBeEmpty();}
 }finally{for(const c of contexts)await c.close();}
});

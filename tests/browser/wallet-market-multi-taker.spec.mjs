import {test,expect} from '@playwright/test';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {runWalletMarketUI} from '../helpers/wallet-market-ui.mjs';
import {verifyMultiTakerMarketProof} from '../helpers/wallet-market-multi-proof.mjs';
async function makerOriginals(page,party,sessionIds=[]){
 return page.evaluate(async({party,sessionIds})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:W}=await import('/dist/local-wallet.js'),wallet=await W.open(party.id,JSON.parse(localStorage.getItem('purity-trading-public-v1')),Uint8Array.from(party.unlock.match(/../g),x=>parseInt(x,16)),w);
  try{return {state:await wallet.getMakerState(party.parent_session_id),accepts:await Promise.all(sessionIds.map(async id=>JSON.parse((await wallet.getAccept(id)).accept_json)))};}finally{wallet.close();}
 },{party,sessionIds});
}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`actual three-context market ${side}/${initiator} keeps one maker order and two independent reserved takers before funding`,async({browser},testInfo)=>{
 test.setTimeout(360000);
 const f=fundingReviewFixture(side,initiator,1,Math.floor(Date.now()/1000)),fixture={side,initiator,partial_fill:true,context:f.context,chains:Object.values(f.legs).map(b=>({chain:b.profile.chain,profile:b.profile,profile_id:f.context.order.payload.context[b.profile.chain==='bitcoin'?'quote_chain_profile':'base_chain_profile'],endpoint:'https://'+b.profile.chain+'.example/api'}))};
 const contexts=await Promise.all(Array.from({length:3},()=>browser.newContext({baseURL:'http://127.0.0.1:18080'})));
 try{
  const pages=await Promise.all(contexts.map(c=>c.newPage())),first=await runWalletMarketUI({maker:pages[0],taker:pages[1]},fixture),before=await makerOriginals(pages[0],first.maker,[first.maker.session.session_id]);
  const originalMaker=structuredClone(first.maker),originalOrder=structuredClone(first.context.order);
  const second=await runWalletMarketUI({maker:pages[0],taker:pages[2]},fixture,first);
  expect(first.maker).toEqual(originalMaker);expect(second.context.order).toEqual(originalOrder);
  expect(second.maker.id).toBe(first.maker.id);expect(second.maker.parent_session_id).toBe(first.maker.parent_session_id);expect(second.maker.session.session_id).not.toBe(first.maker.session.session_id);expect(second.taker.id).not.toBe(first.taker.id);
  const after=await makerOriginals(pages[0],first.maker,[first.maker.session.session_id,second.maker.session.session_id]);expect(after.accepts[0]).toEqual(before.accepts[0]);
  for(const [i,party] of [second.maker,first.taker,second.taker].entries()){
   const ids=await pages[i].locator('#wallet-id option').evaluateAll(rows=>rows.map(r=>r.value).filter(Boolean));expect(ids).toEqual([party.id]);await expect(pages[i].locator('#funding-txid')).toBeEmpty();await expect(pages[i].locator('#wallet-ready-id')).toBeEmpty();
  }
  await pages[0].getByRole('button',{name:'Lock wallet',exact:true}).click();await pages[0].reload();await pages[0].locator('#wallet-id').selectOption(first.maker.id);await pages[0].getByLabel('Wallet unlock key').fill(first.maker.unlock);await pages[0].getByRole('button',{name:'Unlock selected wallet',exact:true}).click();
  const cold=await makerOriginals(pages[0],first.maker),proof={format:'purity-wallet-market-two-takers-v1',trades:[first,second].map(r=>({market_transcript:r.context,market_ui:r.market_ui,settlement:r.context.accept.payload.settlement})),maker_states:[before.state,after.state],first_accept_after:after.accepts[0],cold_maker_state:cold.state};
  expect(verifyMultiTakerMarketProof(proof,side,initiator)).toBe(true);await testInfo.attach('two-taker-market',{body:Buffer.from(JSON.stringify(proof)),contentType:'application/json'});
 }finally{for(const c of contexts)await c.close();}
});

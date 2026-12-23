import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../regtest/browser_wallet_funding.spec.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'');

async function entry(fixture){
 const stopped=Symbol('fixture captured'),scripts=[],calls=[];
 let body;
 const context={addInitScript:async script=>{scripts.push(script);},newPage:async()=>({}),pages:()=>[]},peerContext={addInitScript:async script=>{scripts.push(script);},newPage:async()=>({}),pages:()=>[],close:async()=>{}};
 new Function('test','expect','readFileSync','process','openCorePeer','provisionMakerAccept','runWalletMarketUI','chromium','firefox','webkit',source)(
  (_title,callback)=>{body=callback;},value=>({toBe:expected=>assert.equal(value,expected)}),()=>JSON.stringify(fixture),{env:{PURITY_WALLET_FUNDING_FIXTURE:'fixture-only'}},
  async()=>({context:peerContext,close:async()=>{}}),async(...args)=>{calls.push({kind:'provision',args});throw stopped;},async(...args)=>{calls.push({kind:'market',args});throw stopped;},{},{},{},
 );
 await assert.rejects(body({page:{isClosed:()=>true},context,browser:{newContext:async()=>peerContext},browserName:fixture.browser},{config:{projects:[]}}),error=>error===stopped);
 return {scripts,calls};
}

for(const browser of ['chromium','firefox','webkit'])test(`real Core ${browser} entry supplies signed risk before delayed init scripts`,async()=>{
 const fixture={browser,side:'BUY',initiator:'maker',first_redeem_mode:true,market_ui:false};
 const result=await entry(fixture);
 assert.equal(result.calls.length,1);
 const call=result.calls[0];assert.equal(call.kind,'provision');assert.equal(call.args[1],'BUY');assert.equal(call.args[2],'maker');assert.deepEqual(call.args[3],fixture);
 assert.deepEqual(call.args[4],{clock_uncertainty_seconds:'30'});
 assert.equal(result.scripts.some(script=>script.constructor.name==='AsyncFunction'),false);
});

test('real Core funding and refund entry retains the normal fixture risk',async()=>{
 const result=await entry({browser:'webkit',side:'SELL',initiator:'taker',first_redeem_mode:false,market_ui:false});
 assert.equal(result.calls[0].kind,'provision');assert.equal(result.calls[0].args[4],undefined);
 assert.equal(result.scripts.some(script=>script.constructor.name==='AsyncFunction'),false);
});

test('real Core market entry retains its independent market negotiation path',async()=>{
 const result=await entry({browser:'webkit',side:'SELL',initiator:'taker',first_redeem_mode:true,market_ui:true});
 assert.deepEqual(result.calls.map(call=>call.kind),['market']);
 assert.equal(result.scripts.some(script=>script.constructor.name==='AsyncFunction'),false);
});

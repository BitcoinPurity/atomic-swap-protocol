import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../helpers/wallet-terminal-ui.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'').replace('export async function','async function');

async function probe({side='SELL',party='maker',confirmationError,watchError}={}){
 const fixture={child:'unit-child',f:{context:{now_utc:'10'}}},configs={bitcoin:{profile_json:'{"chain":"bitcoin"}'},purity:{profile_json:'{"chain":"purity"}'}},peer={unit:true};
 const state={profiles:new Set(),created:false,watchClicks:0,readyClicks:0};let controller,confirmed=false;
 const service={configsFor(now,actualSide,actualParty){assert.equal(now,'10');assert.equal(actualSide,side);assert.equal(actualParty,party);return configs;}};
 const page={
  async evaluate(fn,value){assert.equal(typeof fn,'function');assert.equal(value,configs);return peer;},
  async reload(){},
  getByLabel(label){
   if(label==='Wallet unlock key')return {async fill(value){assert.equal(value.length,64);}};
   assert.equal(label,'Local trade key record');return {async selectOption(value){assert.equal(value,fixture.child);}};
  },
  locator(selector){assert.ok(['#balance-bitcoin-profile','#balance-purity-profile'].includes(selector));return {async fill(value){const chain=selector.includes('bitcoin')?'bitcoin':'purity';assert.equal(value,configs[chain].profile_json);state.profiles.add(chain);if(controller&&!state.created)controller.abort();}};},
  getByRole(role,{name,exact}){assert.equal(role,'button');assert.equal(exact,true);return {async click(){
   if(name==='Unlock selected wallet'||name==='Read the transaction log creation record')return;
   if(name==='Create an encrypted transaction log with the original signature'){controller=new AbortController();return;}
   if(name==='Confirm creation of local transaction log'){if(confirmationError)throw confirmationError;confirmed=true;return;}
   if(name==='Start double-link observation.'){
    state.watchClicks++;assert.ok(confirmed);await Promise.resolve();
    if(controller.signal.aborted)throw Error('profile input revoked the pending journal commit');
    assert.deepEqual([...state.profiles].sort(),['bitcoin','purity']);state.created=true;if(watchError)throw watchError;return;
   }
   assert.ok(['Approve Sign your READY','Confirm signature and queue READY'].includes(name));assert.ok(state.created);state.readyClicks++;
  }};},
 };
 const terminalUI=new Function('provisionMakerAccept',source+'\nreturn terminalUI;')(async(actualPage,actualSide,actualParty)=>{assert.equal(actualPage,page);assert.equal(actualSide,side);assert.equal(actualParty,party);return fixture;});
 const result=await terminalUI(page,service,side,party).then(value=>({value}),error=>({error}));return {result,state,fixture,configs,peer};
}

for(const [side,party] of [['SELL','maker'],['BUY','taker']])test(`terminal fixture ${side}/${party} preserves a delayed journal commit across profile setup`,async()=>{
 const {result,state,fixture,configs,peer}=await probe({side,party});assert.ifError(result.error);assert.equal(state.created,true);assert.equal(state.watchClicks,1);assert.equal(state.readyClicks,2);assert.deepEqual(result.value,{f:fixture,configs,peer});
});

test('terminal fixture propagates journal confirmation failure without starting watch or READY',async()=>{
 const error=Error('controlled confirmation failure'),{result,state}=await probe({confirmationError:error});assert.equal(result.error,error);assert.equal(state.watchClicks,0);assert.equal(state.readyClicks,0);
});

test('terminal fixture propagates watch failure without requesting READY',async()=>{
 const error=Error('controlled watch failure'),{result,state}=await probe({watchError:error});assert.equal(result.error,error);assert.equal(state.watchClicks,1);assert.equal(state.readyClicks,0);
});

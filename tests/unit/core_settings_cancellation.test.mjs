import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const boundary={name:'prepareRefund',message:'invalid browser refund review'},cancelled={name:'prepareRefund',message:'Could not unlock the local wallet or the record has changed'};
const settingsSource=readFileSync(new URL('../helpers/wallet-core-settings-revocation.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'').replace(/^export /gm,'');
const inventorySource=readFileSync(new URL('../helpers/wallet-core-inventory-ui.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'').replace(/^export /gm,'');

async function cancellationProbe(mode='normal'){
 const parties=Object.fromEntries(['maker','taker'].map((name,i)=>[name,{id:name+'-wallet',unlock:'local-only',session:{session_id:name+'-session',role:i?'Participant':'Initiator'}}])),worlds=[];
 const pages=Object.fromEntries(Object.entries(parties).map(([name,actor])=>{
  const world={coreReceiptErrors:structuredClone(mode==='baseline'?[boundary,{name:'unrelated',message:'before cancellation'}]:[boundary]),fetch:async()=>{},cancelRequested:false,refundFinished:false};worlds.push(world);
  const complete=()=>{if(!world.cancelRequested||world.refundFinished)return;const extra=mode==='missing'?[]:mode==='unrelated'?[{...cancelled,name:'queueFunding'}]:mode==='message'?[{...cancelled,message:'another failure'}]:mode==='extra'?[cancelled,cancelled]:[cancelled];if(mode==='reordered')world.coreReceiptErrors.unshift(...extra);else world.coreReceiptErrors.push(...extra);world.refundFinished=true;world.coreReceiptAwait?.resolve();};world.complete=complete;
  const locator=id=>({id,async inputValue(){return 'original field';},async click(){if(id==='Unlock selected wallet')assert.equal(world.refundFinished,true,'cancellation did not finish before reopening');},async fill(){},async selectOption(){},filter(){return this;},async evaluate(fn){const e={id:id.slice(1),value:'original',dispatchEvent(){world.cancelRequested=true;}};return fn(e);}});
  return [name,{locator,getByRole:(role,o)=>locator(role==='button'?o.name:role),async evaluate(fn,arg){const code=String(fn);if(code.includes('getSigningHistory'))return {hash:'unchanged',signed_records:1};if(code.includes('return {role:snapshot.state.role'))return {role:actor.session.role,funding_released:true,secret_exposure_possible:false};const result=await new Function('window','globalThis','fetch','localStorage','coreReceiptErrors','coreReceiptAwait','input',`return (${code})(input);`)(world,world,world.fetch,{getItem:()=> 'original settings'},world.coreReceiptErrors,world.coreReceiptAwait,arg);return structuredClone(result);}}];
 }));
 const expect=value=>({async toHaveText(){},async toContainText(){},async toHaveCount(){},async toHaveValue(){},async toBeDisabled(){},async toBeEnabled(){},toBe:expected=>assert.equal(value,expected),toEqual:expected=>assert.deepEqual(value,expected)});
 expect.poll=callback=>({async toEqual(expected){for(const w of worlds)w.complete();assert.deepEqual(await callback(),expected);}});
 const helper=new Function('expect',settingsSource+'\nreturn revokeAndResumeCoreRefund;')(expect);const rows=await helper({pages,parties,configs:{bitcoin:{profile_json:'bitcoin profile'},purity:{profile_json:'purity profile'}},side:'BUY',initiator:'maker',fundings:[{txid:'first',wtxid:'first-w',chain:'bitcoin'},{txid:'second',wtxid:'second-w',chain:'purity'}],controlled:fn=>fn()});
 return {rows,worlds,parties};
}

test('settings revocation binds one completed cancellation to each original actor without clearing errors',async()=>{
 const {rows,worlds,parties}=await cancellationProbe();assert.equal(rows.length,2);
 for(const [i,name]of ['maker','taker'].entries()){const w=worlds[i];assert.deepEqual(w.coreReceiptErrors,[boundary,cancelled]);assert.deepEqual(w.coreSettingsCancellation,{wallet_id:parties[name].id,session_id:parties[name].session.session_id,field:i?'bitcoin-chain':'trading-relays',before:[boundary],after:[boundary,cancelled],completed:true});assert.equal(w.coreSettingsRefundAttempt.done,true);}
});

test('settings revocation rejects missing extra reordered unrelated and preexisting cancellation errors',async()=>{
 for(const mode of ['missing','extra','reordered','unrelated','message','baseline'])await assert.rejects(cancellationProbe(mode),error=>error.code==='ERR_ASSERTION'&&!error.message.includes('cancellation did not finish before reopening'),mode);
});

async function inventoryGate(resolution,settingsRevocation,errors,marker){
 const stopped=Symbol('inventory gate passed'),party={id:'maker-wallet',session:{session_id:'maker-session'}},page={async evaluate(fn){const code=String(fn);if(code.includes('getMakerState'))throw stopped;if(code.includes('coreSettingsCancellation'))return structuredClone(marker);if(code.includes('coreReceiptErrors'))return structuredClone(errors);throw Error('unexpected inventory gate read');}};
 const expect=value=>({toBe:expected=>assert.equal(value,expected),toEqual:expected=>assert.deepEqual(value,expected),toContain:expected=>assert.ok(value.includes(expected),'invalid resolution or source field')});const helper=new Function('expect',inventorySource+'\nreturn runCoreInventoryUI;')(expect);
 let error;try{await helper(page,party,{},resolution,'100000000',settingsRevocation);}catch(e){error=e;}return {passed:error===stopped,error};
}
const marker=()=>({wallet_id:'maker-wallet',session_id:'maker-session',field:'bitcoin-chain',before:[boundary],after:[boundary,cancelled],completed:true});

test('ordinary inventory keeps the exact original Settled and RefundConfirmed error requirements',async()=>{
 assert.equal((await inventoryGate('Settled',false,[],undefined)).passed,true);assert.equal((await inventoryGate('RefundConfirmed',false,[boundary],undefined)).passed,true);
 for(const [resolution,errors]of [['Settled',[cancelled]],['RefundConfirmed',[boundary,cancelled]],['RefundConfirmed',[]]])assert.equal((await inventoryGate(resolution,false,errors,marker())).error?.code,'ERR_ASSERTION');
});

test('settings inventory admits only the exact completed actor-bound cancellation and no extra errors',async()=>{
 assert.equal((await inventoryGate('RefundConfirmed',true,[boundary,cancelled],marker())).passed,true);
 for(const value of [undefined,null,{...marker(),wallet_id:'other'},{...marker(),session_id:'other'},{...marker(),field:'unknown'},{...marker(),completed:false},{...marker(),before:[]},{...marker(),after:[cancelled,boundary]},{...marker(),extra:true}])assert.equal((await inventoryGate('RefundConfirmed',true,[boundary,cancelled],value)).error?.code,'ERR_ASSERTION');
 for(const errors of [[boundary],[boundary,cancelled,cancelled],[cancelled,boundary]])assert.equal((await inventoryGate('RefundConfirmed',true,errors,marker())).error?.code,'ERR_ASSERTION');assert.equal((await inventoryGate('Settled',true,[boundary,cancelled],marker())).error?.code,'ERR_ASSERTION');
});

test('real Core inventory entry explicitly opts in only for the settings revocation fixture',async()=>{
 const line=readFileSync(new URL('../regtest/browser_wallet_funding.spec.mjs',import.meta.url),'utf8').split('\n').find(line=>line.includes('let inventoryUI='));assert.ok(line);const run=new Function('fixture','pages','parties','runCoreInventoryUI',`return (async()=>{${line}\nreturn inventoryUI;})();`),pages={maker:{}},parties={maker:{},context:{accept:{payload:{settlement:{}}},order:{payload:{amount:'100000000'}}}};
 for(const flag of [undefined,false,true]){let args;await run({inventory_ui:true,refund_mode:true,settings_revocation_mode:flag},pages,parties,(...values)=>{args=values;});assert.deepEqual(args.slice(0,5),[pages.maker,parties.maker,parties.context.accept.payload.settlement,'RefundConfirmed','100000000']);assert.equal(args[5]===true,flag===true);}
});

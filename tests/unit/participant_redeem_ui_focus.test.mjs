import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../helpers/wallet-participant-redeem-ui.mjs',import.meta.url),'utf8');
const declaration=source.slice(source.indexOf('export async function ')).replace('export ','');

function model(side='BUY',party='taker',{foregroundError,waitForForeground=false,setupError,dispatchAccepted=true}={}){
 const calls=[],fills=[],controlReads=[],context={},summary={txid:'public-first-redeem'},pages={};
 let foreground='taker',frontCalls=0,release;
 const foregroundGate=new Promise(resolve=>{release=resolve;});
 const firstChain=side==='BUY'?'bitcoin':'purity',secondChain=firstChain==='bitcoin'?'purity':'bitcoin';
 const service={fundingCalls:[{op:'electrum_redeem_broadcast',chain:secondChain,txid:'original-redeem-txid',raw:'original-redeem'}],setFundingSummary(value){assert.equal(value,summary);calls.push(['summary',value]);},mineFunding(...args){calls.push(['mine',...args]);return 'original-block';}};
 const firstParty=party,participantParty=party==='maker'?'taker':'maker';
 function page(name){
  const target={name,
   async bringToFront(){frontCalls++;calls.push(['foreground',name]);if(foregroundError)throw foregroundError;if(waitForForeground)await foregroundGate;foreground=name;},
   async evaluate(fn){return runInNewContext('('+fn.toString()+')()',{window:{firstRedeemSummary:summary,coreFirstRedeemDispatch:{completed:dispatchAccepted,state:'accepted'},coreFirstRedeemUiCompletion:{completed:true}}});},
   locator(selector){return {owner:name,selector,async click(){calls.push(['click',name,selector]);},async textContent(){return 'original-redeem-txid';},async fill(value){fills.push({owner:name,selector,value});}};},
   getByRole(role,options){return this.locator(role+':'+options.name);},
  };return target;
 }
 pages.maker=page('maker');pages.taker=page('taker');
 const fixture={firstPage:pages[firstParty],secondPage:pages[participantParty],firstChain,parties:{sentinel:'original-parties'},async hold(action){return action();}};
 const expect=value=>({
  async toContainText(text){assert.equal(value.selector,'#first-redeem-status');assert.ok(['Disclosure marker and redeem queue saved','reports receiving original exchange transactions'].includes(text));},
  toMatchObject(expected){assert.deepEqual(Object.fromEntries(Object.keys(expected).map(k=>[k,value[k]])),expected);},
  toEqual(expected){assert.deepEqual(value,expected);},
  async toBeEnabled(options){assert.equal(value.owner,participantParty);assert.deepEqual(options,{timeout:15000});controlReads.push(value.owner);},
  async toBeDisabled(){assert.equal(value.owner,firstParty);controlReads.push(value.owner);},
 });
 const provisionFirstRedeemUI=async(actualPage,actualContext,actualService,actualSide,actualParty,onLoaded)=>{
  assert.equal(actualPage,pages.maker);assert.equal(actualContext,context);assert.equal(actualService,service);assert.equal(actualSide,side);assert.equal(actualParty,party);assert.equal(typeof onLoaded,'function');if(setupError)throw setupError;return fixture;
 };
 const provision=new Function('expect','provisionFirstRedeemUI',declaration+';return provisionParticipantRedeemUI;')(expect,provisionFirstRedeemUI);
 return {run:()=>provision(pages.maker,context,service,side,party),calls,fills,controlReads,fixture,pages,summary,secondChain,participantParty,release,get foreground(){return foreground;},get frontCalls(){return frontCalls;}};
}

for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`participant ${side}/${party} fixture returns the real participant in the foreground`,async()=>{
 const m=model(side,party),result=await m.run();assert.equal(m.foreground,m.participantParty);assert.equal(m.frontCalls,1);assert.equal(result.participant,m.pages[m.participantParty]);assert.equal(result.participantParty,m.participantParty);assert.equal(result.parties,m.fixture.parties);assert.ok(m.fills.length>0&&m.fills.every(x=>x.owner===m.participantParty));assert.deepEqual(m.calls.filter(x=>x[0]==='mine'),[['mine',m.secondChain,'original-redeem','original-redeem-txid']]);assert.deepEqual(m.calls.filter(x=>x[0]==='summary'),[['summary',m.summary]]);
});

test('participant foreground failure keeps its original error and does not fill participant controls',async()=>{
 const error=Error('foreground sentinel'),m=model('BUY','taker',{foregroundError:error});await assert.rejects(m.run(),e=>e===error);assert.equal(m.frontCalls,1);assert.deepEqual(m.fills,[]);assert.deepEqual(m.controlReads,[]);
});

test('participant control setup waits for foreground completion',async()=>{
 const m=model('SELL','taker',{waitForForeground:true});let settled=false;const pending=m.run().finally(()=>{settled=true;});
 try{await new Promise(setImmediate);assert.equal(m.frontCalls,1);assert.equal(settled,false);assert.deepEqual(m.fills,[]);assert.deepEqual(m.controlReads,[]);}finally{m.release();await pending;}
 assert.equal(m.foreground,m.participantParty);assert.ok(m.fills.length>0);
});

test('an original first-leg setup failure cannot focus or initialise a participant',async()=>{
 const error=Error('original setup sentinel'),m=model('BUY','taker',{setupError:error});await assert.rejects(m.run(),e=>e===error);assert.equal(m.frontCalls,0);assert.deepEqual(m.calls,[]);assert.deepEqual(m.fills,[]);
});

test('an uncompleted original redeem dispatch cannot advance to participant setup',async()=>{
 const m=model('SELL','maker',{dispatchAccepted:false});await assert.rejects(m.run(),assert.AssertionError);assert.equal(m.frontCalls,0);assert.deepEqual(m.fills,[]);assert.deepEqual(m.calls.filter(x=>x[0]==='mine'),[]);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWalletRecoveryArchive as Archive} from '../../web/dist/local-wallet.js';
import {mountWalletRecoveryUI} from '../../web/dist/wallet-recovery-ui.js';

const wallet='a'.repeat(64),session='b'.repeat(64),archive='c'.repeat(64),parent='d'.repeat(64),root=wallet+'/'+session;
const keys={order:'order/'+root,funds:'signing/'+root+'/'+'1'.repeat(64),terminal:'receipt-signature/'+root+'/'+'2'.repeat(64),unknown:'future/'+root+'/opaque',parent:'maker-state/'+wallet+'/'+parent};
const flags={records_validated:false,source_latestness_verified:false,recovery_only:true,funds_authorized:false,signing_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,inventory_release_authorized:false,receipt_authorized:false,recovery_reactivated:false};
function reports(){
 const selected=[root,keys.order,keys.funds,keys.terminal,keys.unknown].sort(),common={archive_id:archive,wallet_id:wallet,session_id:session,...flags};
 const report=(kind,scope,reviewed,unresolved)=>({...common,format:'purity-local-wallet-recovery-'+kind+'-history-v1',[kind==='funds'?'funds_history_authenticated':kind==='terminal'?'terminal_history_authenticated':'market_history_authenticated']:true,scoped_rows:scope,reviewed_rows:reviewed.sort(),unreviewed_rows:scope.filter(k=>!reviewed.includes(k)),unresolved_count:unresolved});
 return {source:{archive_id:archive,wallet_id:wallet,session:{session_id:session},sdk_present:false,sdk_verified:false},market:report('market',selected,[root,keys.order],1),funds:report('funds',selected,[root,keys.funds],2),terminal:report('terminal',[...selected,keys.parent].sort(),[root,keys.terminal],3)};
}
async function until(predicate){for(let i=0;i<100;i++){if(predicate())return;await new Promise(setImmediate);}throw Error('UI model did not reach awaited callback');}
async function fixture(change){
 const prior=Object.fromEntries(['document','window','Option','fetch'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)])),originalOpen=Archive.open,elements=new Map(),calls=[],data=reports();change?.(data);
 class Element{value='';checked=false;disabled=false;files=[];options=[];textContent='';listeners=new Map();addEventListener(type,fn){this.listeners.set(type,fn);}replaceChildren(...values){this.options=values;this.value=values[0]?.value??'';}add(value){this.options.push(value);}}
 const get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};let network=0,closed=0;
 globalThis.document={getElementById:get};globalThis.window={addEventListener(){}};globalThis.Option=class{constructor(text,value){this.text=text;this.value=value;}};globalThis.fetch=()=>{network++;throw Error('readonly review attempted network');};
 const handle={id:archive,getSummary:async()=>({archive_id:archive}),listSessions:async()=>[{session_id:session,role:'Participant'}],close(){closed++;},reviewSession:async()=>{calls.push('source');return data.source;},reviewWalletHistory:async()=>{calls.push('funds');return data.funds;},reviewMarketHistory:async()=>{calls.push('market');if(data.marketWait)await data.marketWait;if(data.failMarket)throw Error('controlled market review refusal');return data.market;},reviewTerminalHistory:async()=>{calls.push('terminal');return data.terminal;}};
 Archive.open=async()=>handle;
 get('recovery-backup-key').value='11'.repeat(32);get('recovery-unlock-key').value='22'.repeat(32);get('recovery-archive-id').value=archive;
 const ui=mountWalletRecoveryUI({wallet:()=>undefined,settings:()=>({}),configs:()=>{throw Error('readonly review requested chain configs');},verifier:async()=>({})});
 get('recovery-open').onclick();await until(()=>get('recovery-announcement').textContent.includes('Archive authenticated and isolated'));get('recovery-session').value=session;get('recovery-session').onchange();
 return {data,calls,get,network:()=>network,closed:()=>closed,async review(){get('recovery-review').onclick();await until(()=>!get('recovery-review').disabled);},async close(){ui.clear();await new Promise(setImmediate);Archive.open=originalOpen;for(const [k,d]of Object.entries(prior)){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}}};
}

test('actual recovery UI combines authenticated domains without counting known records twice or dropping an extra parent',async()=>{
 const f=await fixture();try{await f.review();assert.deepEqual(f.calls,['source','funds','market','terminal']);assert.match(f.get('recovery-audit-summary').textContent,/Additional 2 unreviewed entries/);for(const text of ['Incomplete market records: 1','funding records: 2','terminal records: 3'])assert.ok(f.get('recovery-audit-summary').textContent.includes(text));assert.deepEqual(JSON.parse(f.get('recovery-market').textContent),f.data.market);assert.equal(f.network(),0);for(const id of ['recovery-migrate','recovery-authorize','recovery-refund-send','recovery-redeem-send'])assert.equal(f.get(id).disabled,true);}finally{await f.close();}
});

for(const kind of ['identity','partition','authority','missing-coverage'])test(`actual recovery UI rejects ${kind} metadata before showing an aggregate`,async()=>{
 const f=await fixture(data=>{if(kind==='identity')data.market.archive_id='e'.repeat(64);if(kind==='partition')data.terminal.unreviewed_rows.push(root);if(kind==='authority')data.funds.recovery_reactivated=true;if(kind==='missing-coverage')delete data.market.scoped_rows;});
 try{await f.review();assert.match(f.get('recovery-announcement').textContent,/Step incomplete/);for(const id of ['recovery-source','recovery-funds','recovery-market','recovery-terminal','recovery-audit-summary'])assert.equal(f.get(id).textContent,'');assert.equal(f.network(),0);assert.equal(f.get('recovery-migrate').disabled,true);}finally{await f.close();}
});

test('failed market review clears stale readonly results and does not publish a partial aggregate',async()=>{
 const f=await fixture(data=>data.failMarket=true);try{for(const id of ['recovery-source','recovery-funds','recovery-market','recovery-terminal','recovery-audit-summary'])f.get(id).textContent='stale';await f.review();assert.match(f.get('recovery-announcement').textContent,/Step incomplete/);for(const id of ['recovery-source','recovery-funds','recovery-market','recovery-terminal','recovery-audit-summary'])assert.equal(f.get(id).textContent,'');assert.equal(f.network(),0);}finally{await f.close();}
});

test('closing while market history is pending stops later reviewers and leaves every output cleared',async()=>{
 let release;const f=await fixture(data=>data.marketWait=new Promise(r=>release=r));try{f.get('recovery-review').onclick();await until(()=>f.calls.includes('market'));f.get('recovery-close').onclick();release();await new Promise(setImmediate);await new Promise(setImmediate);assert.deepEqual(f.calls,['source','funds','market']);for(const id of ['recovery-source','recovery-funds','recovery-market','recovery-terminal','recovery-audit-summary'])assert.equal(f.get(id).textContent,'');assert.equal(f.network(),0);assert.equal(f.closed(),1);}finally{release();await f.close();}
});

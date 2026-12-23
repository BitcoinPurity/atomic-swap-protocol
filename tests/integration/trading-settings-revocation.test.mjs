import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const source=readFileSync(new URL('../../web/dist/trading.js',import.meta.url),'utf8');
const controls=['fundingApproval','noticeApproval','refundApproval','firstRedeemApproval','participantApproval','feeApproval','inventoryApproval','terminalApproval','receiptApproval'];

function run(control,event) {
 const script=`
 import {SourceTextModule,SyntheticModule,createContext} from 'node:vm';
 import {parseTradingSettings} from './web/dist/trading-settings.js';
 import {parseSignetDemo} from './web/dist/signet-demo-state.js';
 class Element extends EventTarget {
  constructor(text='',value=''){super();this.value=value;this.textContent=text;this.disabled=false;this.checked=false;this.type='password';this.children=[];this.options=[];}
  replaceChildren(...children){this.children=children;this.options=children;}
  add(child){this.options.push(child);}
 }
 const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
 const settings=JSON.stringify({version:'1',network:'regtest',relays:['wss://relay-a.example/ws','wss://relay-b.example/ws'],bitcoin_chain:'https://bitcoin.example/api',purity_chain:'https://purity.example/api',bitcoin_profile:'11'.repeat(32),purity_profile:'22'.repeat(32)});
 const stored=new Map([['purity-trading-public-v1',settings]]),effects={wallet_closed:0,network:0};
 const window=new EventTarget();
 const document=Object.assign(new EventTarget(),{getElementById:get,querySelectorAll:()=>[],createElement:()=>new Element()});
 const location=new URL('http://127.0.0.1:18080/trading.html');
 const context=createContext({document,window,location,localStorage:{getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,v)},HTMLInputElement:Element,HTMLSelectElement:Element,HTMLTextAreaElement:Element,HTMLButtonElement:Element,Option:Element,AbortController,AbortSignal,Uint8Array,TextEncoder,TextDecoder,URL,Blob,crypto,setTimeout,clearTimeout,Event,console,__effects:effects,fetch:()=>{effects.network++;throw Error('unit event wiring must not query');}});
 const imports=new Map(),code=${JSON.stringify(source)};
 for(const match of code.matchAll(/^import \\{([^}]+)\\} from '([^']+)';/gm))imports.set(match[2],match[1].split(',').map(x=>x.trim().split(/\\s+as\\s+/)[0]));
 const stub=name=>name==='BrowserLocalWallet'?class{static async list(){return [];}}:name==='mainnet'?false:name==='parseTradingSettings'?parseTradingSettings:name==='parseSignetDemo'?parseSignetDemo:name.endsWith('Fields')?[]:name.startsWith('mount')?()=>({clear(){},refresh(){}}):function(){throw Error('unexpected imported call: '+name);};
 const instrument='\\nwallet={close(){globalThis.__effects.wallet_closed++;}};busy=true;watchRunning=true;watchController=new AbortController();${control}=new AbortController();walletKey.value="fixture-unlock";export const activeSignal=${control}.signal;export const watchedSignal=watchController.signal;export function inspect(){return {wallet_open:wallet!==undefined,busy,key_empty:walletKey.value==="",watch_running:watchRunning};}';
 const module=new SourceTextModule(code+instrument,{context});
 await module.link(specifier=>{const names=imports.get(specifier);if(!names)throw Error('unexpected dependency '+specifier);return new SyntheticModule(names,function(){for(const name of names)this.setExport(name,stub(name));},{context});});
 await module.evaluate();await new Promise(resolve=>setImmediate(resolve));
 const before=module.namespace.inspect();
 if(${JSON.stringify(event)}==='lock')get('wallet-lock').onclick();
 else {get('bitcoin-chain').value='https://edited.example/api';get('trading-settings').dispatchEvent(new Event('input'));}
 console.log(JSON.stringify({before,after:module.namespace.inspect(),action_aborted:module.namespace.activeSignal.aborted,watch_aborted:module.namespace.watchedSignal.aborted,stored_unchanged:stored.get('purity-trading-public-v1')===settings,effects}));
 `;
 const result=spawnSync(process.execPath,['--experimental-vm-modules','--input-type=module','-'],{input:script,encoding:'utf8',cwd:new URL('../../',import.meta.url),timeout:10000});
 assert.equal(result.status,0,result.stderr);
 return JSON.parse(result.stdout);
}

test('actual trading module lock revokes a pending funding approval in the event model',()=>{
 const result=run('fundingApproval','lock');
 assert.equal(result.action_aborted,true);
 assert.equal(result.watch_aborted,true);
 assert.equal(result.effects.wallet_closed,1);
});

for(const control of controls)test(`public settings input revokes pending ${control} without persisting draft settings`,()=>{
 const result=run(control,'input');
 assert.deepEqual(result.before,{wallet_open:true,busy:true,key_empty:false,watch_running:true});
 assert.equal(result.action_aborted,true);
 assert.equal(result.watch_aborted,true);
 assert.deepEqual(result.after,{wallet_open:false,busy:false,key_empty:true,watch_running:false});
 assert.equal(result.stored_unchanged,true);
 assert.deepEqual(result.effects,{wallet_closed:1,network:0});
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';

const require=createRequire(import.meta.url),module='../../target/wasm-node/purity_wasm.js';
const json=name=>JSON.parse(readFileSync(new URL('../../'+name,import.meta.url)));
/** Every page load starts from an instance without a selected network. */
const load=network=>{
 delete require.cache[require.resolve(module)];
 const wasm=require(module);
 if(network)wasm.select_public_network(network);
 return wasm;
};
const bitcoin=json('specs/chain-profiles/bitcoin-mainnet-boundary-headers.json').headers.slice(16).map(row=>row.header_hex);
const purity=json('specs/chain-profiles/purity-mainnet-activation-headers.json').headers.slice(16);
const headers={bitcoin,purity},chains=['bitcoin','purity'];
const {coinbases}=json('tests/fixtures/mainnet-coinbases-961638.json');
const time=raw=>Buffer.from(raw,'hex').readUInt32LE(68);
/** Authenticates recorded headers in a fresh instance and returns the path at their tip. */
const path=(wasm,chain,rows=headers[chain])=>{
 wasm.add_mainnet_headers(chain,'961637',rows.join(''),now);
 return wasm.BrowserSignetHeaderPath.from_mainnet_window(chain,String(961636+rows.length),rows.slice(-12).join(''));
};
const now=String(Math.max(...Object.values(headers).flat().map(time)));
const mtp=rows=>rows.slice(-11).map(time).sort((a,b)=>a-b)[5];
const seed=new Uint8Array(32).fill(7),nonce='07'.repeat(32);

test('one instance serves one network and defaults to Signet',()=>{
 const untouched=load();
 assert.equal(untouched.selected_public_network(),'signet');
 assert.throws(()=>untouched.select_public_network('mainnet'));
 untouched.select_public_network('signet');
 const mainnet=load('mainnet');
 assert.equal(mainnet.selected_public_network(),'mainnet');
 mainnet.select_public_network('mainnet');
 assert.throws(()=>mainnet.select_public_network('signet'));
 for(const name of ['','bitcoin','Mainnet','regtest','testnet'])assert.throws(()=>load().select_public_network(name));
});

test('mainnet wallets use their own keys and bc addresses while Signet stays unchanged',()=>{
 const main=load('mainnet'),signet=load('signet');
 const live=JSON.parse(main.derive_browser_signet_wallet_public(seed)),demo=JSON.parse(signet.derive_browser_signet_wallet_public(seed));
 assert.equal(live.network,'mainnet');assert.equal(demo.network,'signet');
 const keys=new Set();
 for(const chain of chains){
  assert.match(live[chain].address,/^bc1q[0-9a-z]{38}$/);assert.match(demo[chain].address,/^tb1q[0-9a-z]{38}$/);
  assert.equal(live[chain].activation_block_hash,JSON.parse(main.public_signet_market_profile()).profiles[chain].profile.identity.anchor_hash);
  keys.add(live[chain].pubkey);keys.add(demo[chain].pubkey);
 }
 assert.equal(keys.size,4);
 const a=JSON.parse(main.derive_signet_swap_public(seed,nonce)),b=JSON.parse(signet.derive_signet_swap_public(seed,nonce));
 assert.notEqual(a.identity_pubkey,b.identity_pubkey);
 assert.notEqual(JSON.stringify(a.bitcoin),JSON.stringify(b.bitcoin));
});

test('the mainnet market is bound to its own profiles, assets and context',()=>{
 const main=JSON.parse(load('mainnet').public_signet_market_profile()),signet=JSON.parse(load('signet').public_signet_market_profile());
 for(const chain of chains){
  const {profile,id}=main.profiles[chain];
  assert.equal(profile.network,'mainnet');assert.equal(profile.chain,chain);assert.equal(profile.identity.anchor_height,'961637');
  assert.equal(profile.identity.genesis_hash,'000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
  assert.notEqual(id,signet.profiles[chain].id);assert.notEqual(main.assets[chain].id,signet.assets[chain].id);
 }
 assert.notEqual(main.network_context,signet.network_context);
});

test('mainnet instances authenticate header pages and refuse every Signet import',()=>{
 for(const [chain,other] of [chains,[...chains].reverse()]){
  const wasm=load('mainnet'),all=headers[chain],Path=wasm.BrowserSignetHeaderPath;
  assert.equal(wasm.mainnet_header_height(chain),'961636');
  assert.throws(()=>wasm.mainnet_header_window(chain,'961637',12));
  assert.throws(()=>wasm.add_mainnet_headers(chain,'961638',all.slice(1).join(''),now));
  assert.throws(()=>wasm.add_mainnet_headers(other,'961637',all.join(''),now));
  const flipped=[...all];flipped[50]=flipped[50].slice(0,-2)+(flipped[50].endsWith('00')?'01':'00');
  assert.throws(()=>wasm.add_mainnet_headers(chain,'961637',flipped.join(''),now));
  assert.throws(()=>wasm.add_mainnet_headers(chain,'961637',all.join(''),String(Math.max(...all.map(time))-7201)));
  assert.equal(wasm.mainnet_header_height(chain),'961636');
  assert.equal(wasm.add_mainnet_headers(chain,'961637',all.slice(0,60).join(''),now),true);
  assert.throws(()=>wasm.add_mainnet_headers(chain,'961698',all.slice(61).join(''),now));
  assert.equal(wasm.mainnet_header_height(chain),'961696');
  wasm.add_mainnet_headers(chain,'961686',all.slice(49).join(''),now);
  wasm.add_mainnet_headers(chain,'961686',all.slice(49,60).join(''),now);
  assert.equal(wasm.mainnet_header_height(chain),'961737');
  assert.equal(wasm.mainnet_header_height(other),'961636');
  assert.equal(wasm.mainnet_header_window(chain,'961700',12),all.slice(52,64).join(''));
  for(const count of [64,101]){
   const at=Path.from_mainnet_window(chain,String(961636+count),all.slice(count-12,count).join('')),tip=JSON.parse(at.tip());
   assert.deepEqual([tip.network,tip.checkpoint_height,tip.height,tip.mtp],['mainnet','961636',String(961636+count),String(mtp(all.slice(0,count)))]);
   assert.equal(at.verified_block_hash('961638'),coinbases[chain].block_hash);
   at.free();
  }
  assert.throws(()=>Path.from_mainnet_window(chain,'961736',all.slice(-12).join('')));
  assert.throws(()=>Path.from_mainnet_window(chain,'961737',flipped.slice(45,57).join('')));
  assert.throws(()=>Path.from_mainnet_window(other,'961737',all.slice(-12).join('')));
  assert.throws(()=>Path.from_electrum_headers(chain,all.join('')));
  assert.throws(()=>Path.from_electrum_window(chain,'961737',all.slice(-12).join('')));
  const signet=load('signet');
  assert.throws(()=>signet.add_mainnet_headers(chain,'961637',all.join(''),now));
  assert.throws(()=>signet.mainnet_header_height(chain));
  assert.throws(()=>signet.BrowserSignetHeaderPath.from_mainnet_window(chain,'961648',all.slice(0,12).join('')));
 }
});

test('mainnet inclusion needs the recorded branch and exact position',()=>{
 const wasm=load('mainnet');
 for(const chain of chains){
  const at=path(wasm,chain),row=coinbases[chain];
  const check=(merkle=row.merkle,height='961638',tx=row.tx_hex)=>at.verify_inclusion(height,tx,merkle===null?undefined:JSON.stringify(merkle));
  assert.equal(check(),row.txid);
  assert.throws(()=>check(null));
  assert.throws(()=>check(row.merkle,'961639'));
  assert.throws(()=>check({...row.merkle,position:'1'}));
  assert.throws(()=>check({...row.merkle,position:0}));
  assert.throws(()=>check({...row.merkle,extra:true}));
  const first={tx_hex:row.tx_hex,branch:row.merkle.branch};
  assert.equal(check({...row.merkle,coinbase:first}),row.txid);
  for(const coinbase of [{...first,extra:true},{...first,tx_hex:'00'},{tx_hex:row.tx_hex}])assert.throws(()=>check({...row.merkle,coinbase}));
  assert.throws(()=>check({position:'0',branch:row.merkle.branch.slice(1)}));
  assert.throws(()=>check(coinbases[chain==='bitcoin'?'purity':'bitcoin'].merkle));
  at.free();
 }
});

test('mainnet script history accepts proven rows only',()=>{
 const wasm=load('mainnet');
 for(const chain of chains){
  const at=path(wasm,chain),row=coinbases[chain];
  const now=String(mtp(headers[chain])),script=coinbaseScript(row.tx_hex);
  const scan=entry=>{
   const scan=at.start_script_scan(script,'961637','7200',now);
   try{scan.load_electrum_history(JSON.stringify([entry]));return JSON.parse(scan.finish(now));}finally{scan.free();}
  };
  const entry={txid:row.txid,height:'961638',block_hash:row.block_hash,tx_hex:row.tx_hex,merkle:row.merkle};
  const result=scan(entry);
  assert.equal(result.network,'mainnet');assert.equal(result.matches[0].txid,row.txid);assert.equal(result.matches[0].confirmations,'100');
  const {merkle,...bare}=entry;
  assert.throws(()=>scan(bare));
  assert.throws(()=>scan({...entry,merkle:{...merkle,position:'2'}}));
  assert.throws(()=>at.start_script_scan(script,'961636','7200',now));
  at.free();
 }
});

test('mainnet input isolation proves both coinbases at the same height',()=>{
 for(const [chain,other] of [chains,[...chains].reverse()]){
  const wasm=load('mainnet'),a=path(wasm,chain);
  const b=path(wasm,other);
  // The recorded Purity headers end twelve days after the Bitcoin ones.
  const now=String(Math.max(...headers.bitcoin.map(time),...headers.purity.map(time))),age='2000000';
  const request={root_height:'961638',root_vout:'0',intended_coinbase:coinbases[chain].tx_hex,opposite_coinbase:coinbases[other].tx_hex,
   ancestry:[],outpoint_txid:coinbases[chain].txid,outpoint_vout:'0',intended_min_depth:'100',opposite_min_depth:'6',
   intended_max_age_seconds:age,opposite_max_age_seconds:age,
   intended_merkle:coinbases[chain].merkle,opposite_merkle:coinbases[other].merkle};
  const proof=JSON.parse(a.verify_input_isolation(b,now,JSON.stringify(request)));
  assert.equal(proof.network,'mainnet');assert.equal(proof.root_txid,coinbases[chain].txid);assert.equal(proof.opposite_coinbase_txid,coinbases[other].txid);
  const review=a.review_input_isolation(b,now,now,JSON.stringify(request));
  const view=JSON.parse(review.finish(now));
  assert.equal(view.network,'mainnet');assert.equal(view.source_authenticated,false);review.free();
  for(const field of ['intended_merkle','opposite_merkle']){
   const {[field]:_,...missing}=request;
   assert.throws(()=>a.verify_input_isolation(b,now,JSON.stringify(missing)));
   assert.throws(()=>a.verify_input_isolation(b,now,JSON.stringify({...request,[field]:{...request[field],position:'1'}})));
  }
  a.free();b.free();
 }
});

test('Signet rows refuse a Merkle claim',()=>{
 const wasm=load('signet'),activation=json('specs/chain-profiles/signet-activation-coinbases.json').purity;
 const path=wasm.BrowserSignetHeaderPath.from_electrum_headers('purity',activation.header_hex);
 const raw=coinbases.purity;
 assert.throws(()=>path.verify_inclusion('327022',raw.tx_hex,JSON.stringify(raw.merkle)));
 assert.equal(path.verify_inclusion('327022',raw.tx_hex,undefined),raw.txid);
 path.free();
});

/** First output script of a serialized coinbase whose output count fits one byte. */
function coinbaseScript(hex){
 const raw=Buffer.from(hex,'hex');let at=4;
 if(raw[at]===0)at+=2;
 at+=1+36;at+=1+raw[at];at+=4+1+8;
 return raw.subarray(at+1,at+1+raw[at]).toString('hex');
}

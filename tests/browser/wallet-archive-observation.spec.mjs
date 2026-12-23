import {electrumEvidence} from '../helpers/browser-chain.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
test('owned archive exposes isolated funding observation without a signer or secret override',async({page})=>{await loadTradingPage(page);expect(await page.evaluate(async()=>typeof (await import('/dist/local-wallet.js')).BrowserWalletRecoveryArchive.prototype.observeRecoveryFunding)).toBe('function');});
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {archivedPublicSpendSources} from '../helpers/archive-observation.mjs';
import {createRequire} from 'node:module';
import {hash} from '../helpers/browser-chain.mjs';

test('owned archived funding observes an indexed Electrum spend without contacting the other chain',async({page,context,browser})=>{
  test.setTimeout(360000);
  const service=await walletWatchServers(),destination=await browser.newContext();
  try{
    const sources=await archivedPublicSpendSources(page,context,service,'SELL','maker');
    const source=sources.find(value=>value.role==='Initiator');
    const {chain,configs}=source,branch=service.captureChain(chain),headers=branch.headers.map(hash);
    const row=operation=>{
      const request=service.fundingCalls.findLast(({op,chain:sourceChain,raw})=>
        op===operation&&sourceChain===chain&&branch.transactions.some(txs=>txs.includes(raw)));
      expect(request,operation).toBeDefined();
      const {raw}=request,block=branch.transactions.findIndex(txs=>txs.includes(raw))+1;
      return {txid:branch.txids[raw],wtxid:hash(raw),tx_hex:raw,
        location:{status:'confirmed',height:String(block),block_hash:headers[block],confirmations:String(headers.length-block)}};
    };
    const funding=row('electrum_funding_broadcast'),spender=row('electrum_redeem_broadcast'),height=Number(spender.location.height);
    const timestamps=branch.headers.slice(Math.max(0,height-11),height).map(header=>Buffer.from(header,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
    const parentMtp=String(timestamps[Math.floor(timestamps.length/2)]),now=String(Math.floor(Date.now()/1000));
    const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
    const verified=JSON.parse(wasm.verify_browser_chain(configs[chain].profile_json,
      JSON.stringify(electrumEvidence(branch.headers,now,[])),now,'30'));
    const tip={hash:verified.tip_hash,height:verified.height,mtp:verified.mtp,block_time:verified.block_time,
      chainwork:verified.chainwork,observed_at_utc:now};
    const p=await destination.newPage();
    await loadTradingPage(p);
    const result=await p.evaluate(async({source,headers,funding,spender,parentMtp,tip,now})=>{
      const wasm=await import('/wasm/purity_wasm.js');
      await wasm.default();
      const {BrowserWalletRecoveryArchive:Archive}=await import('/dist/local-wallet.js');
      const recovery=await Archive.import(source.settings,new Uint8Array(32).fill(84),
        Uint8Array.from(source.unlock.match(/../g),byte=>Number.parseInt(byte,16)),source.archive,wasm);
      await recovery.migrateSession(source.id,wasm,{approve:()=>true});
      const config=source.configs[source.chain],original=globalThis.fetch;
      let requests=[],legacy=false;
      globalThis.fetch=async(url,init)=>{
        if(url!==config.endpoint)throw Error('unexpected other chain request');
        const query=JSON.parse(init.body);
        requests.push(query);
        let result;
        switch(query.op){
          case 'tip': result={chain:'regtest',...(legacy?{}:{source:'electrum'}),bestblockhash:tip.hash,blocks:Number(tip.height)};break;
          case 'electrum_positions': result={tip,tip_hash:tip.hash,tip_height:tip.height,
            positions:query.heights.map(height=>({height,block_hash:headers[Number(height)]}))};break;
          case 'electrum_script_history': result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:query.script_pubkey,
            from_height:query.from_height,next_height:String(Number(tip.height)+1),transactions:[funding,spender].filter(tx=>
              Number(tx.location.height)>=Number(query.from_height)).map(tx=>({txid:tx.txid,tx_hex:tx.tx_hex,
                height:tx.location.height,block_hash:tx.location.block_hash}))};break;
          case 'electrum_outpoint': result={format:'regtest-electrum-outpoint-v1',tip,script_pubkey:query.script_pubkey,
            txid:query.txid,vout:query.vout,available:false,funding,spender,spend_parent_mtp:parentMtp};break;
          default: throw Error('unexpected funding observation operation '+query.op);
        }
        return new Response(JSON.stringify({version:'experimental-1',network:'regtest',profile:config.expected_profile_id,result}),
          {headers:{'content-type':'application/json'}});
      };
      try{
        const view=await recovery.observeRecoveryFunding(source.id,source.configs,wasm,{clock:()=>now}),electrumRequests=requests;
        legacy=true;requests=[];
        const unavailable=await recovery.observeRecoveryFunding(source.id,source.configs,wasm,{clock:()=>now});
        return {view,requests:electrumRequests,unavailable,legacyRequests:requests};
      }
      finally{globalThis.fetch=original;recovery.close();}
    },{source,headers,funding,spender,parentMtp,tip,now});
    expect(result.view).toMatchObject({funding_status:'confirmed_spent',chain_read_error:null,recovery_only:true,
      funds_authorized:false,broadcast_authorized:false,confirmed_public_knowledge:{source_txid:spender.txid,source_wtxid:spender.wtxid}});
    expect(result.requests.some(query=>query.op==='electrum_outpoint')).toBe(true);
    expect(result.requests.every(query=>['tip','electrum_positions','electrum_script_history','electrum_outpoint'].includes(query.op)&&!('raw' in query))).toBe(true);
    expect(result.unavailable).toMatchObject({chain_read_error:'CHAIN_READ_FAILED',funding_status:null,recovery_only:true});
    expect(result.legacyRequests).toEqual([{op:'tip'}]);
  }finally{await destination.close();service.close();}
});

for(const [side,initiator] of [['SELL','maker'],['BUY','maker'],['SELL','taker'],['BUY','taker']])test(`archived ${side}/${initiator} discovers original public spends without keys or other-chain service`,async({page,context,browser})=>{
 test.setTimeout(360000);const service=await walletWatchServers(),destination=await browser.newContext();try{const sources=await archivedPublicSpendSources(page,context,service,side,initiator),p=await destination.newPage();await loadTradingPage(p);const baseline=service.fundingCalls.length;for(const chain of ['bitcoin','purity'])service.setRecoveryIndex(chain);for(const [index,d] of sources.entries()){const result=await p.evaluate(async d=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserWalletRecoveryArchive:R}=await import('/dist/local-wallet.js'),h=await R.import(d.settings,new Uint8Array(32).fill(84),Uint8Array.from(d.unlock.match(/../g),x=>parseInt(x,16)),d.archive,w),m=await h.migrateSession(d.id,w,{approve:()=>true}),before=await m.swap.getRecoveryCheckpoint(),config=structuredClone(d.configs),network=globalThis.fetch;let writes=0;const verifier={...w,sign_wallet_swap_spend:()=>{throw Error('observation requested signature');}};config[d.chain==='bitcoin'?'purity':'bitcoin'].endpoint='http://127.0.0.1:1/offline-other';globalThis.fetch=async(url,init)=>{if(url!==config[d.chain].endpoint)throw Error('other chain network dependency');if(JSON.parse(init.body).raw)throw Error('observation uploaded raw');writes++;return network(url,init);};try{let invalidOptions=false,cancelled=false;const priorNetwork=writes,priorEpoch=(await m.swap.getRecoveryCheckpoint()).source_epoch;try{await h.observeRecoveryFunding(d.id,config,verifier,{secret_hex:'disallowed override'});}catch{invalidOptions=true;}try{await h.observeRecoveryFunding(d.id,config,verifier,{signal:AbortSignal.abort()});}catch{cancelled=true;}const noInvalidEffects=writes===priorNetwork&&(await m.swap.getRecoveryCheckpoint()).source_epoch===priorEpoch;const first=await h.observeRecoveryFunding(d.id,config,verifier),after=await m.swap.getRecoveryCheckpoint();let sourceGuardStopped=true;if(d.faults){const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-local-wallet-recovery-quarantine-v1',1);q.onsuccess=()=>resolve(q.result);q.onerror=reject;}),original=await new Promise(resolve=>{const tx=db.transaction('archives'),q=tx.objectStore('archives').get(h.id);tx.oncomplete=()=>resolve(q.result);}),write=value=>new Promise((resolve,reject)=>{const tx=db.transaction('archives','readwrite');tx.objectStore('archives').put(value,h.id);tx.oncomplete=resolve;tx.onabort=reject;}),encrypt=crypto.subtle.encrypt;let count=0,changed=false,denied=false;crypto.subtle.encrypt=async function(algorithm,...args){const result=await encrypt.call(this,algorithm,...args);if(new TextDecoder().decode(algorithm.additionalData??new Uint8Array()).startsWith('["Purity/BrowserJournal/v2"')&&++count===2){changed=true;await write({...original,archive:' '+original.archive});}return result;};try{await h.observeRecoveryFunding(d.id,config,verifier);}catch{denied=true;}finally{crypto.subtle.encrypt=encrypt;await write(original);db.close();}const preserved=await m.swap.withWriter(writer=>writer.read());sourceGuardStopped=denied&&changed&&preserved.snapshot.runtime.watch.round===first.round&&preserved.snapshot.private_material.observed_secret.secret_hash===first.confirmed_public_knowledge.secret_hash;}const blocked={...config,[d.chain]:{...config[d.chain],endpoint:'http://127.0.0.1:1/offline-own'}};const retained=await h.observeRecoveryFunding(d.id,blocked,verifier);h.close();const cold=await R.open(h.id,d.settings,new Uint8Array(32).fill(84),Uint8Array.from(d.unlock.match(/../g),x=>parseInt(x,16)),w);try{const again=await cold.observeRecoveryFunding(d.id,blocked,w);return {first,retained,again,invalidOptions,cancelled,noInvalidEffects,sourceGuardStopped,network: writes,epochAdvanced:BigInt(after.source_epoch)>BigInt(before.source_epoch),privateOutput:/"(?:secret_hex|preimage|signature_hex|raw_hex|signed_tx_hex|seed_hex|identity_key_hex)"\s*:/.test(JSON.stringify([first,retained,again]))};}finally{cold.close();}}finally{globalThis.fetch=network;h.close();}},{...d,faults:side==='SELL'&&initiator==='maker'&&index===0});expect(result.invalidOptions&&result.cancelled&&result.noInvalidEffects&&result.sourceGuardStopped).toBe(true);expect(result.first.confirmed_public_knowledge,JSON.stringify({role:d.role,chain:d.chain,error:result.first.chain_read_error,status:result.first.funding_status})).not.toBeNull();expect(result.first.role).toBe(d.role);expect(result.first.funding_status).toBe('confirmed_spent');expect(result.first.chain_read_error).toBeNull();expect(result.retained.chain_read_error).toBe('CHAIN_READ_FAILED');expect(result.retained.confirmed_public_knowledge).toEqual(result.first.confirmed_public_knowledge);expect(result.again.confirmed_public_knowledge).toEqual(result.first.confirmed_public_knowledge);expect(result.epochAdvanced).toBe(true);expect(result.privateOutput).toBe(false);if(d.role==='Initiator')expect(result.first.secret_exposure_possible&&result.retained.secret_exposure_possible&&result.again.secret_exposure_possible).toBe(true);for(const item of [result.first,result.retained,result.again]){expect(item.recovery_only).toBe(true);for(const key of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])expect(item[key]).toBe(false);}}
 expect(service.fundingCalls.length).toBe(baseline);
 }finally{await destination.close();service.close();}
});

import {provisionFundingPair} from '../helpers/wallet-funding-pair.mjs';
test('unfunded archive cannot start owned funding observation or query chain sources',async({page,browser})=>{test.setTimeout(120000);const service=await walletWatchServers(),destination=await browser.newContext();try{await provisionFundingPair(page,service);const d=await page.evaluate(async()=>{const f=walletFunding,t=makerAccept;return {settings:t.settings,id:f.id,configs:f.configs,unlock:f.wallet.id===t.maker.id?71:72,archive:await f.wallet.exportRecoveryArchive(new Uint8Array(32).fill(84))};}),p=await destination.newPage();await loadTradingPage(p);const r=await p.evaluate(async d=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserWalletRecoveryArchive:R}=await import('/dist/local-wallet.js'),h=await R.import(d.settings,new Uint8Array(32).fill(84),new Uint8Array(32).fill(d.unlock),d.archive,w);await h.migrateSession(d.id,w,{approve:()=>true});const fetcher=globalThis.fetch;let network=0,rejected=false;globalThis.fetch=async()=>{network++;throw Error('unfunded network request');};try{try{await h.observeRecoveryFunding(d.id,d.configs,w);}catch{rejected=true;}return {rejected,network};}finally{globalThis.fetch=fetcher;h.close();}},d);expect(r).toEqual({rejected:true,network:0});}finally{await destination.close();service.close();}});

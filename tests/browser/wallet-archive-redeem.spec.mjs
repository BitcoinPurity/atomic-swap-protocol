import {electrumEvidence} from '../helpers/browser-chain.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
test('archive public redeem has bounded signing sending and cold history APIs',async({page})=>{await loadTradingPage(page);const methods=await page.evaluate(async()=>{const {BrowserWalletRecoveryArchive:R}=await import('/dist/local-wallet.js');return ['stagePublicRedeem','sendPublicRedeem','readPublicRedeemHistory'].map(k=>typeof R.prototype[k]);});expect(methods).toEqual(['function','function','function']);});
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {archivedPublicSpendSources} from '../helpers/archive-observation.mjs';
import {checkOwnedArchiveRedeem} from '../helpers/owned-archive-redeem.mjs';
import {createRequire} from 'node:module';
import {hash} from '../helpers/browser-chain.mjs';

test('archived public redeem uses indexed Electrum observations and submits only the approved candidate',async({page,context,browser})=>{
 test.setTimeout(360000);
 const service=await walletWatchServers(),destination=await browser.newContext();
 try{
  let funded;
  const sources=await archivedPublicSpendSources(page,context,service,'SELL','maker',()=>{
   funded=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,service.captureChain(chain)]));
  });
  const source=sources.find(value=>value.role==='Participant');
  const own=source.chain,target=own==='bitcoin'?'purity':'bitcoin',now=String(Math.floor(Date.now()/1000));
  const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
  const index=(asset,branch,spent)=>{
   const headers=branch.headers.map(hash);
   const verified=JSON.parse(wasm.verify_browser_chain(source.configs[asset].profile_json,
    JSON.stringify(electrumEvidence(branch.headers,now,[])),now,'30'));
   const tip={hash:verified.tip_hash,height:verified.height,mtp:verified.mtp,block_time:verified.block_time,chainwork:verified.chainwork,observed_at_utc:now};
   const raws=service.fundingCalls.filter(call=>call.chain===asset&&['electrum_funding_broadcast','electrum_redeem_broadcast'].includes(call.op)).map(call=>call.raw);
   const row=raw=>{
    const height=branch.transactions.findIndex(txs=>txs.includes(raw))+1;
    expect(height).toBeGreaterThan(0);
    return {txid:branch.txids[raw],wtxid:hash(raw),tx_hex:raw,location:{status:'confirmed',height:String(height),
     block_hash:headers[height],confirmations:String(headers.length-height)}};
   };
   const funding=row(raws[0]),spender=spent?row(raws[1]):null;
   const height=spender?Number(spender.location.height):0;
   const times=branch.headers.slice(Math.max(0,height-11),height).map(header=>Buffer.from(header,'hex').readUInt32LE(68)).sort((a,b)=>a-b);
   return {tip,headers,funding,spender,parentMtp:spender?String(times[Math.floor(times.length/2)]):null};
  };
  const model={own:index(own,service.captureChain(own),true),target:index(target,funded[target],false)};
  const p=await destination.newPage();await loadTradingPage(p);
  const result=await p.evaluate(async({source,own,target,now,model})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();
   const {BrowserWalletRecoveryArchive:Archive}=await import('/dist/local-wallet.js');
   const archive=await Archive.import(source.settings,new Uint8Array(32).fill(84),
    Uint8Array.from(source.unlock.match(/../g),byte=>Number.parseInt(byte,16)),source.archive,w);
   await archive.migrateSession(source.id,w,{approve:()=>true});
   let selected='own',staged;
   const approvals=[],requests=[],original=globalThis.fetch;
   globalThis.fetch=async(url,init)=>{
    const config=source.configs[selected==='own'?own:target];
    if(url!==config.endpoint)throw Error('unexpected counterparty request');
    const query=JSON.parse(init.body),{tip,headers,funding,spender,parentMtp}=model[selected];
    const raw=typeof query.raw==='string';requests.push({op:query.op,raw,phase:selected});
    let result;
    switch(query.op){
     case 'tip': result={source:'electrum',chain:'regtest',blocks:Number(tip.height),bestblockhash:tip.hash};break;
     case 'electrum_positions': result={tip,tip_hash:tip.hash,tip_height:tip.height,
      positions:query.heights.map(height=>({height,block_hash:headers[Number(height)]}))};break;
     case 'electrum_script_history': result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:query.script_pubkey,
      from_height:query.from_height,next_height:String(Number(tip.height)+1),transactions:[funding,spender].filter(tx=>tx&&
       Number(tx.location.height)>=Number(query.from_height)).map(tx=>({txid:tx.txid,tx_hex:tx.tx_hex,
        height:tx.location.height,block_hash:tx.location.block_hash}))};break;
     case 'electrum_outpoint': result={format:'regtest-electrum-outpoint-v1',tip,txid:query.txid,vout:query.vout,
      script_pubkey:query.script_pubkey,available:!spender,funding,spender,spend_parent_mtp:parentMtp};break;
     case 'electrum_fee': result={format:'regtest-electrum-fee-v1',tip,requested_blocks:query.blocks,estimate:null};break;
     case 'electrum_redeem_broadcast':
      if(query.txid!==staged.txid||query.wtxid!==staged.wtxid||!String(approvals.at(-1)).startsWith('BROADCAST_'))throw Error('unexpected candidate or approval');
      result={state:'unknown',txid:query.txid};break;
     default: throw Error('unexpected archive operation '+query.op);
    }
    return new Response(JSON.stringify({version:'experimental-1',network:'regtest',profile:config.expected_profile_id,result}),
     {headers:{'content-type':'application/json'}});
   };
   const fee_policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false};
   const parameters_json=JSON.stringify({policy:{min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',
    confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_mempool:false,require_replacement:false},
    clock_uncertainty:'30',allow_refund_race:false,fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'546'});
   const accept=request=>{approvals.push(request.operation);return true;};
   try{
    const observed=await archive.observeRecoveryFunding(source.id,source.configs,w,{clock:()=>now});
    if(!observed.confirmed_public_knowledge)throw Error('original public knowledge missing');
    selected='target';
    staged=await archive.stagePublicRedeem(source.id,source.configs,w,{parameters_json,creation_height:model.target.funding.location.height,
     fee_policy,approve_stage:accept,approve_sign:accept,clock:()=>now});
    const outcome=await archive.sendPublicRedeem(source.id,source.configs,w,{fee_policy,max_fee_sat:'1000',
     approve_disclose:accept,approve_broadcast:accept,clock:()=>now});
    const history=await archive.readPublicRedeemHistory(source.id,w,{clock:()=>now});
    return {staged,outcome,requests,history};
   }finally{globalThis.fetch=original;archive.close();}
  },{source,own,target,now,model});
  expect(result.outcome).toMatchObject({result:{state:'unknown',txid:result.staged.txid},funds_authorized:false,recovery_reactivated:false});
  expect(result.requests.filter(request=>request.raw)).toEqual([{op:'electrum_redeem_broadcast',raw:true,phase:'target'}]);
  expect(result.history.sends).toHaveLength(1);
  expect(result.history.sends[0].attempts).toMatchObject([{op:'broadcast'}]);
 }finally{await destination.close();service.close();}
});

for(const [side,initiator] of [['SELL','maker'],['BUY','maker'],['SELL','taker'],['BUY','taker']])test(`owned archived public redeem ${side}/${initiator} both roles retain isolation with original keys`,async({page,context,browser})=>{
 test.setTimeout(360000);const service=await walletWatchServers(),destination=await browser.newContext();try{let funded;const sources=await archivedPublicSpendSources(page,context,service,side,initiator,async(f,rows)=>{funded=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,service.captureChain(chain)]));for(const d of rows){const owner=['maker','taker'].map(k=>f.parties[k].session).find(s=>s.session_id===d.id),own=d.role==='Initiator'?f.firstChain:f.firstChain==='bitcoin'?'purity':'bitcoin',target=own==='bitcoin'?'purity':'bitcoin';d.redeem_pubkey=owner[target].redeem_pubkey;d.creation_height=String(funded[target].tipHeight);}}),spent=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,service.captureChain(chain)])),p=await destination.newPage();await p.exposeFunction('restoreArchiveRedeemTarget',chain=>{service.restoreChain(chain,funded[chain]);service.setRecoveryIndex(chain);});await p.exposeFunction('setArchiveRedeemSummary',summary=>service.setFundingSummary(summary));await loadTradingPage(p);for(const [index,d] of sources.entries()){const faults=side==='SELL'&&initiator==='maker'&&index===0;for(const chain of ['bitcoin','purity'])service.restoreChain(chain,spent[chain]);service.setRecoveryIndex(d.chain);const r=await checkOwnedArchiveRedeem(p,{...d,faults});for(const key of ['sourceGuard','completionFailure','repeatBlocked','postDisclosureStop','missingKnowledgeRejected','denyStage','denySign','denyDisclosure','denyBroadcast','noSecret','materialOnly','intentCommitted','attemptsDurable','sdkAttemptDurable','coldSame','coldNoEffects','isolated'])expect(r[key],key).toBe(true);expect(r.privateHistory).toBe(false);expect(r.signs).toBe(faults?3:1);expect(r.stageOrder).toBe('STAGE,SIGN');expect(r.sendOrder).toBe('DISCLOSE,BROADCAST');expect(r.rawCalls).toEqual(['electrum_redeem_broadcast']);expect(r.sent.result.state).toBe(faults?'unknown':'accepted');expect(r.staged.leg).toBe(d.role==='Initiator'?'second':'first');expect(r.signatureStatuses.sort()).toEqual(faults?['intent','signed','staged']:['staged']);expect(r.sendStatuses.sort()).toEqual(faults?['approved','approved','approved','completed']:['approved','completed']);expect(r.sdkAttempts).toBe(1);expect(r.sdkDeliveries).toBe(1);}
 }finally{await destination.close();service.close();}
});

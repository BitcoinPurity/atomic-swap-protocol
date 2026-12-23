import {electrumEvidence} from '../helpers/browser-chain.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {inspectOwnedWorkspaceRecords} from '../helpers/workspace-records.mjs';
import {test,expect} from '@playwright/test';
test('archive exposes bounded owned refund staging sending and cold history',async({page})=>{await loadTradingPage(page);const found=await page.evaluate(async()=>{const {BrowserWalletRecoveryArchive:R}=await import('/dist/local-wallet.js');return ['stageRefund','sendRefund','readRefundHistory'].map(k=>typeof R.prototype[k]);});expect(found).toEqual(['function','function','function']);});
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionRefundUI} from '../helpers/wallet-refund-ui.mjs';
import {checkOwnedArchiveRefund} from '../helpers/owned-archive-refund.mjs';
import {createRequire} from 'node:module';
import {hash} from '../helpers/browser-chain.mjs';

test('owned archive signs and submits a mature refund through one Electrum service',async({page,context,browser})=>{
 test.setTimeout(240000);
 const service=await walletWatchServers(),destination=await browser.newContext();
 try{
  const setup=await provisionRefundUI(page,context,service,'SELL','maker');
  const actor=setup.parties.maker;
  const source=await setup.hold(()=>setup.pages.maker.evaluate(async actor=>{
   const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
   const {BrowserLocalWallet:Wallet}=await import('/dist/local-wallet.js');
   const settings=JSON.parse(localStorage.getItem('purity-trading-public-v1'));
   const wallet=await Wallet.open(actor.id,settings,Uint8Array.from(actor.unlock.match(/../g),byte=>Number.parseInt(byte,16)),wasm);
   try{return {id:actor.session.session_id,unlock:actor.unlock,settings,archive:await wallet.exportRecoveryArchive(new Uint8Array(32).fill(84)),now:String(Math.floor(Date.now()/1000))};}
   finally{wallet.close();}
  },actor));
  const chain=setup.firstChain,configs=setup.configs,branch=service.captureChain(chain),headers=branch.headers.map(hash);
  const raw=service.fundingCalls.find(request=>request.chain===chain&&request.op==='electrum_funding_broadcast').raw;
  const fundedAt=branch.transactions.findIndex(txs=>txs.includes(raw))+1;
  expect(fundedAt).toBeGreaterThan(0);
  const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
  const observed=JSON.parse(wasm.verify_browser_chain(configs[chain].profile_json,
   JSON.stringify(electrumEvidence(branch.headers,source.now,[])),source.now,'30'));
  const tip={hash:observed.tip_hash,height:observed.height,mtp:observed.mtp,block_time:observed.block_time,chainwork:observed.chainwork,observed_at_utc:source.now};
  const funding={txid:branch.txids[raw],wtxid:hash(raw),tx_hex:raw,location:{status:'confirmed',height:String(fundedAt),
   block_hash:headers[fundedAt],confirmations:String(Number(tip.height)-fundedAt+1)}};
  const target=await destination.newPage();
  await loadTradingPage(target);
  const result=await target.evaluate(async({source,chain,configs,tip,headers,funding})=>{
   const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
   const {BrowserWalletRecoveryArchive:Archive}=await import('/dist/local-wallet.js');
   const wallet=await Archive.import(source.settings,new Uint8Array(32).fill(84),
    Uint8Array.from(source.unlock.match(/../g),byte=>Number.parseInt(byte,16)),source.archive,wasm);
   await wallet.migrateSession(source.id,wasm,{approve:()=>true});
   const config=configs[chain],fetcher=globalThis.fetch,requests=[],approvals=[];
   let staged,legacy=true;
   globalThis.fetch=async(url,init)=>{
    if(url!==config.endpoint)throw Error('unexpected other chain request');
    const query=JSON.parse(init.body);requests.push({op:query.op,raw:typeof query.raw==='string'});
    let result;
    switch(query.op){
     case 'tip': result={...(legacy?{}:{source:'electrum'}),chain:'regtest',blocks:Number(tip.height),bestblockhash:tip.hash};break;
     case 'electrum_positions': result={tip,tip_hash:tip.hash,tip_height:tip.height,
      positions:query.heights.map(height=>({height,block_hash:headers[Number(height)]}))};break;
     case 'electrum_outpoint': result={format:'regtest-electrum-outpoint-v1',tip,txid:query.txid,vout:query.vout,
      script_pubkey:query.script_pubkey,available:true,funding,spender:null,spend_parent_mtp:null};break;
     case 'electrum_fee': result={format:'regtest-electrum-fee-v1',tip,requested_blocks:query.blocks,estimate:null};break;
     case 'electrum_refund_broadcast':
      if(query.txid!==staged.txid||query.wtxid!==staged.wtxid||approvals.at(-1)!=='BROADCAST_EMERGENCY_REFUND')throw Error('candidate or approval changed');
      result={state:'unknown',txid:query.txid};break;
     default: throw Error('unexpected refund operation '+query.op);
    }
    return new Response(JSON.stringify({version:'experimental-1',profile:config.expected_profile_id,network:'regtest',result}),
     {headers:{'content-type':'application/json'}});
   };
   const accept=request=>{approvals.push(request.operation);return true;};
   try{
    const prepare=()=>wallet.stageRefund(source.id,configs,wasm,{parameters:{fee_sat:'1000',local_fee_cap:'2000',local_min_net_amount:'546'},
     approve_stage:accept,approve_sign:accept,clock:()=>source.now});
    let legacyRejected=false;
    try{await prepare();}catch{legacyRejected=true;}
    const legacyRequests=requests.splice(0),legacyApprovals=approvals.splice(0);
    legacy=false;
    staged=await prepare();
    const response=await wallet.sendRefund(source.id,configs,wasm,{max_fee_sat:'2000',
     fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},
     approve_disclose:accept,approve_broadcast:accept,clock:()=>source.now});
    const history=await wallet.readRefundHistory(source.id,wasm);
    return {staged,response,requests,approvals,history,legacyRejected,legacyRequests,legacyApprovals};
   }finally{globalThis.fetch=fetcher;wallet.close();}
  },{source,chain,configs,tip,headers,funding});
  expect(result.response).toMatchObject({result:{state:'unknown',txid:result.staged.txid},funds_authorized:false,recovery_reactivated:false});
  expect(result.legacyRejected).toBe(true);
  expect(result.legacyRequests).toEqual([{op:'tip',raw:false}]);
  expect(result.legacyApprovals).toEqual([]);
  expect(result.requests.filter(request=>request.raw)).toEqual([{op:'electrum_refund_broadcast',raw:true}]);
  expect(result.history.sends).toHaveLength(1);
  expect(result.history.sends[0].attempts).toMatchObject([{op:'broadcast'}]);
 }finally{await destination.close();service.close();}
});

for(const [side,initiator] of [['SELL','maker'],['BUY','maker'],['SELL','taker'],['BUY','taker']])test(`owned archived ${side}/${initiator} first and second refund use original private keys without activation`,async({page,context,browser})=>{
 test.setTimeout(360000);const service=await walletWatchServers(),destination=await browser.newContext();try{const f=await provisionRefundUI(page,context,service,side,initiator),sources=[];await f.hold(async()=>{for(const name of ['maker','taker'])sources.push({...await f.pages[name].evaluate(async({actor,ctx})=>{const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserLocalWallet:Wallet}=await import('/dist/local-wallet.js'),settings=JSON.parse(localStorage.getItem('purity-trading-public-v1')),unlock=Uint8Array.from(actor.unlock.match(/../g),x=>parseInt(x,16)),wallet=await Wallet.open(actor.id,settings,unlock,w);try{const binding=await wallet.getBinding(actor.session.session_id),leg=actor.session.role==='Initiator'?'first':'second',chain=binding.terms[leg].chain_profile===binding.bitcoin_profile?'bitcoin':'purity',contracts=JSON.parse(w.validate_swap_agreement(JSON.stringify(ctx.order),JSON.stringify(ctx.take),JSON.stringify(ctx.accept),JSON.stringify(ctx.asset_limits),ctx.now_utc));return {settings,id:actor.session.session_id,unlock:actor.unlock,leg,chain,refund_pubkey:actor.session[chain].refund_pubkey,now:String(Math.floor(Date.now()/1000)),archive:await wallet.exportRecoveryArchive(new Uint8Array(32).fill(84)),lookup:{txid:document.getElementById('funding-txid').textContent,output:{amount_sat:binding.terms[leg].amount,script_pubkey:contracts[leg].script_pubkey,confirmations:'7',coinbase:false}}};}finally{wallet.close();}},{actor:f.parties[name],ctx:f.parties.context}),configs:f.configs});});for(const d of sources)service.setRecoveryIndex(d.chain,d.now);const p=await destination.newPage();await p.exposeFunction('setArchiveRefundSummary',summary=>service.setFundingSummary(summary));await loadTradingPage(p);for(const [index,d] of sources.entries()){const faults=side==='SELL'&&initiator==='maker'&&index===0,r=await checkOwnedArchiveRefund(p,{...d,faults});expect(r.signCalls).toBe(faults?2:1);expect(r.sendOrder).toBe('DISCLOSE,BROADCAST');expect(r.rawCalls).toEqual(['electrum_refund_broadcast']);expect(r.state).toBe(faults?'unknown':'accepted');expect(r.localSendStatuses.sort()).toEqual(faults?['approved','approved','completed','completed']:['approved','completed']);expect(r.sdkAttempts).toBe(1);expect(r.sdkDeliveries).toBe(1);for(const key of ['sourceStopped','sourceGuard','repeatBlocked','denyStage','denySign','denyDisclose','denyBroadcast','privateMaterialOnly','signRequestNoSecret','intentCommitted','attemptsDurable','sdkAttemptDurable','coldSame','coldNoSigning','coldNoRaw','coldNoEpoch','stillIsolated','epochAdvanced'])expect(r[key],key).toBe(true);const workspace=await inspectOwnedWorkspaceRecords(p,d);expect(workspace.opens).toBe(0);expect(workspace.unchanged&&workspace.samePacket&&workspace.coldSame).toBe(true);expect(workspace.review.sidecar_records_validated).toBe(true);expect(workspace.review.signatures.some(s=>s.kind==='refund'&&s.status==='staged'&&s.sdk_found)).toBe(true);expect(workspace.review.sends.some(s=>s.kind==='refund'&&s.result_state===(faults?'unknown':'accepted')&&s.sdk_delivery_matches>0)).toBe(true);expect(workspace.review.records_validated||workspace.review.runtime_restored||workspace.review.funds_authorized).toBe(false);}
 }finally{await destination.close();service.close();}
});

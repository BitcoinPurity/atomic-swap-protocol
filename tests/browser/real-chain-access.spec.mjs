import { test as base, expect } from '@playwright/test';
import {electrumAccess} from '../helpers/electrum-access.mjs';
import {config as chainConfig, profileId} from '../helpers/browser-chain.mjs';
import {localRecoveryOrigin} from '../helpers/recovery-origin.mjs';
import {recordBrowserRuntime} from '../helpers/browser-runtime.mjs';
import {verifyLiveWatchRoundRequests} from '../helpers/live-watch-requests.mjs';
import {observeOwnedQueryBodies} from '../helpers/owned-query-bodies.mjs';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
const test=base.extend({
  readerRuntime:[async({page,browser,browserName},use,info)=>{
    await page.goto('/');
    await recordBrowserRuntime(page,browser,browserName,info,'verified-reader-runtime');
    await use();
  },{auto:true}],
});
test('dual Electrum fee quotes use the selected source without a transaction preflight',async({page,baseURL},testInfo)=>{
  const cleanup=[];
  const fixtureContext={after:fn=>cleanup.push(fn)};
  const origin=new URL(baseURL).origin;
  try {
    const sources=await Promise.all([
      electrumAccess(fixtureContext,{chain:'bitcoin',origin,estimateSatPerKvb:1250}),
      electrumAccess(fixtureContext,{chain:'purity',origin,estimateSatPerKvb:null}),
    ]);
    const configs=sources.map(({endpoint,profile})=>({...chainConfig(endpoint),
      profile_json:JSON.stringify(profile),expected_profile_id:profileId(profile)}));
    await page.goto('/');
    const results=await page.evaluate(async configs=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
      const {BrowserChainBackend}=await import('/dist/chain-backend.js');
      return Promise.all(configs.map(async config=>{
        const requests=[],read=(url,options)=>{requests.push(JSON.parse(options.body));return fetch(url,options);};
        const reader=new BrowserChainBackend(config,wasm,read);
        const snapshot=await reader.getVerifiedSnapshot(),hint=await reader.getFundingSigningFeeHint(snapshot,'6');
        return {hint,requests,frozen:Object.isFrozen(hint)&&(hint.estimate===null||Object.isFrozen(hint.estimate))};
      }));
    }, configs);
    for(const [index,result] of results.entries()){
      expect(result.hint).toMatchObject({source:'electrum_fee_quote',requested_blocks:'6',
        tip_hash:sources[index].expectedTip,estimate:index===0?{blocks:'6',sat_per_kvb:'1250'}:null,
        funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
      expect(result.frozen).toBe(true);
      expect(result.requests.every(q=>!('raw' in q))).toBe(true);
      expect(result.requests.map(q=>q.op)).toEqual(['tip','electrum_positions','electrum_fee','tip']);
      expect(sources[index].calls.filter(method=>method==='blockchain.estimatefee')).toHaveLength(1);
      expect(sources[index].calls.every(method=>['server.version','blockchain.headers.subscribe','blockchain.block.header','blockchain.block.headers','blockchain.estimatefee'].includes(method))).toBe(true);
    }
    await testInfo.attach('verified-fee-policy-evidence',{body:JSON.stringify(results),contentType:'application/json'});
  } finally {
    for(const close of cleanup.reverse())await close();
  }
});
async function withElectrumBrowserIndexes(baseURL,run,{signingMatrix=false,unfundedWatch=false,fundingLifecycle=false}={}){
  const origin=new URL(baseURL).origin;
  const args=['tests/regtest/browser_electrum_isolation.py','--origin',origin];
  if(signingMatrix)args.push('--signing-matrix');
  if(unfundedWatch)args.push('--unfunded-watch');
  if(fundingLifecycle)args.push('--funding-lifecycle');
  const service=spawn('python3',args,{stdio:['pipe','pipe','pipe']});
  const closed=once(service,'close');
  const stdout=createInterface({input:service.stdout});
  let stderr='';
  service.stderr.on('data',chunk=>{stderr+=chunk;});
  service.stdin.on('error',()=>{});
  const lines=stdout[Symbol.asyncIterator]();
  const read=async()=>{
    const {value,done}=await lines.next();
    if(done){const [code]=await closed;throw Error(`Electrum fixture exited (${code}): ${stderr}`);}
    return JSON.parse(value);
  };
  let passed=false;
  try {
    const ready=await read();
    for(const chain of ready.chains)chain.config.expected_profile_id=profileId(JSON.parse(chain.config.profile_json));
    const result=await run(ready,origin,async action=>{
      service.stdin.write(JSON.stringify(action)+'\n');
      const result=await read();
      expect(result.action).toBe(action);
      return result;
    });
    passed=true;
    return result;
  }finally{
    service.stdin.end();
    const [code]=await closed;
    if(passed)expect(code,stderr).toBe(0);
  }
}

test('native Electrum fee scope binds an exact second funding candidate and refuses insufficient local fees',async({page,baseURL},testInfo)=>{
  await withElectrumBrowserIndexes(baseURL,async fixture=>{
    const source=readFileSync(new URL('../helpers/live-funding-policy.mjs',import.meta.url),'utf8');
    await page.route('**/test-live-funding-policy.mjs',route=>route.fulfill({contentType:'text/javascript',body:source}));await page.goto('/');
    const result=await page.evaluate(async fixture=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{readLiveFundingPolicy}=await import('/test-live-funding-policy.mjs');
      return readLiveFundingPolicy(fixture,BrowserChainBackend,wasm);
    },fixture);
    expect(result.success.review.txid).toBe(fixture.funding_review_case.expected_second.txid);
    expect(result.success.node_hint).toMatchObject({source:'electrum_fee_policy',mempool_acceptance:'not_requested',
      funds_authorized:false,broadcast_authorized:false});
    expect(result.rejected_fee).toBe(true);expect(result.consumed).toBe(1);expect(result.broadcast).toBe(false);
    await testInfo.attach('verified-funding-policy-evidence',{body:JSON.stringify(result),contentType:'application/json'});
  });
});
test('Electrum second candidate freezes before approval and reloads an encrypted journal without funding permission',async({page,baseURL},testInfo)=>{
  await withElectrumBrowserIndexes(baseURL,async fixture=>{
    const c=fixture.funding_review_case,terms=c.context.accept.payload.settlement,data={context:JSON.stringify(c.context),raw:JSON.stringify(c.request),actor:c.actor,namespace:'e6'.repeat(32),locators:c.input_locators,height:c.first_funding.height,
      configs:Object.fromEntries(['first','second'].map(name=>[name,fixture.chains.find(chain=>chain.config.expected_profile_id===terms[name].chain_profile).config]))};
    await page.goto('/');
    const before=await page.evaluate(async data=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
      const control=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(control.snapshot());control.free();
      const journal=await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:data.context,local_author_pubkey:data.actor},runtime:{},outbox:[]}),stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:10});let result;
        await watcher.run(async status=>{
          if(status.paused)throw Error('actual watch paused');const pair=[JSON.parse(data.raw).funding.initiator_ready,JSON.parse(data.raw).funding.participant_ready];
          await watcher.queueLocalReady(JSON.stringify(pair.find(e=>e.author_pubkey===data.actor)));await watcher.recordPeerReady(JSON.stringify(pair.find(e=>e.author_pubkey!==data.actor)));
          await watcher.freezeFunding(data.raw,data.locators,data.height);const current=await writer.read();
          await watcher.freezeFunding(data.raw,data.locators,data.height);const retried=await writer.read();if(retried.revision!==current.revision)throw Error('funding retry changed journal');
          if(current.snapshot.outbox.some(action=>action.kind==='BROADCAST_FUNDING'))throw Error('funding action created before approval');
          const fee={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:true};
          const approvals=[];
          await watcher.queueFunding(data.locators,fee,request=>{approvals.push(request.operation);return true;},data.height);
          result={before:(await writer.read()).snapshot,approvals,retry_unchanged:true};stop.abort();
        },stop.signal);return result;
      });}finally{journal.close();}
    },data);
    expect(before.before.private_material.frozen_funding.txid).toBe(c.expected_second.txid);expect(before.before.private_material.frozen_funding.wtxid).toBe(c.expected_second.wtxid);expect(before.before.state.funding_released).toBe(true);expect(before.before.outbox.filter(action=>action.kind==='BROADCAST_FUNDING')).toHaveLength(1);expect(before.approvals).toEqual(['QUEUE_FUNDING']);
    await page.reload();
    const after=await page.evaluate(async data=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
      const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(9)),stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:10});let denied=false;
        await watcher.run(async status=>{if(!status.paused||!status.recovery_only)throw Error('funding recovery reactivated');try{await watcher.freezeFunding(data.raw,data.locators,data.height);}catch{denied=true;}stop.abort();},stop.signal);
        return {after:(await writer.read()).snapshot,restore_denied:denied};
      });}finally{journal.close();}
    },data);
    expect(after.restore_denied).toBe(true);expect(after.after.private_material.frozen_funding).toEqual(before.before.private_material.frozen_funding);expect(after.after.state.recovery_only).toBe(true);expect(after.after.outbox).toEqual(before.before.outbox);
    await testInfo.attach('verified-funding-freeze-evidence',{body:JSON.stringify({...before,...after}),contentType:'application/json'});
  });
});
test('confirmed Electrum HTLC position gates the exact second browser funding review',async({page,baseURL},testInfo)=>{
  await withElectrumBrowserIndexes(baseURL,async fixture=>{
    const source=readFileSync(new URL('../helpers/live-funding-review.mjs',import.meta.url),'utf8');
    await page.route('**/test-live-funding-review.mjs',route=>route.fulfill({contentType:'text/javascript',body:source}));
    await page.goto('/');
    const result=await page.evaluate(async fixture=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
      const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{readLiveFundingReview}=await import('/test-live-funding-review.mjs');
      const result=await readLiveFundingReview(fixture,BrowserChainBackend,wasm);
      const changed=structuredClone(fixture);
      changed.funding_review_case.first_funding.height=String(BigInt(changed.funding_review_case.first_funding.height)-1n);
      let refused=false;
      try{await readLiveFundingReview(changed,BrowserChainBackend,wasm);}catch{refused=true;}
      return {...result,wrong_position_refused:refused};
    },fixture);
    expect(result.txid).toBe(fixture.funding_review_case.expected_second.txid);expect(result.wtxid).toBe(fixture.funding_review_case.expected_second.wtxid);
    expect(result.first_funding).toMatchObject({...fixture.funding_review_case.first_funding,notice_id:fixture.funding_review_case.request.first_notice.event_id});expect(result.wrong_position_refused).toBe(true);
    expect(result.inputs).toHaveLength(1);expect(result.inputs[0].outpoint_txid).toBe(fixture.funding_review_case.input_locators[0].outpoint_txid);
    expect(result.funds_authorized).toBe(false);expect(result.broadcast_authorized).toBe(false);expect(result.utxo_status).toBe('unknown');expect(result.mempool_status).toBe('unknown');
    await testInfo.attach('verified-funding-review-evidence',{body:JSON.stringify(result),contentType:'application/json'});
  });
});
test('browser rebuilds native signed funding bytes for both sides, roles and legs',async({page,baseURL},testInfo)=>{
  await withElectrumBrowserIndexes(baseURL,async fixture=>{
    const source=readFileSync(new URL('../helpers/live-funding.mjs',import.meta.url),'utf8');
    await page.route('**/test-funding-helper.mjs',route=>route.fulfill({contentType:'text/javascript',body:source}));
    await page.goto('/');
    const results=await page.evaluate(async candidates=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
      const {finalizeLiveFunding}=await import('/test-funding-helper.mjs');
      return candidates.map(candidate=>{
        const built=JSON.parse(wasm.build_swap_funding(JSON.stringify(candidate.context),JSON.stringify(candidate.request)));
        const rebuilt=finalizeLiveFunding({...candidate,built},wasm);
        const tampered=structuredClone(candidate);
        const signature=tampered.signatures[0].signature_hex;
        tampered.signatures[0].signature_hex=signature.slice(0,-2)+'02';
        let signature_refused=false;
        try{finalizeLiveFunding(tampered,wasm);}catch{signature_refused=true;}
        return {...rebuilt,unsigned_tx_hex:built.unsigned_tx_hex,signature_refused};
      });
    },fixture.funding_candidates);
    expect(results.map(({side,initiator,leg})=>[side,initiator,leg])).toEqual(
      ['BUY','SELL'].flatMap(side=>['maker','taker'].flatMap(initiator=>['first','second'].map(leg=>[side,initiator,leg]))));
    for(const [i,result] of results.entries()){
      const candidate=fixture.funding_candidates[i];
      expect(result.unsigned_tx_hex).toBe(candidate.built.unsigned_tx_hex);
      expect(result.final).toMatchObject({...candidate.expected,funds_authorized:false,broadcast_authorized:false});
      expect(result.signature_refused).toBe(true);
    }
    await testInfo.attach('verified-funding-candidate-evidence',{body:JSON.stringify(results),contentType:'application/json'});
  },{signingMatrix:true});
});

for (const chain of ['bitcoin','purity']) for (const kind of ['root','descendant']) {
  test(`native Electrum gateway reads isolated ${chain} ${kind} and discovers its script history`, async ({page,baseURL}, testInfo) => {
    await withElectrumBrowserIndexes(baseURL,async (ready,origin)=>{
      const requestBodies=await observeOwnedQueryBodies(page,ready.chains.map(c=>c.config.endpoint));
      const requests=[];
      page.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/v1/query'))requests.push(request);});
      const source=readFileSync(new URL('../helpers/live-browser-chain.mjs',import.meta.url),'utf8');
      await page.route('**/test-live-helper.mjs',route=>route.fulfill({contentType:'text/javascript',body:source}));
      await page.goto('/');
      const result=await page.evaluate(async ({manifest,chain,kind})=>{
        const wasm=await import('/wasm/purity_wasm.js');await wasm.default();
        const {BrowserChainBackend}=await import('/dist/chain-backend.js');
        const {readLiveEvidence}=await import('/test-live-helper.mjs');
        return readLiveEvidence(manifest,chain,kind,BrowserChainBackend,wasm);
      },{manifest:ready,chain,kind});
      const selected=ready.chains.find(c=>c.chain===chain),target=selected[kind];
      expect(result).toMatchObject({funds_authorized:false,frozen:true,
        ancestry:{source:'electrum',outpoint_txid:target.txid,outpoint_vout:target.vout},
        consumption:{chain_status:'no_confirmed_spend',creation_height:target.height,
          creation_block_hash:target.block_hash,amount_sat:target.amount_sat},
      });
      expect(result.discovery.matches).toEqual(expect.arrayContaining([expect.objectContaining({
        txid:target.txid,vout:target.vout,creation_height:target.height,
        creation_block_hash:target.block_hash,amount_sat:target.amount_sat,
      })]));
      expect(result.discovery.matches).toEqual(expect.arrayContaining([expect.objectContaining({
        txid:selected.spent_root.txid,vout:'0',chain_status:'spent',
        spend:expect.objectContaining({txid:selected.descendant.txid,block_hash:selected.descendant.block_hash}),
      })]));
      if(kind==='descendant')expect(result.spent_root_rejected).toBe(true);
      const operations=[];
      for(const request of requests){
        const headers=await request.allHeaders();
        expect(headers.cookie).toBeUndefined();
        expect(headers.authorization).toBeUndefined();
        expect(headers.referer).toBeUndefined();
        expect(headers.origin).toBe(origin);
        const body=requestBodies.postDataJSON(request);
        expect(body.raw).toBeUndefined();
        operations.push(body.op);
      }
      expect(operations).toEqual(expect.arrayContaining(['electrum_coinbase','electrum_outpoint','electrum_script_history']));
      expect(operations.every(op=>['tip','electrum_positions','electrum_coinbase','electrum_outpoint','electrum_script_history'].includes(op))).toBe(true);
      expect(operations.length).toBeLessThanOrEqual(32);
      requestBodies.assertComplete();
      await testInfo.attach('verified-chain-evidence',{body:JSON.stringify(result),contentType:'application/json'});
    });
  });
}

test('dual Electrum gateways support continuous browser watch and durable single READY across reload',async({page,baseURL},testInfo)=>{
  await withElectrumBrowserIndexes(baseURL,async(fixture,origin)=>{
    const {context,request:{funding}}=fixture.funding_review_case;
    const {order,accept}=context,readies=[funding.initiator_ready,funding.participant_ready];
    const configs=Object.fromEntries(['first','second'].map(name=>[name,fixture.chains.find(c=>c.config.expected_profile_id===accept.payload.settlement[name].chain_profile).config]));
    const data={context,actor:order.author_pubkey,own:readies.find(e=>e.author_pubkey===order.author_pubkey),peer:readies.find(e=>e.author_pubkey!==order.author_pubkey),namespace:'c4'.repeat(32),configs};
    const requestBodies=await observeOwnedQueryBodies(page,fixture.chains.map(c=>c.config.endpoint));
    const requests=[],requestRounds=[];let requestOffset=0;
    page.on('request',r=>{if(r.url().endsWith('/v1/query'))requests.push(r);});
    await page.exposeFunction('recordLiveWatchRound',(phase,round)=>{
      const trace={phase,round,requests:requests.slice(requestOffset).filter(request=>request.method()==='POST').map(request=>({url:request.url(),query:requestBodies.postDataJSON(request)}))};
      requestRounds.push(trace);requestOffset=requests.length;
    });
    await page.goto('/');
    const before=await page.evaluate(async({context,actor,own,peer,namespace,configs})=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
      const raw=JSON.stringify(context),control=new wasm.BrowserSwapState(raw,actor),meta=JSON.parse(control.snapshot());control.free();
      const journal=await BrowserSwapJournal.create(namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:raw,local_author_pubkey:actor},runtime:{},outbox:[]});let rounds=0,installedBeforeReady=false;const stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm)])),watcher=new BrowserSwapWatcher(writer,raw,actor,wasm,readers,{interval_ms:10});
        await watcher.run(async status=>{rounds++;if(status.paused)throw Error('live read failed');
          if(rounds===1){const current=await writer.read();installedBeforeReady=['first','second'].every(name=>current.snapshot.runtime.watch.legs[name].last!==null);if(!installedBeforeReady)throw Error('READY before watch');await watcher.queueLocalReady(JSON.stringify(own));await watcher.recordPeerReady(JSON.stringify(peer));}
          await window.recordLiveWatchRound('before',rounds);
          if(rounds===3)stop.abort();
        },stop.signal);
        const {state,runtime,outbox,trade_id,agreement_id}=(await writer.read()).snapshot;return {rounds,installedBeforeReady,active:watcher.active,state,runtime,outbox,trade_id,agreement_id};
      });}finally{journal.close();}
    },data);
    expect(before.rounds).toBe(3);expect(before.installedBeforeReady).toBe(true);expect(before.state.ready_sent).toBe(true);expect(before.state.peer_ready).toBe(true);expect(before.state.recovery_only).toBe(false);expect(before.runtime.peer_ready_json).toBe(JSON.stringify(data.peer));
    for(const name of ['first','second']){expect(before.runtime.watch.legs[name].last.tip_hash).toBe(fixture.chains.find(c=>c.config.expected_profile_id===configs[name].expected_profile_id).tip_hash);expect(before.runtime.watch.legs[name].last.matches).toEqual([]);}
    await page.reload();
    const after=await page.evaluate(async({context,actor,own,namespace,configs})=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
      const journal=await BrowserSwapJournal.open(namespace,new Uint8Array(32).fill(9));let rounds=0,readyDenied=false;const stop=new AbortController();
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm)])),watcher=new BrowserSwapWatcher(writer,JSON.stringify(context),actor,wasm,readers,{interval_ms:10});
        await watcher.run(async status=>{rounds++;if(!status.paused)throw Error('automatic recovery activation');await window.recordLiveWatchRound('after',rounds);try{await watcher.queueLocalReady(JSON.stringify(own));}catch{readyDenied=true;}if(rounds===2)stop.abort();},stop.signal);
        const {state,runtime,outbox,trade_id,agreement_id}=(await writer.read()).snapshot;return {rounds,readyDenied,active:watcher.active,state,runtime,outbox,trade_id,agreement_id};
      });}finally{journal.close();}
    },data);
    expect(after.rounds).toBe(2);expect(after.readyDenied).toBe(true);expect(after.state.recovery_only).toBe(true);expect(after.state.peer_ready).toBe(true);expect(after.runtime.peer_ready_json).toBe(before.runtime.peer_ready_json);expect(after.outbox).toEqual(before.outbox);expect(after.runtime.watch.round).toBe('5');
    expect(requestRounds.map(({phase,round})=>({phase,round}))).toEqual([{phase:'before',round:1},{phase:'before',round:2},{phase:'before',round:3},{phase:'after',round:1},{phase:'after',round:2}]);
    expect(requestOffset).toBe(requests.length);
    expect(requests.every(r=>r.method()==='OPTIONS'||r.method()==='POST'&&['tip','electrum_positions','electrum_script_history'].includes(requestBodies.postDataJSON(r).op))).toBe(true);
    for(const request of requests){const h=await request.allHeaders();expect(h.cookie).toBeUndefined();expect(h.authorization).toBeUndefined();expect(h.referer).toBeUndefined();expect(h.origin).toBe(origin);}
    expect(before.outbox.filter(action=>action.kind==='READY')).toHaveLength(1);
    requestBodies.assertComplete();
    await testInfo.attach('verified-watcher-evidence',{body:JSON.stringify({before,after,own:data.own,peer:data.peer,settlement:accept.payload.settlement,request_rounds:requestRounds}),contentType:'application/json'});
    const watchChains=fixture.chains.map(chain=>{
      const leg=Object.values(before.runtime.watch.legs).find(leg=>leg.chain_profile===chain.config.expected_profile_id);
      return {...chain,birthday_height:leg.birthday_height,script_pubkey:leg.script_pubkey};
    });
    for(const trace of requestRounds)verifyLiveWatchRoundRequests(trace,watchChains);
  },{unfundedWatch:true});
});

test('Electrum preserves uncertain delivery and reconciles exact confirmations rollback reinclusion and reload',async({page,baseURL},testInfo)=>{
  test.setTimeout(120000);
  await withElectrumBrowserIndexes(baseURL,async(fixture,_origin,control)=>{
    const c=fixture.funding_review_case,terms=c.context.accept.payload.settlement;
    const data={context:JSON.stringify(c.context),actor:c.actor,raw:JSON.stringify(c.request),locators:c.input_locators,height:c.first_funding.height,namespace:'f8'.repeat(32),
      configs:Object.fromEntries(['first','second'].map(name=>[name,fixture.chains.find(chain=>chain.config.expected_profile_id===terms[name].chain_profile).config])),
      policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false},
      own:JSON.stringify(c.request.funding.participant_ready),peer:JSON.stringify(c.request.funding.initiator_ready)};
    const requestBodies=await observeOwnedQueryBodies(page,fixture.chains.map(c=>c.config.endpoint));
    const broadcast_requests=[];let forwarded_txid;
    await page.route('**/v1/query',async route=>{
      const outgoing=route.request();if(outgoing.method()==='OPTIONS'){await route.continue();return;}
      const request=requestBodies.postDataJSON(outgoing);if(request.op!=='electrum_funding_broadcast'){await route.continue();return;}
      broadcast_requests.push(request);const response=await route.fetch({postData:requestBodies.rawBody(outgoing)}),envelope=await response.json();
      expect(envelope.result).toEqual({state:'accepted',txid:c.expected_second.txid});forwarded_txid=envelope.result.txid;
      await route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'injected response loss after Electrum accepted'})});
    });
    await page.goto('/');
    const before=await page.evaluate(async data=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
      const state=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(state.snapshot());state.free();
      const journal=await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:data.context,local_author_pubkey:data.actor},runtime:{},outbox:[]});
      const stop=new AbortController(),approved_operations=[];
      try{return await journal.withWriter(async writer=>{
        let at_network;
        const fetcher=async(url,options)=>{if(JSON.parse(options.body).op==='electrum_funding_broadcast'){at_network=(await writer.read()).snapshot;if(!at_network.private_material.funding_attempt_1)throw Error('attempt not durable before network');}return fetch(url,options);};
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,fetcher)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:10});let outcome;
        await watcher.run(async status=>{
          if(status.paused)throw Error('live funding watch paused');await watcher.queueLocalReady(data.own);await watcher.recordPeerReady(data.peer);await watcher.freezeFunding(data.raw,data.locators,data.height);
          await watcher.queueFunding(data.locators,data.policy,r=>{approved_operations.push(r.operation);return true;},data.height);
          outcome=await watcher.dispatchFunding(data.locators,data.policy,r=>{approved_operations.push(r.operation);return true;},data.height);stop.abort();
        },stop.signal);const current=await writer.read();return {before:current.snapshot,revision:current.revision,epoch:writer.epoch,outcome,approved_operations,at_network};
      });}finally{journal.close();}
    },data);
    expect(before.outcome).toEqual({state:'unknown',txid:c.expected_second.txid});
    expect(before.approved_operations).toEqual(['QUEUE_FUNDING','BROADCAST_FUNDING']);
    expect(broadcast_requests).toEqual([{op:'electrum_funding_broadcast',raw:c.request.candidate.signed_tx_hex,
      txid:c.expected_second.txid,wtxid:c.expected_second.wtxid,
      expected_tip_hash:fixture.chains.find(chain=>chain.config.endpoint===data.configs.second.endpoint).tip_hash}]);
    expect(forwarded_txid).toBe(c.expected_second.txid);
    expect(before.at_network.private_material.funding_attempt_1).toEqual(before.before.private_material.funding_attempt_1);
    expect(before.before.private_material.funding_attempt_1.action_id).toBe('funding:'+c.expected_second.txid);expect(before.before.outbox[1].acknowledged).toBe(false);
    await page.reload();
    const after=await page.evaluate(async data=>{
      const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
      const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(9)),stop=new AbortController();let restore_approvals=0,denied=0;
      try{return await journal.withWriter(async writer=>{
        const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:10});
        await watcher.run(async status=>{
          if(!status.paused||!status.recovery_only)throw Error('funding recovery reactivated');
          for(const method of ['queueFunding','dispatchFunding'])try{await watcher[method](data.locators,data.policy,()=>{restore_approvals++;return true;},data.height);}catch{denied++;}
          stop.abort();
        },stop.signal);return {after:(await writer.read()).snapshot,restore_denied:denied===2,restore_approvals};
      });}finally{journal.close();}
    },data);
    expect(after.restore_denied).toBe(true);expect(after.restore_approvals).toBe(0);expect(after.after.private_material).toEqual({...before.before.private_material,recovery_origin:localRecoveryOrigin(before.before,before.revision,before.epoch)});expect(after.after.outbox).toEqual(before.before.outbox);expect(broadcast_requests).toHaveLength(1);
    await testInfo.attach('verified-funding-dispatch-evidence',{body:JSON.stringify({...before,...after,broadcast_requests,forwarded_txid}),contentType:'application/json'});
    const observationResult={before:after.after,stages:[],broadcast_requests};
    let fundingPosition=null,firstFundingPosition;
    for(const stage of ['confirmed','removed','reincluded','reopened']){
      if(stage!=='reopened'){
        const indexed=await control({confirmed:'confirm',removed:'remove',reincluded:'reinclude'}[stage]);
        expect(indexed).toMatchObject(c.expected_second);fundingPosition=indexed.position;
        if(stage==='confirmed')firstFundingPosition=fundingPosition;
        if(stage==='reincluded'){
          expect(fundingPosition.height).toBe(firstFundingPosition.height);
          expect(fundingPosition.block_hash).not.toBe(firstFundingPosition.block_hash);
        }
      }
      await page.reload();
      const result=await page.evaluate(async data=>{
        const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
        const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(9)),stop=new AbortController();let approvals=0,denied=0,paused,recovery_only;
        try{return await journal.withWriter(async writer=>{
          const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:10});
          await watcher.run(async status=>{
            paused=status.paused;recovery_only=status.recovery_only;if(!paused||!recovery_only)throw Error('confirmation reactivated recovery');
            for(const method of ['queueFunding','dispatchFunding'])try{await watcher[method](data.locators,data.policy,()=>{approvals++;return true;},data.height);}catch{denied++;}
            stop.abort();
          },stop.signal);return {snapshot:(await writer.read()).snapshot,paused,recovery_only,denied,approvals};
        });}finally{journal.close();}
      },data);
      expect(result.snapshot.runtime.funding_observation.status).toBe(stage==='removed'?'not_observed':'confirmed_no_confirmed_spend');expect(result.approvals).toBe(0);expect(result.denied).toBe(2);
      const observation=result.snapshot.runtime.funding_observation;
      expect(observation).toMatchObject({source:'electrum',...c.expected_second,
        funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
      if(fundingPosition)expect(observation.funding).toMatchObject({
        txid:c.expected_second.txid,confirmed_wtxid:c.expected_second.wtxid,
        creation_block_hash:fundingPosition.block_hash,creation_height:String(fundingPosition.height),confirmations:'1',
      });
      else expect(observation.funding).toBeNull();
      expect(result.snapshot.state.secret_exposure_possible).toBe(false);expect(result.snapshot.state.settled).toBe(false);expect(result.snapshot.outbox).toEqual(before.before.outbox);
      expect(result.snapshot.runtime.funding_confirmation_lost).toBe(stage!=='confirmed');expect(broadcast_requests).toHaveLength(1);observationResult.stages.push({stage,...result});
    }
    expect(observationResult.stages[3].snapshot.private_material).toEqual(observationResult.stages[2].snapshot.private_material);
    await testInfo.attach('verified-funding-observation-evidence',{body:JSON.stringify(observationResult),contentType:'application/json'});
    const publicSecretResult={broadcast_count:broadcast_requests.length,stages:[]};
    let indexedSpend,firstSpend;
    for(const stage of ['observed','removed','reincluded','reopened']){
      if(stage!=='reopened'){
        const indexed=await control({observed:'spend',removed:'remove_spend',reincluded:'reinclude_spend'}[stage]);
        if(stage==='observed')firstSpend=indexed;
        if(stage==='reincluded'){
          expect(indexed.position.height).toBe(firstSpend.position.height);
          expect(indexed.position.block_hash).not.toBe(firstSpend.position.block_hash);
        }
        if(indexed.position)indexedSpend=indexed;
      }
      await page.reload();
      const result=await page.evaluate(async({data,baseline})=>{
        const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
        const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(9)),stop=new AbortController();let approvals=0,denied=0,paused,recovery_only;
        const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',typeof value==='string'?Uint8Array.from(value.match(/../g),b=>parseInt(b,16)):new TextEncoder().encode(JSON.stringify(value))))).map(b=>b.toString(16).padStart(2,'0')).join('');
        try{return await journal.withWriter(async writer=>{
          const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:10});
          await watcher.run(async status=>{paused=status.paused;recovery_only=status.recovery_only;for(const method of ['queueFunding','dispatchFunding'])try{await watcher[method](data.locators,data.policy,()=>{approvals++;return true;},data.height);}catch{denied++;}stop.abort();},stop.signal);
          const snapshot=(await writer.read()).snapshot,material=snapshot.private_material,secret=material.observed_secret;
          if(!secret||!material.funding_spend_1)throw Error('public secret not durably observed');
          const count=Object.keys(material).filter(k=>k.startsWith('funding_spend_')).length,record=material['funding_spend_'+count],source=material.funding_spend_1,o=record.funding_observation,spend=o.funding.spend;
          return {funding_status:snapshot.runtime.funding_observation.status,public_secret_observed:snapshot.runtime.public_secret_observed,
            secret_matches:await digest(secret.secret_hex)===record.secret_hash,
            source_binding:secret.source_txid===source.spending_txid&&secret.source_wtxid===source.spending_wtxid&&secret.source_block_hash===source.funding_observation.funding.spend.block_hash,
            raw_binding:(await digest(await digest(record.spending_tx_hex))).match(/../g).reverse().join('')===record.spending_wtxid&&o.txid===baseline.private_material.frozen_funding.txid&&o.wtxid===baseline.private_material.frozen_funding.wtxid,
            paused,recovery_only,approvals,denied,settled:snapshot.state.settled,secret_exposure_possible:snapshot.state.secret_exposure_possible,
            old_material_unchanged:Object.entries(baseline.private_material).every(([k,v])=>JSON.stringify(v)===JSON.stringify(material[k])),outbox_unchanged:JSON.stringify(snapshot.outbox)===JSON.stringify(baseline.outbox),
            first_secret_digest:await digest(secret),first_spend_digest:await digest(source),spend_history_count:count,
            last_record:{spending_txid:record.spending_txid,spending_wtxid:record.spending_wtxid,raw_sha256:await digest(record.spending_tx_hex),funding_txid:o.txid,funding_wtxid:o.wtxid,source_block:spend.block_hash,source_height:spend.height,spend_parent_mtp:record.spend_parent_mtp,branch:record.branch,agreed_payment:record.agreed_payment,secret_hash:record.secret_hash}};
        });}finally{journal.close();}
      },{data,baseline:after.after});
      expect(result.public_secret_observed).toBe(true);expect(result.secret_matches).toBe(true);expect(result.settled).toBe(false);expect(result.secret_exposure_possible).toBe(false);expect(result.paused).toBe(true);expect(result.recovery_only).toBe(true);expect(result.approvals).toBe(0);expect(result.denied).toBe(2);expect(result.last_record.agreed_payment).toBe(false);expect(result.last_record.branch).toBe('unknown');expect(broadcast_requests).toHaveLength(1);
      expect(result.funding_status).toBe(stage==='removed'?'confirmed_no_confirmed_spend':'confirmed_spent');
      expect(result.spend_history_count).toBe(['observed','removed'].includes(stage)?1:2);
      expect(result.last_record).toMatchObject({spending_txid:indexedSpend.txid,spending_wtxid:indexedSpend.wtxid,
        source_block:indexedSpend.position.block_hash,source_height:String(indexedSpend.position.height)});
      if(stage!=='observed'){
        for(const key of ['first_secret_digest','first_spend_digest'])expect(result[key]).toBe(publicSecretResult.stages[0][key]);
      }
      publicSecretResult.stages.push({stage,...result});
    }
    requestBodies.assertComplete();
    await testInfo.attach('verified-public-secret-evidence',{body:JSON.stringify(publicSecretResult),contentType:'application/json'});


  },{fundingLifecycle:true});
});

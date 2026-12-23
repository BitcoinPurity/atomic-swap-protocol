import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionReadyPair} from '../helpers/wallet-ready-pair.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
test('owned active watch exposes funding preparation without implicitly approving or broadcasting',async({page})=>{
 const {configs}=await provisionReadyPair(page,service);const r=await page.evaluate(async configs=>{const t=makerAccept,stop=new AbortController();let api;await t.maker.runSwapWatch(t.child.session_id,configs,{signal:stop.signal,clock:()=>t.context.now_utc,observe:async(s,a)=>{api=typeof a.prepareFunding;stop.abort();}});return api;},configs);expect(r).toBe('function');
});
import {provisionFundingPair} from '../helpers/wallet-funding-pair.mjs';
import {fundingPolicy} from '../helpers/funding-review.mjs';
test('Electrum wallet approves signing and queues without disclosure, then submits only the approved funding',async({page})=>{
  test.setTimeout(180000);
  const {configs}=await provisionFundingPair(page,service);
  let broadcasts=0;
  for(const [chain,config] of Object.entries(configs)){
    const branch=service.captureChain(chain),height=String(branch.tipHeight),hashes=branch.headers.map(hash);
    const times=branch.headers.slice(-11).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68));
    const tip={hash:hashes.at(-1),height,mtp:String([...times].sort((a,b)=>a-b)[Math.floor(times.length/2)]),block_time:String(times.at(-1)),
      chainwork:(BigInt(height)*2n+2n).toString(16).padStart(64,'0'),observed_at_utc:String(times.at(-1)+1)};
    const coinbase=at=>{
      const raw=branch.transactions[Number(at)-1][0],id=hash(raw);
      return {txid:id,wtxid:id,tx_hex:raw,location:{status:'confirmed',block_hash:hashes[Number(at)],height:at,
        confirmations:String(BigInt(height)-BigInt(at)+1n)}};
    };
    await page.route(config.endpoint,async route=>{
      if(route.request().method()!=='POST')return route.continue();
      const request=route.request().postDataJSON();
      let result;
      switch(request.op){
        case 'tip': result={chain:'regtest',source:'electrum',bestblockhash:tip.hash,blocks:branch.tipHeight};break;
        case 'electrum_positions': result={tip_hash:tip.hash,tip_height:height,tip,positions:request.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};break;
        case 'electrum_script_history': result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:request.script_pubkey,
          from_height:request.from_height,next_height:String(BigInt(height)+1n),transactions:[]};break;
        case 'electrum_coinbase': result={format:'regtest-electrum-coinbase-v1',tip,transaction:coinbase(request.height)};break;
        case 'electrum_outpoint': {
          const funding=coinbase('2'),available=request.txid===funding.txid;
          result={format:'regtest-electrum-outpoint-v1',tip,txid:request.txid,vout:request.vout,script_pubkey:request.script_pubkey,
            available,funding:available?funding:null,spender:null,spend_parent_mtp:null};break;
        }
        case 'electrum_fee': expect(request.raw).toBeUndefined();result={format:'regtest-electrum-fee-v1',requested_blocks:request.blocks,tip,
          estimate:{blocks:request.blocks,sat_per_kvb:'1000'}};break;
        case 'electrum_funding_broadcast':expect(hash(request.raw)).toBe(request.wtxid);broadcasts++;result={state:'unknown',txid:request.txid};break;
        default: throw Error(`unexpected indexed funding request ${request.op}`);
      }
      return route.fulfill({json:{version:'experimental-1',profile:profileId(branch.profile),network:'regtest',result}});
    });
  }
  const observed=await page.evaluate(async policy=>{
    const f=walletFunding,stop=new AbortController();let signing,quote,prepared,queued,delivered,disclosures=0;
    await f.runSwapWatch({signal:stop.signal,observe:async(_status,actions)=>{
      const binding=await f.wallet.getBinding(f.id),asset=binding.terms.first.chain_profile===binding.bitcoin_profile?'bitcoin':'purity',locators=f.locators[asset];
      prepared=await actions.prepareFunding({locators,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:q=>{
        signing=q.input_evidence[0].ancestry.source;quote=q.fee_hint.source;return true;
      }});
      const fee_policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'5000',require_estimate:true};
      queued=await actions.queueFunding({locators,fee_policy,approve:q=>q.operation==='QUEUE_FUNDING',approveDisclosure:()=>{throw Error('queued Electrum funding disclosed');}});
      delivered=await actions.dispatchFunding({locators,fee_policy,approve:q=>q.operation==='BROADCAST_FUNDING',approveDisclosure:()=>{disclosures++;return true;}});
      stop.abort();
    }});
    return {signing,quote,prepared,queued,delivered,disclosures,history:(await f.wallet.getFundingDisclosures(f.id)).map(row=>row.attempts.map(a=>a.op))};
  },fundingPolicy);
  expect(observed.signing).toBe('electrum');
  expect(observed.quote).toBe('electrum_fee_quote');
  expect(observed.queued.action_id).toBe('funding:'+observed.prepared.txid);
  expect(observed.delivered).toEqual({state:'unknown',txid:observed.prepared.txid});
  expect(observed.disclosures).toBe(1);
  expect(observed.history).toEqual([['broadcast']]);
  expect(broadcasts).toBe(1);
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`owned first funding ${side}/${initiator} uses mature session inputs and freezes with no broadcast`,async({page})=>{
 test.setTimeout(60000);await provisionFundingPair(page,service,side,initiator);
 const r=await page.evaluate(async policy=>{const f=walletFunding,stop=new AbortController();let result,approval;await f.runSwapWatch({signal:stop.signal,clock:()=>f.now,observe:async(s,a)=>{await a.receiveReady(f.urls);const binding=await f.wallet.getBinding(f.id),chain=binding.terms.first.chain_profile===binding.bitcoin_profile?'bitcoin':'purity';result=await a.prepareFunding({locators:f.locators[chain],fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:q=>{approval=q;return true;}});stop.abort();}});const state=await f.journal.withWriter(async w=>(await w.read()).snapshot),history=await f.wallet.getSigningHistory(f.id);return {result,operation:approval.operation,proofs:approval.input_evidence.length,policy:approval.policy,signatureCount:history.entries.length,signed:history.entries[0].status,frozen:state.private_material.frozen_funding.txid,queued:state.private_material.queued_funding??null,broadcast:state.outbox.some(a=>a.kind==='BROADCAST_FUNDING'),exposed:state.state.secret_exposure_possible};},fundingPolicy);
 expect(r.operation).toBe('SIGN_FUNDING');expect(r.proofs).toBe(1);expect(r.policy).toEqual(fundingPolicy);expect(r.signatureCount).toBe(1);expect(r.signed).toBe('signed');expect(r.frozen).toBe(r.result.txid);expect(r.queued).toBeNull();expect(r.broadcast||r.exposed).toBe(false);expect(r.result.broadcast_authorized).toBe(false);
});
test('funding refusal preserves READY pair and creates no signature or frozen candidate',async({page})=>{
 test.setTimeout(60000);await provisionFundingPair(page,service);const r=await page.evaluate(async policy=>{const f=walletFunding,stop=new AbortController();let result,approvals=0;await f.runSwapWatch({signal:stop.signal,clock:()=>f.now,observe:async(s,a)=>{await a.receiveReady(f.urls);result=await a.prepareFunding({locators:f.locators.purity,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:()=>{approvals++;return false;}});stop.abort();}});return f.journal.withWriter(async w=>{const s=(await w.read()).snapshot;return {result,approvals,history:(await f.wallet.getSigningHistory(f.id)).entries.length,frozen:s.private_material.frozen_funding??null,ready:s.state.ready_sent&&s.state.peer_ready};});},fundingPolicy);expect(r).toEqual({result:null,approvals:1,history:0,frozen:null,ready:true});
});
test('foreign session input is rejected before approval or signing',async({page})=>{
 test.setTimeout(60000);await provisionFundingPair(page,service);const r=await page.evaluate(async policy=>{const f=walletFunding,stop=new AbortController();let denied=false,approvals=0;await f.runSwapWatch({signal:stop.signal,clock:()=>f.now,observe:async(s,a)=>{await a.receiveReady(f.urls);try{await a.prepareFunding({locators:[{...f.locators.purity[0],root_height:'1',outpoint_txid:makerAccept.request.inputs[0].txid}],fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:()=>{approvals++;return true;}});}catch{denied=true;}stop.abort();}});return {denied,approvals,history:(await f.wallet.getSigningHistory(f.id)).entries.length};},fundingPolicy);expect(r).toEqual({denied:true,approvals:0,history:0});
});
test('source changed during funding consent prevents signing and freezing',async({page})=>{
 test.setTimeout(60000);await provisionFundingPair(page,service);const r=await page.evaluate(async policy=>{const t=makerAccept,f=walletFunding,db=await new Promise(resolve=>{const q=indexedDB.open('purity-local-wallet-sessions-v1',1);q.onsuccess=()=>resolve(q.result);}),slot='maker-state/'+t.maker.id+'/'+t.pub.session_id,source=await new Promise(resolve=>{const q=db.transaction('sessions').objectStore('sessions').get(slot);q.onsuccess=()=>resolve(q.result);}),set=v=>new Promise(resolve=>{const tx=db.transaction('sessions','readwrite');tx.objectStore('sessions').put(v,slot);tx.oncomplete=resolve;}),stop=new AbortController();let denied=false;try{await f.runSwapWatch({signal:stop.signal,clock:()=>f.now,observe:async(s,a)=>{await a.receiveReady(f.urls);try{await a.prepareFunding({locators:f.locators.purity,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:async()=>{await set({...source,iv:'01'.repeat(12)});return true;}});}catch{denied=true;}stop.abort();}});}finally{await set(source);db.close();}return f.journal.withWriter(async w=>({denied,history:(await f.wallet.getSigningHistory(f.id)).entries.length,frozen:(await w.read()).snapshot.private_material.frozen_funding??null}));},fundingPolicy);expect(r).toEqual({denied:true,history:0,frozen:null});
});
test('cold observer cannot prepare funding or request signing consent',async({page})=>{
 test.setTimeout(60000);await provisionFundingPair(page,service);const r=await page.evaluate(async policy=>{const f=walletFunding,first=new AbortController();await f.runSwapWatch({signal:first.signal,observe:()=>first.abort()});await f.wallet.openSwapJournal(f.id);const stop=new AbortController();let denied=false,approvals=0;await f.wallet.runSwapWatch(f.id,f.configs,{signal:stop.signal,clock:()=>f.now,observe:async(s,a)=>{try{await a.prepareFunding({locators:f.locators.purity,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:()=>{approvals++;return true;}});}catch{denied=true;}stop.abort();}});return {denied,approvals,history:(await f.wallet.getSigningHistory(f.id)).entries.length};},fundingPolicy);expect(r).toEqual({denied:true,approvals:0,history:0});
});
test('funding signing intent write failure cannot freeze a candidate',async({page})=>{
 test.setTimeout(60000);await provisionFundingPair(page,service);const r=await page.evaluate(async policy=>{const f=walletFunding,add=IDBObjectStore.prototype.add,stop=new AbortController();let denied=false,approved=0;try{await f.runSwapWatch({signal:stop.signal,clock:()=>f.now,observe:async(s,a)=>{await a.receiveReady(f.urls);IDBObjectStore.prototype.add=function(v,...args){if(v?.format==='purity-local-wallet-signing-v1'){this.transaction.abort();throw Error('controlled funding intent failure');}return add.call(this,v,...args);};try{await a.prepareFunding({locators:f.locators.purity,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:()=>{approved++;return true;}});}catch{denied=true;}IDBObjectStore.prototype.add=add;stop.abort();}});}finally{IDBObjectStore.prototype.add=add;}return f.journal.withWriter(async w=>({denied,approved,history:(await f.wallet.getSigningHistory(f.id)).entries.length,frozen:(await w.read()).snapshot.private_material.frozen_funding??null}));},fundingPolicy);expect(r).toEqual({denied:true,approved:1,history:0,frozen:null});
});
test('lack of a durable peer READY rejects funding before consent',async({page})=>{
 const {configs}=await provisionReadyPair(page,service);const r=await page.evaluate(async({configs,policy})=>{const t=makerAccept,stop=new AbortController();let denied=false,approvals=0;await t.maker.runSwapWatch(t.child.session_id,configs,{signal:stop.signal,clock:()=>t.context.now_utc,observe:async(s,a)=>{await a.queueReady({expires_seconds:'300',approve:()=>true});try{await a.prepareFunding({locators:[{root_height:'1',root_vout:'0',outpoint_txid:'44'.repeat(32),outpoint_vout:'0',steps:[]}],fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:()=>{approvals++;return true;}});}catch{denied=true;}stop.abort();}});return {denied,approvals,history:(await t.maker.getSigningHistory(t.child.session_id)).entries.length};},{configs,policy:fundingPolicy});expect(r).toEqual({denied:true,approvals:0,history:0});
});
test('expired funding consent leaves no signing record or frozen candidate',async({page})=>{
 test.setTimeout(60000);await provisionFundingPair(page,service);const r=await page.evaluate(async policy=>{const f=walletFunding,stop=new AbortController();let now=BigInt(f.now),denied=false,approved=0;const clock=()=>String(now);await f.wallet.runSwapWatch(f.id,f.configs,{signal:stop.signal,clock,observe:async(s,a)=>{await a.queueReady({expires_seconds:'300',approve:()=>true});await a.sendReady(f.urls,{approve:()=>true});const peer=new AbortController();await f.peerWallet.runSwapWatch(f.peerId,f.configs,{signal:peer.signal,clock,observe:async(ps,pa)=>{await pa.queueReady({expires_seconds:'300',approve:()=>true});await pa.receiveReady(f.urls);await pa.sendReady(f.urls,{approve:()=>true});peer.abort();}});await a.receiveReady(f.urls);try{await a.prepareFunding({locators:f.locators.purity,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:()=>{approved++;now+=30n;return true;}});}catch{denied=true;}stop.abort();}});return f.journal.withWriter(async w=>({denied,approved,history:(await f.wallet.getSigningHistory(f.id)).entries.length,frozen:(await w.read()).snapshot.private_material.frozen_funding??null}));},fundingPolicy);expect(r).toEqual({denied:true,approved:1,history:0,frozen:null});
});
test('source mutation after strict signing intent retains approved-only intent without a frozen candidate',async({page})=>{
 test.setTimeout(60000);await provisionFundingPair(page,service);const r=await page.evaluate(async policy=>{const t=makerAccept,f=walletFunding,db=await new Promise(resolve=>{const q=indexedDB.open('purity-local-wallet-sessions-v1',1);q.onsuccess=()=>resolve(q.result);}),slot='maker-state/'+t.maker.id+'/'+t.pub.session_id,source=await new Promise(resolve=>{const q=db.transaction('sessions').objectStore('sessions').get(slot);q.onsuccess=()=>resolve(q.result);}),add=IDBObjectStore.prototype.add,stop=new AbortController();let changed=false,denied=false;try{await f.runSwapWatch({signal:stop.signal,clock:()=>f.now,observe:async(s,a)=>{IDBObjectStore.prototype.add=function(v,...args){if(v?.format==='purity-local-wallet-signing-v1'&&!changed){changed=true;const tx=this.transaction,prior=tx.oncomplete;tx.oncomplete=function(e){const mutation=db.transaction('sessions','readwrite');mutation.objectStore('sessions').put({...source,iv:'01'.repeat(12)},slot);return prior.call(this,e);};}return add.call(this,v,...args);};try{await a.prepareFunding({locators:f.locators.purity,fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',policy,approve:()=>true});}catch{denied=true;}IDBObjectStore.prototype.add=add;stop.abort();}});}finally{IDBObjectStore.prototype.add=add;await new Promise(resolve=>{const tx=db.transaction('sessions','readwrite');tx.objectStore('sessions').put(source,slot);tx.oncomplete=resolve;});db.close();}return f.journal.withWriter(async w=>{const history=await f.wallet.getSigningHistory(f.id);return {changed,denied,count:history.entries.length,status:history.entries[0]?.status,result:history.entries[0]?.result_json,frozen:(await w.read()).snapshot.private_material.frozen_funding??null};});},fundingPolicy);expect(r).toEqual({changed:true,denied:true,count:1,status:'approved',result:null,frozen:null});
});

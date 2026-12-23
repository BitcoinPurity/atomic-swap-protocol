import {test,expect} from '@playwright/test';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {provisionFundingPair} from '../helpers/wallet-funding-pair.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
let service;test.beforeAll(async()=>{service=await walletWatchServers();});test.afterAll(async()=>service.close());
test('owned watch exposes independent refund dispatch and encrypted disclosure history',async({page})=>{test.setTimeout(60000);await provisionFundingPair(page,service);const api=await page.evaluate(async()=>{const f=walletFunding,stop=new AbortController();let dispatch;await f.runSwapWatch({signal:stop.signal,observe:async(s,a)=>{dispatch=typeof a.dispatchRefund;stop.abort();}});return {dispatch,history:typeof f.wallet.getRefundDisclosures};});expect(api).toEqual({dispatch:'function',history:'function'});});
import {provisionRefundSender} from '../helpers/wallet-refund-sender.mjs';
test('Electrum refund uploads once after the encrypted wallet broadcast attempt is committed',async({page})=>{
  test.setTimeout(180000);
  await provisionRefundSender(page,service);
  const configs=await page.evaluate(()=>walletFunding.configs);
  let indexed=false, fundingChain, uploads=0;
  await page.exposeFunction('useIndexedRefundFixture',chain=>{indexed=true;fundingChain=chain;});
  for(const [chain,config] of Object.entries(configs))await page.route(config.endpoint,async route=>{
    if(!indexed||route.request().method()!=='POST')return route.continue();
    const request=route.request().postDataJSON(),branch=service.captureChain(chain),height=String(branch.tipHeight),hashes=branch.headers.map(hash);
    const times=branch.headers.slice(-11).map(raw=>Buffer.from(raw,'hex').readUInt32LE(68));
    const tip={hash:hashes.at(-1),height,mtp:String([...times].sort((a,b)=>a-b)[Math.floor(times.length/2)]),block_time:String(times.at(-1)),
      chainwork:(BigInt(height)*2n+2n).toString(16).padStart(64,'0'),observed_at_utc:String(times.at(-1)+1)};
    const fundingHeight=chain===fundingChain?branch.transactions.findLastIndex(row=>row.length>1)+1:0;
    const raw=fundingHeight?branch.transactions[fundingHeight-1][1]:null;
    const txid=raw?branch.txids[raw]:null;
    let result;
    switch(request.op){
      case 'tip': result={chain:'regtest',source:'electrum',bestblockhash:tip.hash,blocks:branch.tipHeight};break;
      case 'electrum_positions': result={tip_hash:tip.hash,tip_height:height,tip,positions:request.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};break;
      case 'electrum_script_history': result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:request.script_pubkey,from_height:request.from_height,
        next_height:String(BigInt(height)+1n),transactions:raw?[{txid,tx_hex:raw,height:String(fundingHeight),block_hash:hashes[fundingHeight]}]:[]};break;
      case 'electrum_outpoint':
        expect([request.txid,request.vout]).toEqual([txid,'0']);
        result={format:'regtest-electrum-outpoint-v1',tip,txid,vout:'0',script_pubkey:request.script_pubkey,available:true,
          funding:{txid,wtxid:hash(raw),tx_hex:raw,location:{status:'confirmed',block_hash:hashes[fundingHeight],height:String(fundingHeight),
            confirmations:String(branch.tipHeight-fundingHeight+1)}},spender:null,spend_parent_mtp:null};break;
      case 'electrum_fee': expect(request.raw).toBeUndefined();result={format:'regtest-electrum-fee-v1',requested_blocks:request.blocks,tip,estimate:null};break;
      case 'electrum_refund_broadcast': uploads++;result={state:'unknown',txid:request.txid};break;
      default: throw Error(`unexpected indexed refund request ${request.op}`);
    }
    return route.fulfill({json:{version:'experimental-1',profile:profileId(branch.profile),network:'regtest',result}});
  });
  const result=await page.evaluate(async()=>{
    const owner=refundOwner,advance=window.advanceOwnedRefundMTP,fetch=globalThis.fetch,add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
    let commits=0,observed,delivery;
    const track=function(value,args,method){
      if(value?.format==='purity-local-wallet-refund-disclosure-v1')this.transaction.addEventListener('complete',()=>commits++,{once:true});
      return method.call(this,value,...args);
    };
    window.advanceOwnedRefundMTP=async args=>{await advance(args);await useIndexedRefundFixture(args.chain);};
    IDBObjectStore.prototype.add=function(v,...args){return track.call(this,v,args,add);};
    IDBObjectStore.prototype.put=function(v,...args){return track.call(this,v,args,put);};
    globalThis.fetch=async(url,init)=>{
      const query=typeof init?.body==='string'?JSON.parse(init.body):{};
      if(query.op==='electrum_refund_broadcast')observed={commits,attempts:window.refundDebug.refund_attempts};
      return fetch(url,init);
    };
    try{
      const state=await owner.runSender(async(_status,actions)=>{delivery=await actions.dispatchRefund(owner.transport);});
      return {delivery,observed,history:state.history.map(row=>row.attempts.map(attempt=>attempt.op))};
    }finally{
      globalThis.fetch=fetch;IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;window.advanceOwnedRefundMTP=advance;
    }
  });
  expect(uploads).toBe(1);
  expect(result.delivery.state).toBe('unknown');
  expect(result.observed).toEqual({commits:2,attempts:1});
  expect(result.history).toEqual([['broadcast']]);
});
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])test(`owned refund delivery ${side}/${party}/${leg} persists disclosure and both raw attempts before network`,async({page})=>{
 test.setTimeout(240000);await provisionRefundSender(page,service,side,party,leg);
 const r=await page.evaluate(async()=>{const o=refundOwner;let outcome,sdkApprovals=0,grants=0,commits=0,uploads=0;const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put,fetch=globalThis.fetch;
 const record=function(value,args,original){if(value?.format==='purity-local-wallet-refund-disclosure-v1'){if(JSON.stringify(value).includes(o.refundRaw))throw Error('plaintext refund raw');this.transaction.addEventListener('complete',()=>commits++,{once:true});}return original.call(this,value,...args);};
 try{IDBObjectStore.prototype.add=function(v,...a){return record.call(this,v,a,add);};IDBObjectStore.prototype.put=function(v,...a){return record.call(this,v,a,put);};globalThis.fetch=async(url,init)=>{const q=typeof init?.body==='string'?JSON.parse(init.body):{};if(q.raw===o.refundRaw&&q.op==='electrum_refund_broadcast'){if(commits<uploads+2||window.refundDebug?.refund_attempts!==1)throw Error('raw before strict wallet/SDK attempt');uploads++;}return fetch(url,init);};const data=await o.runSender(async(s,a)=>{outcome=await a.dispatchRefund({...o.transport,approveDisclosure:q=>{grants++;if(q.operation!=='DISCLOSE_SIGNED_REFUND'||!q.service_can_broadcast||q.txid!==o.prepared.txid)throw Error('changed disclosure');return true;},approve:q=>{sdkApprovals++;if(q.operation!=='BROADCAST_REFUND'||q.action_id!=='refund:'+o.prepared.txid)throw Error('changed dispatch');return true;}});});return {...data,outcome,grants,sdkApprovals,commits,uploads};}finally{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;globalThis.fetch=fetch;}
 });expect(r.outcome).toEqual({state:'accepted',txid:r.prepared.txid});expect(r.grants).toBe(1);expect(r.sdkApprovals).toBe(1);expect(r.uploads).toBe(1);expect(r.attempts).toBe(1);expect(r.history).toHaveLength(1);expect(r.history[0].status).toBe('completed');expect(r.history[0].result).toEqual(r.outcome);expect(r.history[0].attempts.map(a=>a.op)).toEqual(['broadcast']);expect(r.deliveries).toHaveLength(1);expect(r.queue).toEqual([{action_id:'refund:'+r.prepared.txid,acknowledged:false}]);expect(r.secret||r.settled).toBe(false);expect(service.fundingCalls.length-r.rawBefore).toBe(1);
});
for(const mode of ['decline_disclosure','decline_sdk','expired','storage','unknown','rejected'])test(`owned refund ${mode} preserves original queue and accurate disclosure history`,async({page})=>{
 test.setTimeout(180000);await provisionRefundSender(page,service);if(mode==='unknown'||mode==='rejected')service.setFundingOutcome(mode);
 const r=await page.evaluate(async mode=>{const o=refundOwner,f=walletFunding;let result,denied=false,approveCalls=0;const add=IDBObjectStore.prototype.add;
 try{return {...await o.runSender(async(s,a)=>{const disclosure=()=>{if(mode==='expired')f.now=String(BigInt(f.now)+30n);return mode!=='decline_disclosure';};if(mode==='storage')IDBObjectStore.prototype.add=function(v,...args){if(v?.format==='purity-local-wallet-refund-disclosure-v1'){this.transaction.abort();throw Error('controlled grant persistence failure');}return add.call(this,v,...args);};try{result=await a.dispatchRefund({...o.transport,approveDisclosure:disclosure,approve:()=>{approveCalls++;return mode!=='decline_sdk';}});}catch{denied=true;}finally{IDBObjectStore.prototype.add=add;}}),result:result??null,denied,approveCalls};}finally{IDBObjectStore.prototype.add=add;}},mode);
 expect(r.queue).toEqual([{action_id:'refund:'+r.prepared.txid,acknowledged:false}]);expect(r.secret||r.settled).toBe(false);if(['unknown','rejected'].includes(mode)){expect(r.result.state).toBe(mode);expect(r.history[0].result).toEqual(r.result);expect(r.attempts).toBe(1);expect(service.fundingCalls.length-r.rawBefore).toBe(1);}else{expect(service.fundingCalls.length-r.rawBefore).toBe(0);expect(r.attempts).toBe(0);if(mode==='decline_sdk'){expect(r.denied).toBe(true);expect(r.history).toHaveLength(1);expect(r.history[0].status).toBe('unknown');expect(r.history[0].attempts).toEqual([]);}else{expect(r.history).toEqual([]);expect(r.approveCalls).toBe(0);}}
});
for(const point of ['consent','grant_commit','sdk_attempt','raw_attempt'])test(`refund source changes at ${point} prevent raw delivery and preserve last durable record`,async({page})=>{
 test.setTimeout(180000);await provisionRefundSender(page,service);
 const r=await page.evaluate(async point=>{const o=refundOwner,db=await new Promise(resolve=>{const q=indexedDB.open('purity-local-wallet-sessions-v1');q.onsuccess=()=>resolve(q.result);}),slot='swap-origin/'+o.wallet.id+'/'+o.id,source=await new Promise(resolve=>{const q=db.transaction('sessions').objectStore('sessions').get(slot);q.onsuccess=()=>resolve(q.result);}),set=value=>new Promise(resolve=>{const tx=db.transaction('sessions','readwrite');tx.objectStore('sessions').put(value,slot);tx.oncomplete=resolve;}),add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;let changed=false,denied=false,armed=false,writes=0;
 const mutate=function(v,args,original){if(armed&&!changed){if(v?.format==='purity-local-wallet-refund-disclosure-v1')writes++;if(point==='grant_commit'&&writes===1||point==='raw_attempt'&&writes===2||point==='sdk_attempt'&&this.name==='journals'){changed=true;const tx=this.transaction,prior=tx.oncomplete;tx.oncomplete=function(e){const t=db.transaction('sessions','readwrite');t.objectStore('sessions').put({...source,iv:'01'.repeat(12)},slot);return prior.call(this,e);};}}return original.call(this,v,...args);};
 try{return {...await o.runSender(async(s,a)=>{armed=true;IDBObjectStore.prototype.add=function(v,...args){return mutate.call(this,v,args,add);};IDBObjectStore.prototype.put=function(v,...args){return mutate.call(this,v,args,put);};try{await a.dispatchRefund({...o.transport,approveDisclosure:async()=>{if(point==='consent'){changed=true;await set({...source,iv:'01'.repeat(12)});}return true;}});}catch{denied=true;}finally{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;}}),changed,denied};}finally{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;await set(source);db.close();}},point);
 expect(r.changed&&r.denied).toBe(true);expect(service.fundingCalls.length-r.rawBefore).toBe(0);expect(r.secret||r.settled).toBe(false);if(point==='consent')expect(r.history).toEqual([]);else{expect(r.history).toHaveLength(1);expect(r.history[0].status).toBe(point==='raw_attempt'?'attempted':'approved');expect(r.history[0].attempts).toHaveLength(point==='raw_attempt'?1:0);}expect(r.attempts).toBe(['sdk_attempt','raw_attempt'].includes(point)?1:0);
});
test('cold refund disclosure history retains delivery facts and cannot repeat dispatch',async({page})=>{
 test.setTimeout(180000);await provisionRefundSender(page,service);const r=await page.evaluate(async()=>{const o=refundOwner,f=walletFunding;const data=await o.runSender(async(s,a)=>{await a.dispatchRefund(o.transport);}),oldDate=Date.now;Date.now=()=>Number(f.now)*1000;try{await o.wallet.openSwapJournal(o.id);const stop=new AbortController();let denied=false,approvals=0;await o.wallet.runSwapWatch(o.id,f.configs,{signal:stop.signal,clock:()=>f.now,observe:async(s,a)=>{try{await a.dispatchRefund({...o.transport,approveDisclosure:()=>{approvals++;return true;},approve:()=>{approvals++;return true;}});}catch{denied=s.recovery_only;}stop.abort();}});return {...data,denied,approvals,historySame:JSON.stringify(data.history)===JSON.stringify(await o.wallet.getRefundDisclosures(o.id))};}finally{Date.now=oldDate;}});expect(r.denied&&r.historySame).toBe(true);expect(r.approvals).toBe(0);expect(r.history[0].result.state).toBe('accepted');expect(service.fundingCalls.length-r.rawBefore).toBe(1);
});
test('broadcast response failure records possible exposure without repeating the upload',async({page})=>{
 test.setTimeout(180000);await provisionRefundSender(page,service);const r=await page.evaluate(async()=>{const o=refundOwner,fetch=globalThis.fetch;let result;try{return {...await o.runSender(async(s,a)=>{globalThis.fetch=async(url,init)=>{const q=typeof init?.body==='string'?JSON.parse(init.body):{};if(q.op==='electrum_refund_broadcast'&&q.raw===o.refundRaw){await fetch(url,init);throw Error('controlled broadcast response loss');}return fetch(url,init);};result=await a.dispatchRefund(o.transport);}),result};}finally{globalThis.fetch=fetch;}});expect(r.result).toEqual({state:'unknown',txid:r.prepared.txid});expect(r.history[0].status).toBe('completed');expect(r.history[0].attempts.map(a=>a.op)).toEqual(['broadcast']);expect(r.attempts).toBe(1);expect(service.fundingCalls.length-r.rawBefore).toBe(1);
});

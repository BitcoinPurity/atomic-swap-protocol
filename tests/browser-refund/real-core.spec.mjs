import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
const native=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const control=process.env.PURITY_BROWSER_REFUND_CONTROL;
const emergencyDispatch=process.env.PURITY_BROWSER_REFUND_EMERGENCY_DISPATCH==='1';
const managedRecovery=process.env.PURITY_BROWSER_REFUND_MANAGED_RECOVERY==='1';
const evictPredecessor=process.env.PURITY_BROWSER_REFUND_EVICTION==='1';
const replacement=process.env.PURITY_BROWSER_REFUND_REPLACEMENT==='1';
const checkPackage=process.env.PURITY_BROWSER_REFUND_PACKAGE==='1';
const cases=['BUY','SELL'].flatMap(side=>['maker','taker'].flatMap(role=>['first','second'].map(leg=>({side,role,leg}))));
for(const [index,{side,role,leg}] of cases.entries())test(`actual Core Chrome refund ${side} ${role} initiator ${leg} leg confirms, reorgs and reloads`,async({page,request})=>{
  test.skip(!control,'Requires browser_refund_live.py owning isolated actual nodes and temporary controller');
  const prepare=await request.post(control,{data:{op:'prepare',index}});expect(prepare.ok()).toBe(true);const c=await prepare.json(),terms=c.context.accept.payload.settlement;
  const data={context:JSON.stringify(c.context),actor:c.actor,raw:c.request_json,locators:c.input_locators,height:c.first_funding_height,now:c.context.now_utc,refund:JSON.stringify(c.refund.request),expected:c.refund.expected,
    configs:Object.fromEntries(['first','second'].map(name=>[name,c.chains.find(chain=>chain.config.expected_profile_id===terms[name].chain_profile).config])),funding_txid:c.expected_funding.txid,namespace:(0xd0+index).toString(16).repeat(32),emergencyDispatch,checkPackage,replacement,evictPredecessor,managedRecovery,peer_notice:c.peer_notice,next_refund:c.replacement};
  const broadcasts=[];page.on('request',r=>{if(r.url().endsWith('/v1/query')&&r.postDataJSON()?.op==='broadcast')broadcasts.push(r.postDataJSON());});
  let freshSignatures=0,ownershipProofs=0;
  await page.exposeFunction('managedRecoveryOwnership',r=>{expect(r.purpose).toBe('local-recovery-ownership');expect(Object.keys(r).sort()).toEqual(['agreement_id','context','expires_at_utc','keys','purpose','role','trade_id']);ownershipProofs++;return JSON.stringify(recoveryProof(r.keys,r.context));});
  await page.exposeFunction('freshEmergencySign',r=>{
    freshSignatures++;expect(r.context_json).toBe(data.context);expect(JSON.stringify(r)).not.toMatch(/"(?:secret_hex|private_key|preimage)"/);
    const built=JSON.parse(native.build_swap_spend(r.context_json,r.spend_request_json));for(const k of ['unsigned_tx_hex','signing_pubkey','sighash','secret_hash'])expect(r[k]).toBe(built[k]);
    const scalar=n=>{const key=Buffer.alloc(32);key[31]=n;return key;};const n=Array.from({length:40},(_,i)=>i+1).find(n=>Buffer.from(secp256k1.getPublicKey(scalar(n),true)).toString('hex')===r.signing_pubkey);expect(n).toBeDefined();
    return Buffer.from(secp256k1.sign(Buffer.from(r.sighash,'hex'),scalar(n),{prehash:false,format:'der'})).toString('hex')+'01';
  });
  await page.exposeFunction('refundCoreControl',async (op,result)=>{if(op==='emergency_preflight')result.fresh_signature_calls=freshSignatures;const response=await request.post(control,{data:{op,index,result}});if(!response.ok())throw Error('Core fixture stage failed: '+op);return response.json();});await page.goto('/');
  const result=await page.evaluate(async data=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
    const own=JSON.parse(data.raw).funding.leg;
    const state=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(state.snapshot());state.free();let now=data.now,round=0;const grants=[],results={},fee={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};
    const journal=await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(13),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:data.context,local_author_pubkey:data.actor},runtime:{},outbox:[]}),stop=new AbortController();
    try{return await journal.withWriter(async writer=>{
      const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,(...args)=>globalThis.fetch(...args),()=>now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:10,clock:()=>now}),approve=r=>{grants.push(r.operation);return true;};
      const nodeStatus=async()=>{const reader=readers[own],snapshot=await reader.getVerifiedSnapshot();return reader.getOutpointStatusHint(snapshot,data.funding_txid,'0');};
      await watcher.run(async()=>{
        if(++round===1){const pair=[JSON.parse(data.raw).funding.initiator_ready,JSON.parse(data.raw).funding.participant_ready];await watcher.queueLocalReady(JSON.stringify(pair.find(e=>e.author_pubkey===data.actor)));await watcher.recordPeerReady(JSON.stringify(pair.find(e=>e.author_pubkey!==data.actor)));await watcher.freezeFunding(data.raw,data.locators,data.height);await watcher.queueFunding(data.locators,fee,approve,data.height);const outcome=await watcher.dispatchFunding(data.locators,fee,approve,data.height);if(outcome.state!=='accepted')throw Error('Core funding not accepted');now=(await window.refundCoreControl('mature')).now_utc;return;}
        if(round===2){results.node_unspent=await nodeStatus();
          const frozen=(await writer.read()).snapshot.private_material.frozen_funding,reader=readers[own],snapshot=await reader.getVerifiedSnapshot(),{signature_hex,...parameters}=JSON.parse(data.refund);
          results.unsigned_plan=await reader.withReviewedRefundPlan(snapshot,data.context,frozen.request_json,data.actor,frozen.frozen_at_utc,JSON.stringify(parameters),(_review,plan)=>JSON.parse(JSON.stringify(plan)));
          if(results.unsigned_plan.template.txid!==data.expected.txid||results.unsigned_plan.template.branch!=='refund')throw Error('unsigned Core refund plan mismatch');
          const source=(await writer.read()).snapshot,id=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join(''),key=new Uint8Array(32).fill(21),initial=structuredClone(source);
          initial.state={role:source.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};initial.private_material={signed_context_json:data.context,local_author_pubkey:data.actor};initial.runtime={};initial.outbox=[];
          const recovery=await BrowserSwapJournal.create(id,key,initial,wasm);
          try{results.emergency_staging=await recovery.withWriter(async rw=>{
            let v=await rw.read();await rw.commit(v.revision,source);v=await rw.read();v.snapshot.state.recovery_only=true;await rw.commit(v.revision,v.snapshot);const before=await rw.read(),approvals=[];
            const candidate=await rw.stageEmergencyRefund({backend:reader,parameters_json:JSON.stringify(parameters),clock:()=>now,approve:r=>{approvals.push(r.operation);return true;},signer:r=>window.freshEmergencySign(r)});
            return {before,after:await rw.read(),candidate,approvals};
          });}finally{recovery.close();}
          const recovered=await BrowserSwapJournal.open(id,key,wasm);try{results.emergency_staging.reopened=await recovered.withWriter(rw=>rw.read());}finally{recovered.close();}
          await window.refundCoreControl('emergency_preflight',results.emergency_staging);
          let outcome;
          if(data.emergencyDispatch){
            const active=await BrowserSwapJournal.open(id,key,wasm);try{results.emergency_dispatch=await active.withWriter(async rw=>{
              const before=await rw.read(),approvals=[],rawUploads=[],originalFetch=globalThis.fetch;let approved=false,result;
              globalThis.fetch=async(url,options)=>{
                if(options?.body){const q=JSON.parse(options.body);if(['funding_preflight','broadcast'].includes(q.op)&&q.raw===data.expected.raw){const saved=await rw.read();rawUploads.push({operation:q.op,approved,attempt_persisted:saved.snapshot.private_material.emergency_refund_attempts?.at(-1)?.body.candidate_context===results.emergency_staging.candidate.context});}}
                return originalFetch(url,options);
              };
              try{result=await rw.dispatchEmergencyRefund({backend:reader,fee_policy:fee,max_fee_sat:'2000',clock:()=>now,approve:r=>{approved=r.operation==='BROADCAST_EMERGENCY_REFUND';approvals.push(r.operation);return true;}});}finally{globalThis.fetch=originalFetch;}results.initial_refund_raw_uploads=rawUploads;
              return {before,after:await rw.read(),approvals,result};
            });}finally{active.close();}
            const cold=await BrowserSwapJournal.open(id,key,wasm);try{results.emergency_dispatch.reopened=await cold.withWriter(rw=>rw.read());}finally{cold.close();}
            outcome=results.emergency_dispatch.result;
          }else{
            const rawUploads=[],originalFetch=globalThis.fetch;let approved=false;
            globalThis.fetch=async(url,options)=>{
              if(options?.body){const q=JSON.parse(options.body);if(['funding_preflight','broadcast'].includes(q.op)&&q.raw===data.expected.raw){const saved=await writer.read();rawUploads.push({operation:q.op,approved,attempt_persisted:saved.snapshot.private_material.refund_attempt_1?.assessment.record.signed_tx_hex===q.raw});}}
              return originalFetch(url,options);
            };
            try{await watcher.queueRefund(data.refund,approve);outcome=await watcher.dispatchRefund(fee,r=>{approved=r.operation==='BROADCAST_REFUND';return approve(r);});}finally{globalThis.fetch=originalFetch;}results.initial_refund_raw_uploads=rawUploads;
          }
          if(outcome.state!=='accepted'||outcome.txid!==data.expected.txid)throw Error('Core refund not accepted');results.before=(await writer.read()).snapshot;results.node_mempool=await nodeStatus();
          if(data.checkPackage){await window.refundCoreControl('package');const snapshot=await reader.getVerifiedSnapshot();results.refund_package_hint=await reader.getMempoolPackageHint(snapshot,data.expected.txid);if(results.refund_package_hint.base_fee_sat!==(data.replacement?'500':'1000')||results.refund_package_hint.package_fee_sat!==(data.replacement?'750':'1500')||results.refund_package_hint.package_count!=='2'||results.refund_package_hint.funds_authorized!==false)throw Error('actual base package versus priority delta mismatch');}
          if(data.replacement){
            let replacementId=id;
            if(!data.emergencyDispatch){
              const source=(await writer.read()).snapshot,initial=structuredClone(source);initial.state={role:source.state.role,ready_sent:false,peer_ready:false,watch_installed:false,funding_released:false,secret_exposure_possible:false,settled:false,recovery_only:false};initial.private_material={signed_context_json:data.context,local_author_pubkey:data.actor};initial.runtime={};initial.outbox=[];replacementId=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');const isolated=await BrowserSwapJournal.create(replacementId,key,initial,wasm);try{await isolated.withWriter(async rw=>{let v=await rw.read();await rw.commit(v.revision,source);v=await rw.read();v.snapshot.state.recovery_only=true;await rw.commit(v.revision,v.snapshot);});}finally{isolated.close();}
            }
            const active=await BrowserSwapJournal.open(replacementId,key,wasm);let signs=0;
            try{results.replacement_staging=await active.withWriter(async rw=>{const before=await rw.read(),approvals=[],{signature_hex,...params}=data.next_refund.request,candidate=await rw.stageRefundReplacement({backend:reader,parameters_json:JSON.stringify(params),min_fee_increment_sat:'100',fee_policy:fee,clock:()=>now,approve:r=>{approvals.push(r.operation);return true;},signer:r=>{signs++;return window.freshEmergencySign(r);}});return {before,after:await rw.read(),candidate,approvals,fresh_signature_calls:signs};});}finally{active.close();}
            const cold=await BrowserSwapJournal.open(replacementId,key,wasm);try{results.replacement_staging.reopened=await cold.withWriter(rw=>rw.read());if(data.evictPredecessor)await window.refundCoreControl('evict',results.replacement_staging);if(data.managedRecovery){
              results.recovery_namespace=replacementId;
              await cold.withWriter(async rw=>{
                const before=await rw.read(),approvals=[],authorization=await rw.authorizeRecovery({first_backend:readers.first,second_backend:readers.second,peer_notice_json:JSON.stringify(data.peer_notice),clock:()=>now,proof_provider:r=>window.managedRecoveryOwnership(r),approve:r=>{if(r.operation!=='APPROVE_RECOVERY'||r.keys_verified!==true||!Object.isFrozen(r.body.review.chains.first))throw Error('invalid recovery approval');approvals.push(r.operation);return true;}});
                results.managed_recovery={before,after:await rw.read(),authorization,approvals,proof_requests:1};
                const currentStop=new AbortController(),current=new BrowserSwapWatcher(rw,data.context,data.actor,wasm,readers,{interval_ms:10,clock:()=>now});let step=0;
                await current.run(async()=>{
                  if(++step===1){
                    const before=await rw.read(),approvals=[],rawUploads=[],originalFetch=globalThis.fetch;let approved=false,result;
                    globalThis.fetch=async(url,options)=>{
                      if(options?.body){const q=JSON.parse(options.body);if(['funding_preflight','broadcast'].includes(q.op)&&q.raw===data.next_refund.expected.raw){const saved=await rw.read();rawUploads.push({operation:q.op,approved,attempt_persisted:saved.snapshot.private_material.emergency_refund_attempts?.at(-1)?.body.candidate_context===results.replacement_staging.candidate.context});}}
                      return originalFetch(url,options);
                    };
                    try{result=await current.dispatchRefund(fee,r=>{if(r.operation!=='BROADCAST_REFUND'||r.managed_candidate_context!==results.replacement_staging.candidate.context||!Object.isFrozen(r.review))throw Error('ordinary managed approval not bound to latest refund');approved=true;approvals.push(r.operation);results.managed_dispatch_approval=r;return true;});}finally{globalThis.fetch=originalFetch;}
                    const after=await rw.read();results.managed_raw_uploads=rawUploads;
                    results.replacement_dispatch={before,after,persisted:await rw.read(),approvals,result};
                    if(result.state!=='accepted'||result.txid!==data.next_refund.expected.txid)throw Error('managed replacement not accepted');
                    results.before=after.snapshot;results.node_replacement=await nodeStatus();await window.refundCoreControl('replacement',results);await window.refundCoreControl('confirm');return;
                  }
                  if(step===2){results.node_confirmed=await nodeStatus();results.confirmed=(await rw.read()).snapshot;if(results.confirmed.runtime.funding_observation.status!=='confirmed_spent'||results.confirmed.private_material.funding_spend_1.branch!=='refund')throw Error('managed refund not observed');await window.refundCoreControl('remove');return;}
                  if(step===3){results.removed=(await rw.read()).snapshot;if(!results.removed.runtime.watch.paused||results.removed.runtime.funding_observation.status!=='confirmed_no_confirmed_spend')throw Error('managed refund reorg forgotten');now=(await window.refundCoreControl('reinclude')).now_utc;return;}
                  results.reincluded=(await rw.read()).snapshot;if(!results.reincluded.private_material.funding_spend_2)throw Error('managed refund reinclusion missing');results.grants=grants;results.now=now;currentStop.abort();
                },currentStop.signal);
              });
            }else{results.replacement_dispatch=await cold.withWriter(async rw=>{const before=await rw.read(),approvals=[],result=await rw.dispatchEmergencyRefund({backend:reader,fee_policy:fee,max_fee_sat:'1000',clock:()=>now,approve:r=>{approvals.push(r.operation);return true;}});return {before,after:await rw.read(),approvals,result};});}}finally{cold.close();}
            if(data.managedRecovery){stop.abort();return;}
            const reopened=await BrowserSwapJournal.open(replacementId,key,wasm);try{results.replacement_dispatch.reopened=await reopened.withWriter(rw=>rw.read());}finally{reopened.close();}
            if(results.replacement_dispatch.result.state!=='accepted'||results.replacement_dispatch.result.txid!==data.next_refund.expected.txid)throw Error('Core replacement not accepted');results.node_replacement=await nodeStatus();await window.refundCoreControl('replacement',results);
          }
          await window.refundCoreControl('confirm');return;}
        if(round===3){results.node_confirmed=await nodeStatus();results.confirmed=(await writer.read()).snapshot;if(results.confirmed.runtime.funding_observation.status!=='confirmed_spent'||results.confirmed.private_material.funding_spend_1.branch!=='refund')throw Error('refund not observed');await window.refundCoreControl('remove');return;}
        if(round===4){results.removed=(await writer.read()).snapshot;if(!results.removed.runtime.watch.paused||results.removed.runtime.funding_observation.status!=='confirmed_no_confirmed_spend')throw Error('refund reorg forgotten');now=(await window.refundCoreControl('reinclude')).now_utc;return;}
        results.reincluded=(await writer.read()).snapshot;if(!results.reincluded.private_material.funding_spend_2)throw Error('refund reinclusion missing');results.grants=grants;results.now=now;stop.abort();
      },stop.signal);return results;
    });}finally{journal.close();}
  },data);
  expect(broadcasts).toHaveLength(replacement?3:2);expect(freshSignatures).toBe(replacement?2:1);expect(broadcasts[1].raw).toBe(data.expected.raw);expect(result.reincluded.state.settled).toBe(false);expect(result.reincluded.outbox.at(-1).acknowledged).toBe(false);await page.reload();
  const reopened=await page.evaluate(async({data,result})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js'),journal=await BrowserSwapJournal.open(data.managedRecovery?result.recovery_namespace:data.namespace,new Uint8Array(32).fill(data.managedRecovery?21:13),data.managedRecovery?wasm:undefined),stop=new AbortController();let denied=false;
    try{return await journal.withWriter(async writer=>{const readers=Object.fromEntries(Object.entries(data.configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>result.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:10,clock:()=>result.now});await watcher.run(async status=>{if(!status.recovery_only||!status.paused)throw Error('refund recovered authority');let granted=false;try{await watcher.dispatchRefund({target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},()=>{granted=true;return true;});}catch{denied=true;}if(granted)throw Error('recovery grant requested');stop.abort();},stop.signal);return {snapshot:(await writer.read()).snapshot,denied};});}finally{journal.close();}
  },{data,result});result.emergency_staging.fresh_signature_calls=1;result.reopened=reopened.snapshot;result.reopen_denied=reopened.denied;expect(reopened.denied).toBe(true);expect(reopened.snapshot.private_material).toEqual(result.reincluded.private_material);expect(broadcasts).toHaveLength(replacement?3:2);expect(freshSignatures).toBe(replacement?2:1);
  expect(ownershipProofs).toBe(managedRecovery?1:0);if(managedRecovery)result.managed_recovery.proof_requests=ownershipProofs;
  const finish=await request.post(control,{data:{op:'finish',index,result}});expect(finish.ok()).toBe(true);expect(await finish.json()).toEqual({verified:true});
});

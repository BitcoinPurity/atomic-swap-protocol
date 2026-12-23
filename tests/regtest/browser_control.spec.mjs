import {collectControlTlsRecovery,collectControlTlsEvidence} from './browser_control_tls.mjs';
import {test,expect,probeOfficialTlsDenial} from './browser_tls_fixtures.mjs';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {runBrowserNegotiation} from './browser_negotiation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('real Chrome peers exchange READY, funding notices, ABORT and ACK over two relays and verify both Core terminal branches',async({page,context,browser},testInfo)=>{
 const path=process.env.PURITY_LIVE_BROWSER_CONTROL_FIXTURE;
 expect(path,'requires isolated actual Core control fixture').toBeTruthy();
 const f=JSON.parse(readFileSync(path,'utf8')),[first,second]=f.candidates,terms=first.context.accept.payload.settlement,raw=JSON.stringify(first.context),initiator=terms.initiator_party==='maker'?1:2,participant=initiator===1?2:1;
 const actors={Initiator:first.context[initiator===1?'order':'take'].author_pubkey,Participant:first.context[participant===1?'order':'take'].author_pubkey};
 const agreed=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(first.context.order),JSON.stringify(first.context.take),JSON.stringify(first.context.accept),JSON.stringify(first.context.asset_limits),first.context.now_utc));
 const notices={first:second.review_notice,second:signRiskEvent(second.review_notice,b=>{b.author_pubkey=actors.Participant;b.nonce='99'.repeat(32);b.payload.leg='second';b.payload.txid=second.core.txid;b.payload.amount=terms.second.amount;b.payload.script_hash=agreed.second.script_pubkey.slice(4);},participant)};
 const other=f.tls||f.negotiation?await browser.newContext():null,pages={Initiator:page,Participant:await (other??context).newPage()},urls=f.tls?.relays??['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'],results={},tlsRecovery={};
 if(f.negotiation)results.negotiation=await runBrowserNegotiation(pages,first.context,{relay_urls:urls});
 const boundContexts={},journalData={};if(f.negotiation)for(const role of ['Initiator','Participant'])boundContexts[role]=await pages[role].evaluate(()=>negotiation.context_json);
 const control=async action=>{const r=await fetch(f.control,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(action)});expect(r.status).toBe(200);return r.json();};
 for(const role of ['Initiator','Participant']){
  const p=pages[role],leg=role==='Initiator'?'first':'second',candidate=role==='Initiator'?first:second,scalar=role==='Initiator'?initiator:participant,own=f.chains.find(c=>c.config.expected_profile_id===terms[leg].chain_profile).review_input;
  if(!f.negotiation)await p.goto('/');if(f.tls)await probeOfficialTlsDenial(p);await p.exposeFunction('controlRefundSigner',r=>{
   expect(JSON.stringify(r)).not.toContain('07'.repeat(32));
   for(let n=1;n<=40;n++){const k=new Uint8Array(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===r.signing_pubkey)return JSON.parse(wasm.sign_swap_spend(raw,r.spend_request_json,r.unsigned_tx_hex,Buffer.from(k).toString('hex'))).signature_hex;}
   throw Error('public fixture refund key missing');
  });
  await p.exposeFunction('controlNoticeSign',base=>signRiskEvent(base,e=>{const now=BigInt(Math.floor(Date.now()/1000));e.created_at=String(now);e.expires_at=String(now+300n);e.nonce=(role==='Initiator'?'91':'92').repeat(32);},scalar));
  if(actors[role]===first.context.order.author_pubkey){
   await p.exposeFunction('controlInventoryProof',q=>{expect(q.purpose).toBe('local-inventory-resolution-ownership');expect(JSON.stringify(q)).not.toContain('07'.repeat(32));return JSON.stringify(recoveryProof(q.keys,q.context));});
   if(f.negotiation)await p.evaluate(()=>window.inventoryOrder={id:negotiation.c.order.event_id,key:new Uint8Array(32).fill(81)});
   else await p.evaluate(async context=>{
    const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js');let now=context.now_utc;
    const key=new Uint8Array(32).fill(81),order=await Maker.create(JSON.stringify(context.order),JSON.stringify(context.asset_limits),context.order.author_pubkey,key,w,{clock:()=>now});
    await order.accept(JSON.stringify(context.take),JSON.stringify(context.accept));now=String(Math.floor(Date.now()/1000));order.close();window.inventoryOrder={id:context.order.event_id,key};
   },first.context);
  }
  const request={first_notice:leg==='first'?null:notices.first,funding:candidate.request,candidate:{signed_tx_hex:candidate.core.signed_tx_hex,change_pubkey:candidate.change_pubkey},policy:{max_own_amount:terms[leg].amount,min_root_depth:'2',min_first_confirmations:'1',min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'120',min_refund_headroom_seconds:'600'}};
  await p.evaluate(async d=>{
   const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserPrivatePublisher}=await import('/dist/private-relay.js');
   const native=new wasm.BrowserSwapState(d.context,d.actor),meta=JSON.parse(native.snapshot());native.free();
   const private_material={signed_context_json:d.context,local_author_pubkey:d.actor,negotiation_keys:{encryption_key_hex:d.privateKey}};if(d.role==='Initiator')private_material.local_secret={secret_hash:JSON.parse(d.context).accept.payload.settlement.secret_hash,secret_hex:'07'.repeat(32)};
   const journal=d.negotiation?negotiation.swap:await BrowserSwapJournal.create(d.namespace,new Uint8Array(32).fill(d.keyByte),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material,runtime:{},outbox:[]},wasm);
   const e=window.flow={d,wasm,journal,step:'idle',parked:false,stop:new AbortController(),results:{},uploads:[],approvals:[]};
   e.running=journal.withWriter(async writer=>{
    e.writer=writer;const query=async(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined){const v=(await writer.read()).snapshot;if(q.raw===JSON.parse(d.request).candidate.signed_tx_hex){if(q.op==='broadcast'&&!v.private_material.funding_attempt_1)throw Error('funding before attempt');}else if(!v.private_material.emergency_refund_attempts?.length)throw Error('refund before attempt');e.uploads.push(q.op);}return fetch(url,o);};
    const readers=e.readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,query)])),watcher=e.watcher=new BrowserSwapWatcher(writer,d.context,d.actor,wasm,readers,{interval_ms:1}),publisher=new BrowserPrivatePublisher(writer,wasm,{timeout_ms:2000}),fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false},approve=r=>{e.approvals.push(r.operation);return true;};
    const publish=async(kind,id)=>{const outcomes=[];for(const [i,url] of d.urls.entries())outcomes.push(await publisher[kind](id,d.scalar,url,{republish:i!==0}));return outcomes.map(x=>x.status);};
    await watcher.run(async status=>{
     if(!e.readyId){const pair=JSON.parse(d.request).funding;e.readyId=await watcher.queueLocalReady(JSON.stringify([pair.initiator_ready,pair.participant_ready].find(v=>v.author_pubkey===d.actor)));}
     e.status=status;e.snapshot=(await writer.read()).snapshot;e.parked=true;await new Promise(resolve=>e.resume=resolve);e.parked=false;if(e.stop.signal.aborted)return;
     const step=e.step;e.step='idle';
     if(step==='ready')e.results.ready=await publish('publishReady',e.readyId);
     else if(step==='receive'){e.results.receive=[];for(const url of d.urls)e.results.receive.push(await watcher.pollPrivateControl(d.privateKey,url,{timeout_ms:1500}));}
     else if(step==='fund'){await watcher.freezeFunding(d.request,[d.locator],d.role==='Participant'?e.firstHeight:undefined);await watcher.queueFunding([d.locator],fees,approve,d.role==='Participant'?e.firstHeight:undefined);e.results.funding=await watcher.dispatchFunding([d.locator],fees,approve,d.role==='Participant'?e.firstHeight:undefined);}
     else if(step==='notice'){d.notices[d.leg]=await window.controlNoticeSign(d.notices[d.leg]);const id=await watcher.queueLocalFundingNotice(JSON.stringify(d.notices[d.leg]));e.results.notice=await publish('publishFundingNotice',id);}
     else if(step==='abort'||step==='ack'){const id=await watcher.queueLocalTerminalControl(e.controlEvent);e.results[step]=await publish('publishTerminalControl',id);}
     else if(step==='refund'){const p={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:JSON.parse(d.context).accept.payload.settlement[d.leg].min_net_amount};await writer.stageEmergencyRefund({backend:readers[d.leg],parameters_json:JSON.stringify(p),approve,signer:r=>window.controlRefundSigner(r)});e.results.refund=await writer.dispatchEmergencyRefund({backend:readers[d.leg],fee_policy:fees,max_fee_sat:'1000',approve});}
    },e.stop.signal);
   }).catch(error=>{if(!e.stop.signal.aborted)e.error=String(error);});
  },{role,leg,negotiation:!!f.negotiation,context:boundContexts[role]??raw,actor:actors[role],scalar:scalar.toString(16).padStart(64,'0'),privateKey:(scalar===1?21:22).toString(16).padStart(64,'0'),request:JSON.stringify(request),notices,urls,namespace:f.negotiation?terms.trade_id:(role==='Initiator'?'e6':'e7').repeat(32),keyByte:f.negotiation?(actors[role]===first.context.order.author_pubkey?21:22):(role==='Initiator'?61:62),locator:{root_height:'2',root_vout:'0',outpoint_txid:own.txid,outpoint_vout:'0',steps:[]},configs:Object.fromEntries(['first','second'].map(n=>[n,f.chains.find(c=>c.config.expected_profile_id===terms[n].chain_profile).config]))});
  journalData[role]=await p.evaluate(()=>({namespace:flow.d.namespace,keyByte:flow.d.keyByte,context:flow.d.context}));
 }
 const parked=async()=>{for(const p of Object.values(pages))await expect.poll(()=>p.evaluate(()=>({parked:flow.parked,error:flow.error??null})),{timeout:120000}).toEqual({parked:true,error:null});};
 const move=async(role,step)=>{await pages[role].evaluate(step=>{flow.step=step;flow.resume();},step);await expect.poll(()=>pages[role].evaluate(()=>flow.parked||!!flow.error),{timeout:120000}).toBe(true);expect(await pages[role].evaluate(()=>flow.error??null)).toBeNull();await parked();};
 try{
  await parked();for(const role of ['Initiator','Participant']){await move(role,'ready');expect(await pages[role].evaluate(()=>flow.results.ready)).toEqual(['accepted','accepted']);}
  for(const role of ['Initiator','Participant']){await move(role,'receive');expect(await pages[role].evaluate(()=>flow.snapshot.state.peer_ready)).toBe(true);if(f.negotiation)await pages[role].evaluate(()=>flow.readyReceived=flow.results.receive.map(x=>x.changed));}
  await move('Initiator','fund');const firstFunding=await pages.Initiator.evaluate(()=>flow.results.funding);expect(firstFunding.state).toBe('accepted');results.firstFunding=await control({action:'confirm_first_funding',txid:firstFunding.txid});
  await pages.Participant.evaluate(h=>flow.firstHeight=h,results.firstFunding.height);
  await move('Initiator','notice');await move('Participant','receive');expect(await pages.Participant.evaluate(()=>!!flow.snapshot.private_material.private_peer_funding_notice)).toBe(true);
  const currentFirstNotice=await pages.Initiator.evaluate(()=>flow.d.notices.first);await pages.Participant.evaluate(n=>{const r=JSON.parse(flow.d.request);r.first_notice=n;flow.d.request=JSON.stringify(r);},currentFirstNotice);
  await move('Participant','fund');const secondFunding=await pages.Participant.evaluate(()=>flow.results.funding);expect(secondFunding.state).toBe('accepted');results.secondFunding=await control({action:'confirm_second_funding',txid:secondFunding.txid});
  await move('Participant','notice');await move('Initiator','receive');expect(await pages.Initiator.evaluate(()=>!!flow.snapshot.private_material.private_peer_funding_notice)).toBe(true);
  if(f.negotiation)for(const role of ['Initiator','Participant']){
   const party=actors[role]===first.context.order.author_pubkey?'maker':'taker';Object.assign(results.negotiation.actors[party],await pages[role].evaluate(async()=>{const s=(await flow.writer.read()).snapshot,changed=kind=>flow.results[kind].map(x=>x.changed);return {binding_preserved:JSON.stringify(s.private_material.negotiation_binding)===JSON.stringify(negotiation.binding),ready_delivery:flow.results.ready,ready_received:flow.readyReceived,funding_notice_delivery:flow.results.notice,funding_notice_received:changed('receive'),peer_ready:s.state.peer_ready,peer_notice_txid:JSON.parse(s.private_material.private_peer_funding_notice.inner_event_json).payload.txid};}));
  }
  const now=String(Math.floor(Date.now()/1000)),own=first.request.initiator_ready,peer=first.request.participant_ready;
  const abort=signRiskEvent(own,e=>{e.message_type='ABORT';e.created_at=now;e.expires_at=String(BigInt(now)+300n);e.nonce='a1'.repeat(32);e.payload={trade_id:terms.trade_id,agreement_id:first.context.accept.payload.agreement_id,phase:'FUNDED',reason_code:'cancelled',known_transactions:[{leg:'first',txid:firstFunding.txid,kind:'funding'},{leg:'second',txid:secondFunding.txid,kind:'funding'}]};},initiator);
  const ack=signRiskEvent(peer,e=>{e.message_type='ABORT_ACK';e.created_at=now;e.expires_at=String(BigInt(now)+300n);e.nonce='a2'.repeat(32);e.payload={trade_id:terms.trade_id,agreement_id:first.context.accept.payload.agreement_id,abort_id:abort.event_id,stopped_actions:[]};},participant);
  await pages.Initiator.evaluate(raw=>flow.controlEvent=raw,JSON.stringify(abort));await move('Initiator','abort');await move('Participant','receive');
  await pages.Participant.evaluate(raw=>flow.controlEvent=raw,JSON.stringify(ack));await move('Participant','ack');await move('Initiator','receive');
  for(const role of ['Initiator','Participant'])expect(await pages[role].evaluate(()=>flow.results[flow.d.role==='Initiator'?'abort':'ack'])).toEqual(['accepted','accepted']);
  for(const role of ['Initiator','Participant']){
   const before=await pages[role].evaluate(()=>flow.snapshot.runtime.watch.round);for(let i=0;i<2;i++){await pages[role].evaluate(()=>flow.resume());await parked();}
   const retained=await pages[role].evaluate(()=>({round:flow.snapshot.runtime.watch.round,paused:flow.snapshot.runtime.watch.paused,state:flow.snapshot.state,receipt:flow.d.role==='Initiator'?flow.snapshot.private_material.private_peer_abort_ack.abort_id:flow.snapshot.private_material.private_peer_abort.inner_event_id}));
   expect(BigInt(retained.round)).toBeGreaterThanOrEqual(BigInt(before)+2n);expect(retained.paused).toBe(true);expect(retained.receipt).toBe(abort.event_id);expect(retained.state).toMatchObject({funding_released:true,recovery_only:true,secret_exposure_possible:false,settled:false});
   const early=await pages[role].evaluate(async()=>{let grants=0,signs=0,denied=false;try{await flow.writer.stageEmergencyRefund({backend:flow.readers[flow.d.leg],parameters_json:JSON.stringify({fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'1'}),approve:()=>{grants++;return true;},signer:()=>{signs++;return '00';}});}catch{denied=true;}const v=(await flow.writer.read()).snapshot;return {denied,grants,signs,absent:v.private_material.emergency_refunds===undefined};});expect(early).toEqual({denied:true,grants:0,signs:0,absent:true});
  }
  results.maturity=await control({action:'mature_refunds'});
  const confirmedSpends={};
  for(const role of ['Participant','Initiator']){
   const leg=role==='Participant'?'second':'first';
   if(f.mixed_redeem_leg===leg){
    // The isolated test controller installs this exceptional outcome; the quarantined app does not authorize it.
    const spend=htlcObservedSpend(wasm,{context:first.context,candidates:{first:{final:first.core},second:{final:second.core}}},leg,'redeem');
    confirmedSpends[leg]=await control({action:`confirm_${leg}_redeem`,txid:spend.txid,raw:spend.raw});
   }else{
    await move(role,'refund');const result=await pages[role].evaluate(()=>flow.results.refund);expect(result.state).toBe('accepted');
    confirmedSpends[leg]=await control({action:`confirm_${leg}_refund`,txid:result.txid});
    if(!f.mixed_redeem_leg)results[role+'Refund']=confirmedSpends[leg];
   }
  }
  results.actors={};
  for(const p of Object.values(pages))await p.evaluate(()=>flow.resume());await parked();
  if(f.mixed_redeem_leg){
   results.spends=confirmedSpends;
   const notices={first:await pages.Initiator.evaluate(()=>flow.d.notices.first),second:await pages.Participant.evaluate(()=>flow.d.notices.second)};
   for(const role of ['Initiator','Participant']){
    results.actors[role]=await pages[role].evaluate(async notices=>{
     const e=flow,{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js');
     const before=await e.writer.read(),chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'120'},terms=JSON.parse(e.d.context).accept.payload.settlement;
     const parameters={policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'};
     const snapshots={first:await e.readers.first.getVerifiedSnapshot(),second:await e.readers.second.getVerifiedSnapshot()},bindings=Object.fromEntries(['first','second'].map(n=>[n,JSON.stringify({type:'notice',leg:n,event:notices[n]})])),legs={};
     const agreement=JSON.parse(e.wasm.validate_swap_agreement(JSON.stringify(JSON.parse(e.d.context).order),JSON.stringify(JSON.parse(e.d.context).take),JSON.stringify(JSON.parse(e.d.context).accept),JSON.stringify(JSON.parse(e.d.context).asset_limits),JSON.parse(e.d.context).now_utc));
     for(const leg of ['first','second'])legs[leg]=(await e.readers[leg].getRecoveryContractObservation(snapshots[leg],agreement[leg].script_pubkey,'1',[],e.d.context,e.d.actor,bindings[leg])).contract;
     let settlement_rejected=false,journal_review_rejected=false,settlement_callback_count=0;
     try{await e.readers.first.withSettlementReview(snapshots.first,e.readers.second,snapshots.second,e.d.context,e.d.actor,bindings,{first:'1',second:'1'},parameters,()=>{settlement_callback_count++;});}catch(error){if(!String(error).includes('invalid browser confirmed settlement review'))throw error;settlement_rejected=true;}
     try{await new BrowserSwapWatcher(e.writer,e.d.context,e.d.actor,e.wasm,e.readers).withSettlementReview(parameters,()=>{settlement_callback_count++;});}catch(error){if(!String(error).includes('invalid browser confirmed settlement review'))throw error;journal_review_rejected=true;}
     const after=await e.writer.read(),journal_unchanged=JSON.stringify(after)===JSON.stringify(before);
     e.stop.abort();e.resume();await e.running;e.journal.close();const cold=await Swap.open(e.d.namespace,new Uint8Array(32).fill(e.d.keyByte),e.wasm);
     try{const saved=await cold.withWriter(w=>w.read());return {legs,settlement_rejected,journal_review_rejected,settlement_callback_count,journal_unchanged,
      cold_history_preserved:JSON.stringify(saved.snapshot.private_material)===JSON.stringify(before.snapshot.private_material)&&JSON.stringify(saved.snapshot.outbox)===JSON.stringify(before.snapshot.outbox),recovery_only:saved.snapshot.state.recovery_only,paused:saved.snapshot.runtime.watch.paused};}finally{cold.close();}
    },notices);
    expect(results.actors[role]).toMatchObject({settlement_rejected:true,journal_review_rejected:true,settlement_callback_count:0,journal_unchanged:true,cold_history_preserved:true,recovery_only:true,paused:true});
   }
   const makerRole=actors.Initiator===first.context.order.author_pubkey?'Initiator':'Participant';
   results.inventory_result=await pages[makerRole].evaluate(async()=>{
    const e=flow,{BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),{BrowserChainBackend:Backend}=await import('/dist/chain-backend.js');
    const order=await Maker.open(inventoryOrder.id,inventoryOrder.key,e.wasm),swap=await Swap.open(e.d.namespace,new Uint8Array(32).fill(e.d.keyByte),e.wasm);let proof_requests=0,approval_requests=0,network_sends=0,rejected_attempts=0,private_sender_rejected=false;
    const readers=Object.fromEntries(Object.entries(e.d.configs).map(([n,c])=>[n,new Backend(c,e.wasm,(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined||['broadcast','funding_preflight'].includes(q.op)){network_sends++;throw Error('mixed inventory tried funds upload');}return fetch(url,o);})]));
    const terms=JSON.parse(e.d.context).accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'120'},parameters={policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'};
    try{
     const beforeOrder=await order.read(),beforeSwap=await swap.withWriter(w=>w.read());
     for(let i=0;i<2;i++)try{await order.resolveRecoveredSwapInventory(swap,{first_backend:readers.first,second_backend:readers.second,parameters,proof_provider:()=>{proof_requests++;throw Error('mixed asked for ownership');},approve:()=>{approval_requests++;return true;}});}catch(error){if(!String(error).includes('invalid browser confirmed settlement review'))throw error;rejected_attempts++;}
     const afterOrder=await order.read(),afterSwap=await swap.withWriter(w=>w.read());try{await order.withPrivateSender(JSON.parse(e.d.context).accept.event_id+':ACCEPT',()=>{network_sends++;});}catch{private_sender_rejected=true;}
     order.close();swap.close();const coldOrder=await Maker.open(inventoryOrder.id,inventoryOrder.key,e.wasm),coldSwap=await Swap.open(e.d.namespace,new Uint8Array(32).fill(e.d.keyByte),e.wasm);
     try{const savedOrder=await coldOrder.read(),savedSwap=await coldSwap.withWriter(w=>w.read());
      return {format:'purity-browser-core-mixed-inventory-v1',role:e.d.role,before_ledger_json:beforeOrder.ledger_json,ledger_json:afterOrder.ledger_json,source_order_revision:beforeOrder.revision,result_order_revision:afterOrder.revision,
       proof_requests,approval_requests,network_sends,rejected_attempts,private_sender_rejected,order_recovery_only:afterOrder.recovery_only,swap_recovery_only:afterSwap.snapshot.state.recovery_only,
       swap_unchanged:beforeSwap.revision===afterSwap.revision&&JSON.stringify(beforeSwap.snapshot)===JSON.stringify(afterSwap.snapshot),checkpoint_absent:afterSwap.snapshot.private_material.inventory_resolution===undefined,
       cold_ledger_preserved:savedOrder.ledger_json===beforeOrder.ledger_json&&savedOrder.recovery_only,cold_history_preserved:JSON.stringify(savedSwap.snapshot)===JSON.stringify(afterSwap.snapshot)&&savedSwap.snapshot.state.recovery_only};
     }finally{coldOrder.close();coldSwap.close();}
    }finally{order.close();swap.close();}
   });
   expect(results.inventory_result).toMatchObject({rejected_attempts:2,proof_requests:0,approval_requests:0,network_sends:0,swap_unchanged:true,checkpoint_absent:true,cold_ledger_preserved:true,cold_history_preserved:true});
   if(f.tls){const saved=await collectControlTlsRecovery(pages,browser);results.tls_recovery=saved.proof;results.tls_evidence=await collectControlTlsEvidence(pages,f.tls,saved.recovery_contexts);}
   results.limits=['isolated regtest with public fixture keys','exceptional redeem installed by test controller after ABORT; not application-approved reveal','mixed outcome is not a completed trade or refund; reservation remains quarantined',f.tls?'normal isolated-profile TLS and official page endpoint denial; no mainnet or receipt approval':'no mainnet, TLS or receipt approval'];
   await testInfo.attach('browser-control-evidence',{body:Buffer.from(JSON.stringify(results)),contentType:'application/json'});return;
  }
  results.settlement_reviews={};
  const actualNotices={first:await pages.Initiator.evaluate(()=>flow.d.notices.first),second:await pages.Participant.evaluate(()=>flow.d.notices.second)};
  for(const role of ['Initiator','Participant']){
   const summary=await pages[role].evaluate(async notices=>{
    const e=flow,terms=JSON.parse(e.d.context).accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'120'};
    const before=(await e.writer.read()).snapshot,parameters={policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'};
    const snapshots={first:await e.readers.first.getVerifiedSnapshot(),second:await e.readers.second.getVerifiedSnapshot()};
    const bindings=Object.fromEntries(['first','second'].map(n=>[n,JSON.stringify({type:'notice',leg:n,event:notices[n]})]));
    let rejected=0;for(const change of [p=>p.policy.first.min_confirmations='2',p=>p.policy.second.min_chainwork_delta='3']){const p=structuredClone(parameters);change(p);try{await e.readers.first.withSettlementReview(snapshots.first,e.readers.second,snapshots.second,e.d.context,e.d.actor,bindings,{first:'1',second:'1'},p,()=>{throw Error('weak chain evidence reached callback');});}catch(error){if(String(error).includes('weak chain evidence'))throw error;rejected++;}}
    const reviewed=await e.readers.first.withSettlementReview(snapshots.first,e.readers.second,snapshots.second,e.d.context,e.d.actor,bindings,{first:'1',second:'1'},parameters,(_review,s)=>s);
    const history={};let count=0;
    for(const n of ['first','second']){
     const spend=before.runtime.watch.legs[n].known_spends.find(v=>v.txid===reviewed[n].spend.txid&&v.block_hash===reviewed[n].spend.block_hash);
     if(!spend?.first_tip)throw Error('actual watch lacks immutable first spend tip');
     history[n]={anchors:[{spending_txid:spend.txid,spending_block:spend.block_hash,spending_height:spend.height,tip:spend.first_tip}],prior_tip:null,prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'};count++;
    }
    const historyReviewed=await e.readers.first.withSettlementReview(snapshots.first,e.readers.second,snapshots.second,e.d.context,e.d.actor,bindings,{first:'1',second:'1'},parameters,(_r,s)=>s,undefined,history);
    const {BrowserSwapWatcher}=await import('/dist/watcher.js');
    const source=await new BrowserSwapWatcher(e.writer,e.d.context,e.d.actor,e.wasm,e.readers).getSettlementSourceCatalogue();
    const journalReviewed=await new BrowserSwapWatcher(e.writer,e.d.context,e.d.actor,e.wasm,e.readers).withSettlementReview(parameters,(_r,s)=>s);
    if(journalReviewed.journal_revision!==source.journal_revision||journalReviewed.writer_epoch!==source.writer_epoch||journalReviewed.state_digest!==source.state_digest)throw Error('complete source binding changed');
    const journalSourceBinding={journal_revision:source.journal_revision,writer_epoch:source.writer_epoch,state_digest:source.state_digest};
    if(JSON.stringify((await e.writer.read()).snapshot)!==JSON.stringify(before))throw Error('read-only settlement modified journal');
    return {reviewed,history_reviewed:historyReviewed,history_record_count:count,journal_reviewed:journalReviewed,journal_source_binding:journalSourceBinding,rejected_policy_cases:rejected,journal_unchanged:true};
   },actualNotices);
   expect(summary.rejected_policy_cases).toBe(2);expect(summary.journal_unchanged).toBe(true);expect(summary.reviewed).toMatchObject({outcome:'refunded',inventory_release_authorized:false,receipt_authorized:false,reorg_history:'caller_must_verify'});expect(summary.history_reviewed).toMatchObject({reorg_history:'verified_supplied_recorded_paths',first_verified_reorg_floor:'0',second_verified_reorg_floor:'0',history_scope:'supplied_records_only',inventory_release_authorized:false});results.settlement_reviews[role]=summary;
  }
  for(const role of ['Initiator','Participant']){const p=pages[role];const saved=await p.evaluate(async()=>{const e=flow,v=(await e.writer.read()).snapshot;e.stop.abort();e.resume();await e.running;e.journal.close();const {BrowserSwapJournal}=await import('/dist/journal.js'),j=await BrowserSwapJournal.open(e.d.namespace,new Uint8Array(32).fill(e.d.keyByte),e.wasm);try{return await j.withWriter(async w=>{const cold=(await w.read()).snapshot;return {role:e.d.role,paused:!!cold.runtime.watch.paused,state:cold.state,refund_count:cold.private_material.emergency_refunds.length,attempt_count:cold.private_material.emergency_refund_attempts.length,receipt_retained:!!cold.private_material[e.d.role==='Initiator'?'private_peer_abort_ack':'private_peer_abort']&&JSON.stringify(cold.private_material)===JSON.stringify(v.private_material),outbox_retained:JSON.stringify(cold.outbox)===JSON.stringify(v.outbox),public_secret:!!cold.runtime.public_secret_observed||!!cold.runtime.public_mempool_preimage_observed,approvals:e.approvals,uploads:e.uploads};});}finally{j.close();}});expect(saved).toMatchObject({paused:true,refund_count:1,attempt_count:1,receipt_retained:true,outbox_retained:true,public_secret:false});expect(saved.state).toMatchObject({recovery_only:true,settled:false,secret_exposure_possible:false});results.actors[role]=saved;}
  const makerRole=actors.Initiator===first.context.order.author_pubkey?'Initiator':'Participant';
  results.inventory_result=await pages[makerRole].evaluate(async()=>{
   const e=flow,{BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),{BrowserChainBackend:Backend}=await import('/dist/chain-backend.js');
   const order=await Maker.open(inventoryOrder.id,inventoryOrder.key,e.wasm),swap=await Swap.open(e.d.namespace,new Uint8Array(32).fill(e.d.keyByte),e.wasm);
   let proof_requests=0,approval_requests=0,network_sends=0;const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
   const readers=Object.fromEntries(Object.entries(e.d.configs).map(([n,c])=>[n,new Backend(c,e.wasm,(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined||['broadcast','funding_preflight'].includes(q.op)){network_sends++;throw Error('inventory tried money upload');}return fetch(url,o);})]));
   const terms=JSON.parse(e.d.context).accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'120'},parameters={policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'};
   const beforeOrder=await order.read(),beforeSwap=await swap.withWriter(w=>w.read());let ordinary_funds_rejected=false,private_sender_rejected=false;
   try{
    const decision=await order.resolveRecoveredSwapInventory(swap,{first_backend:readers.first,second_backend:readers.second,parameters,proof_provider:q=>{proof_requests++;return window.controlInventoryProof(q);},approve:q=>{if(q.operation!=='APPROVE_INVENTORY_RESOLUTION'||q.body.resolution!=='RefundConfirmed'||!q.keys_verified)throw Error('wrong inventory approval');approval_requests++;return true;}});
    const afterOrder=await order.read(),afterSwap=await swap.withWriter(async w=>{
     const saved=await w.read();try{await w.stageEmergencyRefund({});}catch{ordinary_funds_rejected=true;}return saved;
    });
    try{await order.withPrivateSender(JSON.parse(e.d.context).accept.event_id+':ACCEPT',()=>{network_sends++;});}catch{private_sender_rejected=true;}
    const duplicate=await order.resolveRecoveredSwapInventory(swap,{first_backend:readers.first,second_backend:readers.second,parameters,proof_provider:()=>{throw Error('history retry asks new proof');},approve:()=>{throw Error('history retry asks new consent');}});
    order.close();swap.close();const coldOrder=await Maker.open(inventoryOrder.id,inventoryOrder.key,e.wasm),coldSwap=await Swap.open(e.d.namespace,new Uint8Array(32).fill(e.d.keyByte),e.wasm);
    try{
     const cold=await coldOrder.read(),saved=await coldSwap.withWriter(w=>w.read());
     return {format:'purity-browser-core-refund-inventory-v1',role:e.d.role,before_ledger_json:beforeOrder.ledger_json,ledger_json:afterOrder.ledger_json,checkpoint_ledger_json:afterSwap.snapshot.private_material.inventory_resolution.ledger_json,
      source_order_revision:beforeOrder.revision,result_order_revision:afterOrder.revision,source_swap_revision:beforeSwap.revision,result_swap_revision:afterSwap.revision,decision,duplicate,proof_requests,approval_requests,network_sends,ordinary_funds_rejected,private_sender_rejected,
      order_recovery_only:afterOrder.recovery_only,swap_recovery_only:afterSwap.snapshot.state.recovery_only,source_private_history_preserved:Object.entries(beforeSwap.snapshot.private_material).every(([k,v])=>same(v,afterSwap.snapshot.private_material[k])),source_outbox_preserved:same(beforeSwap.snapshot.outbox,afterSwap.snapshot.outbox),cold_ledger_preserved:cold.ledger_json===afterOrder.ledger_json&&cold.recovery_only,cold_checkpoint_preserved:saved.snapshot.private_material.inventory_resolution.ledger_json===afterOrder.ledger_json&&saved.snapshot.state.recovery_only};
    }finally{coldOrder.close();coldSwap.close();}
   }finally{order.close();swap.close();}
  });
  expect(results.inventory_result.decision).toMatchObject({inventory_release_authorized:true,funds_authorized:false,recovery_reactivated:false});expect(results.inventory_result.duplicate.inventory_release_authorized).toBe(false);
  if(f.tls){const saved=await collectControlTlsRecovery(pages,browser);results.tls_recovery=saved.proof;Object.assign(tlsRecovery,saved.recovery_contexts);}
  if(f.post_refund_reorg){
   for(const role of ['Initiator','Participant']){
    const p=pages[role];await p.reload();await expect(p.locator('#connect')).toBeEnabled();await p.evaluate(async d=>{
     const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:S}=await import('/dist/journal.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher:W}=await import('/dist/watcher.js');
     const e=window.flow={d,wasm:w,journal:await S.open(d.namespace,new Uint8Array(32).fill(d.keyByte),w),stop:new AbortController(),step:'idle',parked:false,approvals:[],uploads:[],signatures:0,queryLegs:[]};
     e.running=e.journal.withWriter(async writer=>{
      e.writer=writer;const readers=e.readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new B(c,w,async(url,o)=>{const q=JSON.parse(o.body);if(e.refunding)e.queryLegs.push(n);if(q.raw!==undefined){const s=(await writer.read()).snapshot;if(!e.candidate||q.raw!==e.candidate.raw_hex||s.private_material.emergency_refund_attempts.length!==e.source.private_material.emergency_refund_attempts.length+1||s.private_material.emergency_refund_attempts.at(-1).body.candidate_context!==e.candidate.context)throw Error('refund upload lacks exact new durable attempt');e.uploads.push(q.op);}return fetch(url,o);})]));
      const watch=new W(writer,d.context,d.actor,w,readers,{interval_ms:1});
      await watch.run(async()=>{e.snapshot=(await writer.read()).snapshot;e.parked=true;await new Promise(r=>e.resume=r);e.parked=false;if(e.stop.signal.aborted)return;const step=e.step;e.step='idle';if(step==='refund'){
       e.refunding=true;try{const approve=r=>{e.approvals.push(r.operation);return true;},terms=JSON.parse(d.context).accept.payload.settlement[d.leg];e.candidate=await writer.stageEmergencyRefund({backend:readers[d.leg],parameters_json:JSON.stringify({fee_sat:'2000',local_fee_cap:'2000',local_min_net_amount:terms.min_net_amount}),approve,signer:r=>{e.signatures++;return window.controlRefundSigner(r);}});e.outcome=await writer.dispatchEmergencyRefund({backend:readers[d.leg],fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false},max_fee_sat:'2000',approve});}finally{e.refunding=false;}
      }},e.stop.signal);
     }).catch(error=>e.error=String(error));
    },{role,leg:role==='Initiator'?'first':'second',context:journalData[role].context,actor:actors[role],namespace:journalData[role].namespace,keyByte:journalData[role].keyByte,configs:Object.fromEntries(['first','second'].map(n=>[n,f.chains.find(c=>c.config.expected_profile_id===terms[n].chain_profile).config]))});
   }
   await parked();for(const p of Object.values(pages))await p.evaluate(async()=>{flow.source=(await flow.writer.read()).snapshot;});
   await control({action:'remove_refunds'});for(const p of Object.values(pages))await p.evaluate(()=>flow.resume());await parked();
   const confirmed={};for(const role of ['Participant','Initiator']){await move(role,'refund');const r=await pages[role].evaluate(()=>flow.outcome);expect(r.state).toBe('accepted');const n=role==='Participant'?'second':'first';confirmed[role]=await control({action:`confirm_protective_${n}_refund`,txid:r.txid});for(const p of Object.values(pages))await p.evaluate(()=>flow.resume());await parked();}
   const actorsAfter={};for(const role of ['Initiator','Participant'])actorsAfter[role]=await pages[role].evaluate(async confirmed=>{
    const e=flow,s=(await e.writer.read()).snapshot,old=e.source,m=s.private_material,before=old.private_material;
    const watch=v=>({round:v.runtime.watch.round,legs:Object.fromEntries(Object.entries(v.runtime.watch.legs).map(([n,x])=>[n,{tip_hash:x.last.tip_hash,tip_height:x.last.tip_height,reorg_seen:x.reorg_seen,error:x.error,known_output_count:x.known_outputs.length,known_spend_count:x.known_spends.length}]))});
    return {leg:e.d.leg,cold_initial:true,state:s.state,source_state:old.state,checkpoint:m.inventory_resolution??null,source_checkpoint:before.inventory_resolution??null,old_material_preserved:Object.entries(before).every(([k,v])=>JSON.stringify(Array.isArray(v)?m[k]?.slice(0,v.length):m[k])===JSON.stringify(v)),outbox_preserved:JSON.stringify(s.outbox)===JSON.stringify(old.outbox),public_secret:!!s.runtime.public_secret_observed||!!s.runtime.public_mempool_preimage_observed,approvals:e.approvals,signatures:e.signatures,query_legs:e.queryLegs,raw_uploads:e.uploads,candidate:e.candidate,attempt_candidate_context:m.emergency_refund_attempts.at(-1).body.candidate_context,dispatch_context:m.emergency_refund_attempts.at(-1).context,delivery_attempt_context:m.emergency_refund_deliveries.at(-1).attempt_context,outcome:e.outcome,confirmed,new_candidates:m.emergency_refunds.length-before.emergency_refunds.length,new_attempts:m.emergency_refund_attempts.length-before.emergency_refund_attempts.length,new_deliveries:m.emergency_refund_deliveries.length-before.emergency_refund_deliveries.length,watch:watch(s),source_watch:watch(old)};
   },confirmed[role]);
   const ledger=await pages[makerRole].evaluate(async id=>{const {BrowserMakerOrderJournal:M}=await import('/dist/order-journal.js'),j=await M.open(id,new Uint8Array(32).fill(81),flow.wasm);try{return (await j.read()).ledger_json;}finally{j.close();}},first.context.order.event_id);
   results.post_refund_reorg={format:'purity-browser-post-refund-reorg-v1',ledger_json:ledger,actors:actorsAfter};
  }
  if(f.tls)results.tls_evidence=await collectControlTlsEvidence(pages,f.tls,tlsRecovery);
  results.limits=['isolated regtest and public fixture keys only','one confirmation is an explicitly configured regtest inventory policy, not production finality',f.negotiation?'actual static ORDER discovery / private TAKE and ACCEPT / bound journals / controls over normal TLS with official page endpoints denied; pre-signed public fixture events and keys remain test inputs; no production PKI, mainnet or trade receipt proof':f.tls?'normal HTTPS/WSS via isolated-profile test CA with official page endpoints denied; no production PKI, mainnet, live TAKE/ACCEPT or trade receipt proof':'no mainnet, TLS, live TAKE/ACCEPT delivery or trade receipt proof'];
  await testInfo.attach('browser-control-evidence',{body:Buffer.from(JSON.stringify(results)),contentType:'application/json'});
 }finally{for(const p of Object.values(pages))await p.evaluate(async()=>{if(window.flow){flow.stop.abort();flow.resume?.();await flow.running;flow.journal.close();}}).catch(()=>{});await other?.close();}
});

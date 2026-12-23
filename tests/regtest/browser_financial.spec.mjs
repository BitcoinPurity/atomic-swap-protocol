import {collectControlTlsRecovery} from './browser_control_tls.mjs';
import {runBrowserReceiptLifecycle} from './browser_receipt_lifecycle.mjs';
import {runBrowserNegotiation} from './browser_negotiation.mjs';
import {test,expect,probeOfficialTlsDenial,readTlsNetwork} from './browser_tls_fixtures.mjs';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {receiptEvent} from '../helpers/receipt-proof.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('actual Chrome journals create both funding states and execute the two protective redeem legs on independent Core nodes',async({page,context,browser},testInfo)=>{
 const path=process.env.PURITY_LIVE_BROWSER_SWAP_FIXTURE;
 expect(path,'requires isolated real Core financial fixture').toBeTruthy();
 const f=JSON.parse(readFileSync(path,'utf8')),c=f.browser_swap_case,[first,second]=c.candidates,terms=first.context.accept.payload.settlement,ctx=JSON.stringify(first.context);
 const relayUrls=c.tls?.relays??['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];
 const actors={Initiator:terms.initiator_party==='maker'?first.context.order.author_pubkey:first.context.take.author_pubkey,Participant:terms.initiator_party==='maker'?first.context.take.author_pubkey:first.context.order.author_pubkey};
 const agreed=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(first.context.order),JSON.stringify(first.context.take),JSON.stringify(first.context.accept),JSON.stringify(first.context.asset_limits),first.context.now_utc));
 const firstNotice=second.review_notice,participantScalar=terms.initiator_party==='maker'?2:1;
 const secondNotice=signRiskEvent(firstNotice,b=>{b.author_pubkey=actors.Participant;b.nonce='99'.repeat(32);b.payload.leg='second';b.payload.txid=second.core.txid;b.payload.amount=terms.second.amount;b.payload.script_hash=agreed.second.script_pubkey.slice(4);},participantScalar);
 const negotiatedContext=c.negotiation===true?await browser.newContext():null,pages={Initiator:page,Participant:await (negotiatedContext??context).newPage()},results={};
 if(c.negotiation===true)results.negotiation=await runBrowserNegotiation(pages,first.context,{relay_urls:relayUrls});
 const tlsRecovery={};if(c.tls)for(const p of Object.values(pages))await probeOfficialTlsDenial(p);
 const boundContexts={};if(c.negotiation===true)for(const role of ['Initiator','Participant'])boundContexts[role]=await pages[role].evaluate(()=>negotiation.context_json);
 const control=async action=>{const r=await fetch(c.control,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(action)});expect(r.status).toBe(200);return r.json();};
 for(const role of ['Initiator','Participant']){
  const p=pages[role];if(c.negotiation!==true)await p.goto('/');
  if(actors[role]===first.context.order.author_pubkey){
   if(c.receipt_proof)await p.exposeFunction('fixtureCurrentReceipt',(body,key,now)=>receiptEvent({f:{context:first.context,now}},body,key));
   await p.exposeFunction('settledInventoryProof',q=>{expect(q.purpose).toBe('local-inventory-resolution-ownership');expect(JSON.stringify(q)).not.toContain('07'.repeat(32));return JSON.stringify(recoveryProof(q.keys,q.context));});
   if(c.negotiation!==true)await p.evaluate(async context=>{
    const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js');let now=context.now_utc;
    const order=await Maker.create(JSON.stringify(context.order),JSON.stringify(context.asset_limits),context.order.author_pubkey,new Uint8Array(32).fill(81),w,{clock:()=>now});
    await order.accept(JSON.stringify(context.take),JSON.stringify(context.accept));now=String(Math.floor(Date.now()/1000));order.close();
   },first.context);
  }
  if(c.unfunded_recovery)await p.exposeFunction('unfundedOwnership',r=>{expect(r.purpose).toBe('local-recovery-ownership');expect(JSON.stringify(r)).not.toContain('07'.repeat(32));return JSON.stringify(recoveryProof(r.keys,r.context));});
  if(c.watch_resume)await p.exposeFunction('watchOwnership',r=>{expect(r.purpose).toBe('local-watch-resume-ownership');expect(JSON.stringify(r)).not.toContain('07'.repeat(32));return JSON.stringify(recoveryProof(r.keys,r.context));});
  await p.exposeFunction('financialSigner',r=>{
   expect(JSON.stringify(r)).not.toContain('07'.repeat(32));
   const t=r.template??r;
   for(let n=1;n<=40;n++){const k=new Uint8Array(32);k[31]=n;if(Buffer.from(secp256k1.getPublicKey(k,true)).toString('hex')===t.signing_pubkey)return JSON.parse(wasm.sign_swap_spend(ctx,r.spend_request_json,t.unsigned_tx_hex,Buffer.from(k).toString('hex'))).signature_hex;}
   throw Error('public fixture signer key missing');
  });
  const leg=role==='Initiator'?'first':'second',candidate=role==='Initiator'?first:second,own=f.chains.find(v=>v.config.expected_profile_id===terms[leg].chain_profile).review_input;
  const request={first_notice:leg==='first'?null:firstNotice,funding:candidate.request,candidate:{signed_tx_hex:candidate.core.signed_tx_hex,change_pubkey:candidate.change_pubkey},policy:{max_own_amount:terms[leg].amount,min_root_depth:'2',min_first_confirmations:'1',min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'120',min_refund_headroom_seconds:'600'}};
  const data={role,relays:relayUrls,negotiation:c.negotiation===true,receipt_lifecycle:c.receipt_lifecycle===true,unfunded_recovery:c.unfunded_recovery===true,context:c.negotiation===true?await p.evaluate(()=>negotiation.context_json):ctx,actor:actors[role],request:JSON.stringify(request),namespace:c.negotiation===true?terms.trade_id:(role==='Initiator'?'e1':'e2').repeat(32),keyByte:c.negotiation===true?(actors[role]===first.context.order.author_pubkey?21:22):(role==='Initiator'?21:22),firstNotice,secondNotice,locator:{root_height:'2',root_vout:'0',outpoint_txid:own.txid,outpoint_vout:'0',steps:[]},configs:Object.fromEntries(['first','second'].map(n=>[n,f.chains.find(v=>v.config.expected_profile_id===terms[n].chain_profile).config])),versions:Object.fromEntries(['first','second'].map(n=>[n,String(f.chains.find(v=>v.config.expected_profile_id===terms[n].chain_profile).version)]))};
  await p.evaluate(async data=>{
   const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
   const s=new wasm.BrowserSwapState(data.context,data.actor),meta=JSON.parse(s.snapshot());s.free();
   const private_material={signed_context_json:data.context,local_author_pubkey:data.actor};if(data.receipt_lifecycle){private_material.negotiation_keys={encryption_key_hex:(data.actor===JSON.parse(data.context).order.author_pubkey?21:22).toString(16).padStart(64,'0')};}if(data.role==='Initiator')private_material.local_secret={secret_hash:JSON.parse(data.context).accept.payload.settlement.secret_hash,secret_hex:'07'.repeat(32)};
   let journal=data.negotiation?negotiation.swap:await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(data.keyByte),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material,runtime:{},outbox:[]},wasm);
   window.money={data,wasm,journal,parked:false,step:'idle',stop:new AbortController(),results:{},approvals:[],uploads:[]};const e=window.money;
   if(data.unfunded_recovery){
    journal.close();journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(data.keyByte),wasm);e.journal=journal;
    e.unfundedRecovery=await journal.withWriter(async writer=>{
     const source=await writer.read(),before=source.snapshot;let denied=false,proofRequests=0,approvalRequests=0;
     const copy=structuredClone(before);copy.state.recovery_only=false;try{await writer.commit(source.revision,copy);}catch{denied=true;}
     const query=(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined||q.op==='broadcast'||q.op==='funding_preflight')throw Error('unfunded recovery tried money upload');return fetch(url,o);};
     const readers=Object.fromEntries(Object.entries(data.configs).map(([n,config])=>[n,new BrowserChainBackend(config,wasm,query)]));
     const approved=await writer.authorizeRecovery({scope:'locally-unfunded',first_backend:readers.first,second_backend:readers.second,proof_provider:r=>{proofRequests++;return window.unfundedOwnership(r);},approve:r=>{if(r.operation!=='APPROVE_RECOVERY'||r.keys_verified!==true||!Object.isFrozen(r.body.review.chains.first))throw Error('invalid unfunded approval');approvalRequests++;return true;}});
     const after=(await writer.read()).snapshot,expected=structuredClone(before);expected.state.recovery_only=false;expected.runtime.control=after.runtime.control;expected.private_material.recovery_authorizations=after.private_material.recovery_authorizations;
     if(JSON.stringify(expected)!==JSON.stringify(after)||before.state.funding_released||before.state.ready_sent||before.private_material.recovery_origin.source_revision!=='0'||!denied)throw Error('draft recovery changed source history');
     const record=after.private_material.recovery_authorizations.at(-1),observations=Object.fromEntries(Object.entries(record.body.review.chains).map(([name,x])=>[name,{profile:x.tip.profile,tip_hash:x.tip.tip_hash,tip_height:x.tip.height,tip_mtp:x.tip.mtp,tip_chainwork:x.tip.chainwork,script_pubkey:x.script_pubkey,start_height:x.script.start_height,matches:x.script.matches.length,candidates:x.candidate_scan.candidates.length,pool_transactions:Number(x.candidate_scan.pool_transactions_supplied)}]));
     return {format:'purity-browser-unfunded-continuation-evidence-v1',review_format:record.body.review.format,authorization_context:approved.context,origin:before.private_material.recovery_origin,source_isolated:before.state.recovery_only,source_funding_released:before.state.funding_released,source_ready_sent:before.state.ready_sent,origin_preserved:JSON.stringify(before.private_material.recovery_origin)===JSON.stringify(after.private_material.recovery_origin),history_preserved:true,ordinary_activation_rejected:denied,proof_requests:proofRequests,approval_requests:approvalRequests,history_count:after.private_material.recovery_authorizations.length,new_trades_allowed:approved.new_trades_allowed,funds_authorized:approved.funds_authorized,broadcast_authorized:approved.broadcast_authorized,secret_exposure_authorized:approved.secret_exposure_authorized,recovery_reactivated:approved.recovery_reactivated,observations};
    });
   }
   e.start=()=>e.journal.withWriter(async writer=>{
    e.writer=writer;const query=async(url,o)=>{const q=JSON.parse(o.body);if(['funding_preflight','broadcast'].includes(q.op)){
     const v=(await writer.read()).snapshot,own=JSON.parse(data.request).candidate.signed_tx_hex;
     if(q.raw===own){if(q.op==='broadcast'&&!v.private_material.funding_attempt_1)throw Error('funding upload without durable attempt');}
     else if(data.role==='Initiator'){if(!v.private_material.first_redeem_attempt_1||!v.state.secret_exposure_possible)throw Error('private upload without exposure and attempt');}
     else if(!v.private_material.participant_redeem_attempts?.length)throw Error('participant upload without attempt');
     e.uploads.push(q.op);
    }return fetch(url,o);};
    e.readers=Object.fromEntries(Object.entries(data.configs).map(([n,config])=>[n,new BrowserChainBackend(config,wasm,query)]));
    const watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,e.readers,{interval_ms:1});e.watcher=watcher;
    const fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false},policy={first_fee:fees,second_fee:fees,first_node_version:data.versions.first,second_node_version:data.versions.second,require_full_rbf:false};
    const approve=r=>{e.approvals.push(r.operation);return true;};
    await watcher.run(async status=>{
     if(!e.ready){const pair=[JSON.parse(data.request).funding.initiator_ready,JSON.parse(data.request).funding.participant_ready];e.readyId=await watcher.queueLocalReady(JSON.stringify(pair.find(v=>v.author_pubkey===data.actor)));if(!data.negotiation)await watcher.recordPeerReady(JSON.stringify(pair.find(v=>v.author_pubkey!==data.actor)));e.ready=true;}
     e.view=(await writer.read()).snapshot;e.status=status;e.parked=true;
     await new Promise(resolve=>{e.resume=resolve;});e.parked=false;if(e.stop.signal.aborted)return;
     const step=e.step;e.step='idle';
     if(step==='ready'||step==='notice'){
      if(step==='notice'){const name=data.role==='Initiator'?'firstNotice':'secondNotice',{event_id,signature,...body}=data[name],now=String(Math.floor(Date.now()/1000)),random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');body.created_at=now;body.expires_at=String(BigInt(now)+300n);body.nonce=random();data[name]=JSON.parse(wasm.sign_event(JSON.stringify(body),negotiation.material.identity_key_hex,random(),now));}
      const {BrowserPrivatePublisher:P}=await import('/dist/private-relay.js'),publisher=new P(writer,wasm,{timeout_ms:2000}),id=step==='ready'?e.readyId:await watcher.queueLocalFundingNotice(JSON.stringify(data.role==='Initiator'?data.firstNotice:data.secondNotice));e.results[step]=[];
      for(const [i,url] of data.relays.entries())e.results[step].push((await (step==='ready'?publisher.publishReady(id,negotiation.material.identity_key_hex,url,{republish:i!==0}):publisher.publishFundingNotice(id,negotiation.material.identity_key_hex,url,{republish:i!==0}))).status);
     }else if(step==='receive'){
      e.results.receive=[];for(const url of data.relays)e.results.receive.push((await watcher.pollPrivateControl(negotiation.material.encryption_key_hex,url,{timeout_ms:700})).changed);
      const peer=(await writer.read()).snapshot.private_material.private_peer_funding_notice;if(peer){data[data.role==='Initiator'?'secondNotice':'firstNotice']=JSON.parse(peer.inner_event_json);if(data.role==='Participant'){const request=JSON.parse(data.request);request.first_notice=data.firstNotice;data.request=JSON.stringify(request);}}
     }else if(step==='fund'){
      await watcher.freezeFunding(data.request,[data.locator],data.role==='Participant'?e.firstHeight:undefined);
      await watcher.queueFunding([data.locator],fees,approve,data.role==='Participant'?e.firstHeight:undefined);
      e.results.funding=await watcher.dispatchFunding([data.locator],fees,approve,data.role==='Participant'?e.firstHeight:undefined);
     }else if(step==='reveal'){
      const terms=JSON.parse(data.context).accept.payload.settlement,now=String(Math.floor(Date.now()/1000)),r={min_confirmations:'1',min_chainwork_delta:'1',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'120',require_mempool:false,require_replacement:false},risk={first_notice:data.firstNotice,second_notice:data.secondNotice,policy:{first:r,second:{...r},latest_reveal:terms.deadlines.latest_reveal_utc,max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,first_fee_budget:'1000',second_fee_budget:'1000'},utc_lower:now,utc_upper:String(BigInt(now)+2n)},spend={leg:'second',branch:'redeem',funding_txid:data.secondNotice.payload.txid,funding_vout:'0',fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:terms.second.min_net_amount};
      e.risk=structuredClone(risk);await watcher.queueFirstRedeem(JSON.stringify(risk),JSON.stringify(spend),policy,r=>window.financialSigner(r),approve);
      risk.utc_lower=String(Math.floor(Date.now()/1000));risk.utc_upper=String(BigInt(risk.utc_lower)+2n);e.results.redeem=await watcher.dispatchFirstRedeem(JSON.stringify(risk),policy,approve);
     }else if(step==='protect'){
      const terms=JSON.parse(data.context).accept.payload.settlement,parameters={policy:{min_confirmations:'1',min_chainwork_delta:'1',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_mempool:false,require_replacement:false},clock_uncertainty:'2',allow_refund_race:false,fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:terms.first.min_net_amount};
      e.postCandidate=await writer.stageParticipantRedeem({backend:e.readers.first,parameters_json:JSON.stringify(parameters),creation_height:e.firstHeight,fee_policy:fees,approve,signer:r=>window.financialSigner(r)});
      e.results.redeem=await writer.dispatchParticipantRedeem({backend:e.readers.first,fee_policy:fees,max_fee_sat:'1000',approve});
     }
    },e.stop.signal);
   }).catch(error=>{if(!e.stop.signal.aborted)e.error=String(error);});
   e.running=e.start();
  },data);
 }
 const parked=async()=>{for(const p of Object.values(pages))await expect.poll(()=>p.evaluate(()=>({parked:money.parked,error:money.error??null})),{timeout:120000}).toEqual({parked:true,error:null});};
 const move=async(role,step)=>{await pages[role].evaluate(step=>{money.step=step;money.resume();},step);await expect.poll(()=>pages[role].evaluate(()=>money.parked||!!money.error),{timeout:120000}).toBe(true);if(await pages[role].evaluate(()=>!!money.error))await testInfo.attach('private-financial-failure',{body:JSON.stringify(await pages[role].evaluate(async()=>({step:money.step,context:money.data.context,request:money.data.request,firstNotice:money.data.firstNotice,secondNotice:money.data.secondNotice,snapshot:money.view,risk:money.risk,approvals:money.approvals}))),contentType:'application/json'});expect(await pages[role].evaluate(()=>({parked:money.parked,error:money.error??null,step:money.step}))).toEqual({parked:true,error:null,step:'idle'});};
 await parked();
 if(c.negotiation===true){
  for(const role of ['Initiator','Participant']){await move(role,'ready');const party=actors[role]===first.context.order.author_pubkey?'maker':'taker';results.negotiation.actors[party].ready_delivery=await pages[role].evaluate(()=>money.results.ready);}
  for(const role of ['Initiator','Participant']){await move(role,'receive');const party=actors[role]===first.context.order.author_pubkey?'maker':'taker';results.negotiation.actors[party].ready_received=await pages[role].evaluate(()=>money.results.receive);results.negotiation.actors[party].peer_ready=await pages[role].evaluate(()=>money.view.state.peer_ready);}
 }
 await move('Initiator','fund');results.firstFunding=await pages.Initiator.evaluate(()=>money.results.funding);expect(results.firstFunding.state).toBe('accepted');
 results.firstConfirmed=await control({action:'confirm_first_funding',txid:results.firstFunding.txid});
 for(const p of Object.values(pages))await p.evaluate(h=>{money.firstHeight=h;money.resume();},results.firstConfirmed.height);await parked();
 if(c.negotiation===true){await move('Initiator','notice');await move('Participant','receive');results.negotiation.actors[terms.initiator_party].funding_notice_delivery=await pages.Initiator.evaluate(()=>money.results.notice);results.negotiation.actors[terms.initiator_party==='maker'?'taker':'maker'].funding_notice_received=await pages.Participant.evaluate(()=>money.results.receive);}
 await move('Participant','fund');results.secondFunding=await pages.Participant.evaluate(()=>money.results.funding);expect(results.secondFunding.state).toBe('accepted');
 results.secondConfirmed=await control({action:'confirm_second_funding',txid:results.secondFunding.txid});
 for(const p of Object.values(pages))await p.evaluate(()=>money.resume());await parked();
 if(c.negotiation===true){await move('Participant','notice');await move('Initiator','receive');results.negotiation.actors[terms.initiator_party==='maker'?'taker':'maker'].funding_notice_delivery=await pages.Participant.evaluate(()=>money.results.notice);results.negotiation.actors[terms.initiator_party].funding_notice_received=await pages.Initiator.evaluate(()=>money.results.receive);}
 if(c.watch_resume){
  for(const p of Object.values(pages))await p.evaluate(async()=>{
   const e=money,{BrowserSwapJournal}=await import('/dist/journal.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
   e.stop.abort();e.resume();await e.running;e.journal.close();e.journal=await BrowserSwapJournal.open(e.data.namespace,new Uint8Array(32).fill(e.data.keyByte),e.wasm);
   e.watchResume=await e.journal.withWriter(async writer=>{
    const query=(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined||['broadcast','funding_preflight'].includes(q.op))throw Error('watch recovery attempted raw upload');return fetch(url,o);},readers=Object.fromEntries(Object.entries(e.data.configs).map(([n,config])=>[n,new BrowserChainBackend(config,e.wasm,query)]));
    const stop=new AbortController();await new BrowserSwapWatcher(writer,e.data.context,e.data.actor,e.wasm,readers).run(()=>stop.abort(),stop.signal);
    const source=await writer.read(),before=source.snapshot,terms=JSON.parse(e.data.context).accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'1',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_replacement:false,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false}},policy={format:'purity-browser-watch-risk-policy-v1',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,max_clock_uncertainty:'2',first:structuredClone(chain),second:structuredClone(chain)};
    let denied=false,proofs=0,approvals=0;const bad=structuredClone(before);bad.runtime.watch.paused=false;try{await writer.commit(source.revision,bad);}catch{denied=true;}
    const a=await writer.authorizeWatchResume({scope:'funded',first_backend:readers.first,second_backend:readers.second,peer_notice_json:JSON.stringify(e.data[e.data.role==='Initiator'?'secondNotice':'firstNotice']),policy,proof_provider:r=>{proofs++;return window.watchOwnership(r);},approve:r=>{if(r.operation!=='APPROVE_WATCH_RESUME'||!Object.isFrozen(r.body.risk.chains.first)||!r.keys_verified)throw Error('invalid watch approval');approvals++;return true;}});
    const current=await writer.read(),after=current.snapshot,record=after.private_material.recovery_authorizations.at(-1),same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
    if(!before.state.recovery_only||!before.runtime.watch.paused||!before.state.ready_sent||!before.state.peer_ready||!before.state.funding_released||!denied||!a||after.runtime.watch.paused||after.state.recovery_only||after.runtime.watch_resume_context!==a.context||!same(before.outbox,after.outbox)||!same(before.private_material.recovery_origin,after.private_material.recovery_origin)||!same(record.body.watch_review.preserved_watch,before.runtime.watch)||!same(before.runtime.watch_pause_causes,after.runtime.watch_pause_causes)||Object.entries(before.private_material).some(([k,v])=>!same(v,after.private_material[k])))throw Error('watch checkpoint changed source history');
    const observations=Object.fromEntries(Object.entries(record.body.risk.chains).map(([name,x])=>[name,{profile:x.tip.profile,tip_hash:x.tip.tip_hash,tip_height:x.tip.height,tip_mtp:x.tip.mtp,tip_chainwork:x.tip.chainwork,script_pubkey:record.body.watch_review.preserved_watch.legs[name].script_pubkey,start_height:x.discovery.start_height,matches:x.discovery.matches.length,pool_transactions:Number(record.body.watch_review.review.chains[name].candidate_scan.pool_transactions_supplied),funding_txid:x.funding_proof.txid,creation_height:x.funding_proof.height,creation_block_hash:x.funding_proof.block_hash,confirmations:x.funding_proof.confirmations}]));
    return {format:'purity-browser-watch-continuation-evidence-v1',scope:'funded',authorization_context:a.context,origin:before.private_material.recovery_origin,source_revision:source.revision,result_revision:current.revision,source_epoch:writer.epoch,source_isolated:true,source_paused:true,source_ready_sent:true,source_peer_ready:true,source_funding_released:true,watch_reactivated:a.watch_reactivated,origin_preserved:true,source_watch_preserved:true,causes_preserved:true,history_preserved:true,ordinary_activation_rejected:denied,no_raw_upload:true,resumed_active:false,proof_requests:proofs,approval_requests:approvals,history_count:after.private_material.recovery_authorizations.length,new_trades_allowed:a.new_trades_allowed,funds_authorized:a.funds_authorized,broadcast_authorized:a.broadcast_authorized,secret_exposure_authorized:a.secret_exposure_authorized,observations};
   });
   e.stop=new AbortController();e.parked=false;e.error=null;e.running=e.start();
  });
  await parked();for(const p of Object.values(pages))await p.evaluate(()=>{if(money.status.paused||money.status.recovery_only||money.view.state.recovery_only)throw Error('resumed runtime stayed isolated');money.watchResume.resumed_active=true;});
 }
 await move('Initiator','reveal');results.secondRedeem=await pages.Initiator.evaluate(()=>money.results.redeem);expect(results.secondRedeem.state).toBe('accepted');
 await pages.Participant.evaluate(()=>money.resume());await parked();
 expect(await pages.Participant.evaluate(()=>money.view.runtime.public_mempool_preimage_observed)).toBe(true);
 await move('Participant','protect');results.firstRedeem=await pages.Participant.evaluate(()=>money.results.redeem);expect(results.firstRedeem.state).toBe('accepted');
 for(const p of Object.values(pages))await p.evaluate(async()=>{
  const e=money,v=(await e.writer.read()).snapshot,{BrowserSwapWatcher}=await import('/dist/watcher.js'),directory=await new BrowserSwapWatcher(e.writer,e.data.context,e.data.actor,e.wasm,e.readers).getRecoveryCandidateCatalogue();e.poolContracts=[];
  for(const name of ['first','second']){
   const own=(e.data.role==='Initiator')===(name==='first'),frozen=v.private_material.frozen_funding,binding=own?{type:'frozen',request_json:frozen.request_json,frozen_at_utc:frozen.frozen_at_utc}:{type:'notice',leg:name,event:e.data[name==='first'?'firstNotice':'secondNotice']},reader=e.readers[name],snapshot=await reader.getVerifiedSnapshot(),plan=directory[name],r=await reader.getRecoveryContractObservation(snapshot,plan.script_pubkey,plan.start_height,plan.candidates,e.data.context,e.data.actor,JSON.stringify(binding)),p=r.pool_contract;
   if(r.contract.status!=='confirmed_no_confirmed_spend'||p.spend?.branch!=='redeem'||p.spend?.agreed_payment!==true||p.spend?.secret_publicly_observed!==true||p.mempool_admission!=='unverified_node_hint'||p.pool_transactions_supplied!=='1'||p.recovery_reactivated!==false)throw Error('incomplete current local pool contract');
   e.poolContracts.push({leg:name,binding_type:p.binding_type,outpoint_txid:p.outpoint_txid,spending_txid:p.spend.txid,spending_wtxid:p.spend.wtxid,branch:p.spend.branch,agreed_payment:p.spend.agreed_payment,secret_publicly_observed:p.spend.secret_publicly_observed,mempool_admission:p.mempool_admission,recovery_reactivated:p.recovery_reactivated});
  }
 });
 results.firstRedeemConfirmed=await control({action:'confirm_first_redeem',txid:results.firstRedeem.txid});results.secondRedeemConfirmed=await control({action:'confirm_second_redeem',txid:results.secondRedeem.txid});
 for(const p of Object.values(pages))await p.evaluate(()=>money.resume());await parked();
 if(c.receipt_lifecycle)results.receipt_lifecycle=await runBrowserReceiptLifecycle(pages,{relay_urls:relayUrls});
 if(c.negotiation===true)for(const role of ['Initiator','Participant'])Object.assign(results.negotiation.actors[actors[role]===first.context.order.author_pubkey?'maker':'taker'],await pages[role].evaluate(async()=>{const s=(await money.writer.read()).snapshot;return {binding_preserved:JSON.stringify(s.private_material.negotiation_binding)===JSON.stringify(negotiation.binding),peer_notice_txid:JSON.parse(s.private_material.private_peer_funding_notice.inner_event_json).payload.txid};}));
 results.actors={};
 for(const role of ['Initiator','Participant']){
  const p=pages[role],currentPeerNotice=c.negotiation===true?await p.evaluate(()=>money.data[money.data.role==='Initiator'?'secondNotice':'firstNotice']):(role==='Initiator'?secondNotice:firstNotice),before=await p.evaluate(async()=>{
   const current=await money.writer.read(),v=current.snapshot,strip=structuredClone(v.private_material);delete strip.recovery_origin;
   if(money.data.unfunded_recovery&&JSON.stringify(v.private_material.recovery_origin)!==JSON.stringify(money.unfundedRecovery.origin))throw Error('funding changed original draft provenance');
   const {BrowserSwapWatcher}=await import('/dist/watcher.js'),e=money,peerNotice=e.data[e.data.role==='Initiator'?'secondNotice':'firstNotice'],joint=await new BrowserSwapWatcher(e.writer,e.data.context,e.data.actor,e.wasm,e.readers).getRecoveryReview(JSON.stringify(peerNotice)),contracts=[];
   if(joint.journal_revision!==current.revision||joint.writer_epoch!==e.writer.epoch||joint.new_trades_allowed!==false||joint.recovery_reactivated!==false)throw Error('joint review journal binding changed');
   for(const name of ['first','second']){
    const observed=joint.chains[name];
    if(observed.contract.status!=='confirmed_spent'||observed.contract.spend?.branch!=='redeem'||observed.contract.spend?.agreed_payment!==true||observed.contract.spend?.secret_publicly_observed!==true||observed.contract.recovery_reactivated!==false||observed.pool_contract.spend!==null||observed.pool_contract.pool_transactions_supplied!=='0')throw Error('incomplete confirmed recovery contract');
    contracts.push({leg:name,binding_type:observed.contract.binding_type,outpoint_txid:observed.contract.outpoint_txid,spending_txid:observed.contract.spend.txid,spending_wtxid:observed.contract.spend.wtxid,status:observed.contract.status,branch:observed.contract.spend.branch,agreed_payment:observed.contract.spend.agreed_payment,candidates:observed.candidate_scan.candidates.length,recovery_reactivated:observed.contract.recovery_reactivated});
   }
   const hash=async o=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(o)))),b=>b.toString(16).padStart(2,'0')).join('');
   money.stop.abort();money.resume();await money.running;const backup=await money.journal.exportRecovery(new Uint8Array(32).fill(31));money.journal.close();
   return {state:v.state,approvals:money.approvals,uploads:money.uploads,frozen_txid:v.private_material.frozen_funding.txid,funding_attempt:!!v.private_material.funding_attempt_1,confirmation:!!v.private_material.funding_confirmation_1,spend:!!v.private_material.funding_spend_1,public_secret:v.runtime.public_secret_observed===true,private_digest:await hash(strip),outbox_digest:await hash(v.outbox),unacknowledged:v.outbox.filter(a=>money.data.negotiation?a.kind.startsWith('BROADCAST_'):!['RECEIPT_PROPOSE','TRADE_RECEIPT'].includes(a.kind)).every(a=>a.acknowledged===false),contracts,pool_contracts:money.poolContracts,joint_review:{format:joint.format,journal_revision:joint.journal_revision,writer_epoch:joint.writer_epoch,state_digest:joint.state_digest,chain_count:Object.keys(joint.chains).length,new_trades_allowed:joint.new_trades_allowed,recovery_reactivated:joint.recovery_reactivated},namespace:money.data.namespace,keyByte:money.data.keyByte,receipt_lifecycle:money.data.receipt_lifecycle,priorHistoryCount:(v.private_material.recovery_authorizations??[]).length,backup};
  });
  if(c.unfunded_recovery)before.unfunded_recovery=await p.evaluate(()=>money.unfundedRecovery);
  if(c.watch_resume)before.watch_resume=await p.evaluate(()=>money.watchResume);
  expect(before.state.funding_released).toBe(true);expect(before.state.settled).toBe(false);expect(before.funding_attempt&&before.confirmation&&before.spend&&before.public_secret&&before.unacknowledged).toBe(true);
  expect(before.contracts).toHaveLength(2);for(const entry of before.contracts)expect(entry).toMatchObject({status:'confirmed_spent',branch:'redeem',agreed_payment:true,recovery_reactivated:false});
  await p.reload();const cold=await p.evaluate(async d=>{
   const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js'),j=await BrowserSwapJournal.open(d.namespace,new Uint8Array(32).fill(d.keyByte),wasm);
   try{return await j.withWriter(async w=>{const v=(await w.read()).snapshot,m=structuredClone(v.private_material);delete m.recovery_origin;
     let receipt_denials;
     if(d.receipt_lifecycle){
      const {BrowserPublicReceiptPublisher:P}=await import('/dist/public-receipt-publisher.js'),{BrowserPublicReceiptReceiver:R}=await import('/dist/public-receipt-receiver.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js'),terms=JSON.parse(v.private_material.signed_context_json).accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'120'},base={first_backend:new B(d.configs.first,wasm),second_backend:new B(d.configs.second,wasm),parameters:{policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'}};
      receipt_denials={};const original=JSON.stringify(await w.read()),id=JSON.parse(v.private_material.local_public_receipts.at(-1).event_json).event_id;
      for(const [name,call] of [['sign',()=>w.stagePublicReceiptSignature({...base,lifetime_seconds:'300',approve:()=>true,signer:()=>{throw Error('cold signer invoked');}})],['send',()=>new P(w,wasm,base).publish(id,[d.relays[0]],{send_public_receipts:()=>true})],['receive',()=>new R(w,wasm).poll(d.relays[0],{receive_public_receipts:()=>true})],['pair',()=>w.reviewSavedPublicReceiptPair(base)]]){let rejected=false;try{await call();}catch{rejected=true;}receipt_denials[name]=rejected;}
      if(Object.values(receipt_denials).some(x=>x!==true)||original!==JSON.stringify(await w.read()))throw Error('isolated receipt operation activated or changed journal');
     }
const hash=async o=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(o)))),b=>b.toString(16).padStart(2,'0')).join('');return {...(receipt_denials?{receipt_denials}:{}),recovery:v.state.recovery_only,settled:v.state.settled,private_digest:await hash(m),outbox_digest:await hash(v.outbox)};});}finally{j.close();}
  },{...before,relays:relayUrls,configs:Object.fromEntries(['first','second'].map(n=>[n,f.chains.find(v=>v.config.expected_profile_id===terms[n].chain_profile).config]))});
  if(c.receipt_lifecycle){results.receipt_lifecycle.actors[role].cold_denials=cold.receipt_denials;delete cold.receipt_denials;}
  expect(cold).toEqual({recovery:true,settled:false,private_digest:before.private_digest,outbox_digest:before.outbox_digest});
  const recoveryContext=await browser.newContext(),recoveryPage=await recoveryContext.newPage();let imported,recoveryApproval,recoveryAuthorization,proofRequests=0;
  try{
   await recoveryPage.exposeFunction('recoveryOwnership',r=>{expect(r.purpose).toBe('local-recovery-ownership');expect(Object.keys(r).sort()).toEqual(['agreement_id','context','expires_at_utc','keys','purpose','role','trade_id']);expect(JSON.stringify(r)).not.toContain('07'.repeat(32));proofRequests++;return JSON.stringify(recoveryProof(r.keys,r.context));});
   await recoveryPage.goto('/');if(c.tls)await probeOfficialTlsDenial(recoveryPage);imported=await recoveryPage.evaluate(async d=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js');let sends=0;const fetchOriginal=fetch;
    globalThis.fetch=(url,o)=>{if(o?.body&&JSON.parse(o.body).op==='broadcast')sends++;return fetchOriginal(url,o);};
    const j=await BrowserSwapJournal.importRecovery(d.namespace,new Uint8Array(32).fill(32),new Uint8Array(32).fill(31),d.backup,wasm);
    try{const result=await j.withWriter(async w=>{const v=await w.read(),m=structuredClone(v.snapshot.private_material);delete m.recovery_origin;
     let receipt_denials;
     if(d.receipt_lifecycle){
      const {BrowserPublicReceiptPublisher:P}=await import('/dist/public-receipt-publisher.js'),{BrowserPublicReceiptReceiver:R}=await import('/dist/public-receipt-receiver.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js'),terms=JSON.parse(v.snapshot.private_material.signed_context_json).accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'120'},base={first_backend:new B(d.configs.first,wasm),second_backend:new B(d.configs.second,wasm),parameters:{policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'}};
      receipt_denials={};const original=JSON.stringify(await w.read()),id=JSON.parse(v.snapshot.private_material.local_public_receipts.at(-1).event_json).event_id;
      for(const [name,call] of [['sign',()=>w.stagePublicReceiptSignature({...base,lifetime_seconds:'300',approve:()=>true,signer:()=>{throw Error('cold signer invoked');}})],['send',()=>new P(w,wasm,base).publish(id,[d.relays[0]],{send_public_receipts:()=>true})],['receive',()=>new R(w,wasm).poll(d.relays[0],{receive_public_receipts:()=>true})],['pair',()=>w.reviewSavedPublicReceiptPair(base)]]){let rejected=false;try{await call();}catch{rejected=true;}receipt_denials[name]=rejected;}
      if(Object.values(receipt_denials).some(x=>x!==true)||original!==JSON.stringify(await w.read()))throw Error('isolated receipt operation activated or changed journal');
     }

     const hash=async o=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(o)))),b=>b.toString(16).padStart(2,'0')).join('');
     const next=structuredClone(v.snapshot);next.state.recovery_only=false;let denied=false;try{await w.commit(v.revision,next);}catch{denied=true;}
     const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{prepareBrowserRecoveryApproval}=await import('/dist/recovery-approval.js'),readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm)]));let approved=0;
     const approval=await prepareBrowserRecoveryApproval(w,wasm,{first_backend:readers.first,second_backend:readers.second,peer_notice_json:JSON.stringify(d.peerNotice),proof_provider:r=>window.recoveryOwnership(r),approve:r=>{if(!Object.isFrozen(r.body.review.chains.first)||r.operation!=='APPROVE_RECOVERY'||r.keys_verified!==true)throw Error('invalid immutable recovery approval');approved++;return true;}});
     if(!approval||approved!==1||JSON.stringify(await w.read())!==JSON.stringify(v))throw Error('approval changed recovery journal');
     const authorized=await w.authorizeRecovery({first_backend:readers.first,second_backend:readers.second,peer_notice_json:JSON.stringify(d.peerNotice),proof_provider:r=>window.recoveryOwnership(r),approve:()=>true});
     const activated=await w.read(),expected=structuredClone(v.snapshot);expected.state.recovery_only=false;expected.runtime.control.state.recovery_only=false;expected.private_material.recovery_authorizations=activated.snapshot.private_material.recovery_authorizations;
     if(!authorized||await hash(expected)!==await hash(activated.snapshot))throw Error('protected recovery changed unrelated history');
     const native=wasm.BrowserSwapState.recover_authorized(activated.snapshot.private_material.signed_context_json,activated.snapshot.private_material.local_author_pubkey,JSON.stringify(activated.snapshot.runtime.control),JSON.stringify(activated.snapshot.private_material.recovery_authorizations.at(-1)));
     let controlRestored;try{controlRestored=JSON.parse(native.snapshot()).state.recovery_only===false;}finally{native.free();}
     const recovery_authorization={...authorized,history_count:activated.snapshot.private_material.recovery_authorizations.length,origin_preserved:await hash(activated.snapshot.private_material.recovery_origin)===await hash(v.snapshot.private_material.recovery_origin),outbox_preserved:await hash(activated.snapshot.outbox)===await hash(v.snapshot.outbox),other_history_preserved:true,control_restored:controlRestored,cold_isolated:false};
     return {...(receipt_denials?{receipt_denials}:{}),recovery:v.snapshot.state.recovery_only,settled:v.snapshot.state.settled,private_digest:await hash(m),outbox_digest:await hash(v.snapshot.outbox),activation_rejected:denied,network_sends:sends,recovery_authorization,recovery_approval:{format:approval.format,context:approval.record.context,keys_verified:true,chain_count:Object.keys(approval.record.body.review.chains).length,journal_unchanged:true,new_trades_allowed:approval.record.body.new_trades_allowed,funds_authorized:approval.funds_authorized,broadcast_authorized:approval.broadcast_authorized,secret_exposure_authorized:approval.secret_exposure_authorized,recovery_reactivated:approval.recovery_reactivated}};
    });j.close();const cold=await BrowserSwapJournal.open(d.namespace,new Uint8Array(32).fill(32),wasm);
    try{const observed=await cold.withWriter(w=>w.read());result.recovery_authorization.cold_isolated=observed.snapshot.state.recovery_only&&observed.snapshot.private_material.recovery_authorizations.length===d.priorHistoryCount+1;}finally{cold.close();}return result;}finally{j.close();}
   },{...before,relays:relayUrls,configs:Object.fromEntries(['first','second'].map(n=>[n,f.chains.find(v=>v.config.expected_profile_id===terms[n].chain_profile).config])),peerNotice:currentPeerNotice});
   if(c.receipt_lifecycle){results.receipt_lifecycle.actors[role].import_denials=imported.receipt_denials;delete imported.receipt_denials;}
   recoveryApproval=imported.recovery_approval;delete imported.recovery_approval;recoveryAuthorization=imported.recovery_authorization;delete imported.recovery_authorization;expect(proofRequests).toBe(2);
   if(c.tls)tlsRecovery[role]=await readTlsNetwork(recoveryPage);
  }finally{await recoveryContext.close();}
  expect(imported).toEqual({recovery:true,settled:false,private_digest:before.private_digest,outbox_digest:before.outbox_digest,activation_rejected:true,network_sends:0});
  delete before.namespace;delete before.keyByte;delete before.receipt_lifecycle;delete before.priorHistoryCount;delete before.backup;results.actors[role]={...before,cold,imported,recovery_approval:recoveryApproval,recovery_authorization:recoveryAuthorization};
 }
 const makerRole=actors.Initiator===first.context.order.author_pubkey?'Initiator':'Participant';
 results.inventory_result=await pages[makerRole].evaluate(async d=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserMakerOrderJournal:Maker}=await import('/dist/order-journal.js'),{BrowserSwapJournal:Swap}=await import('/dist/journal.js'),{BrowserChainBackend:Backend}=await import('/dist/chain-backend.js');
  const order=await Maker.open(d.orderId,new Uint8Array(32).fill(81),w),swap=await Swap.open(d.namespace,new Uint8Array(32).fill(d.keyByte),w);
  let proof_requests=0,approval_requests=0,network_sends=0;const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new Backend(c,w,(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined||['broadcast','funding_preflight'].includes(q.op)){network_sends++;throw Error('inventory tried money upload');}return fetch(url,o);})]));
  const terms=JSON.parse(d.context).accept.payload.settlement,chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'120'},parameters={policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount},first_recent_reorg_depth:'0',second_recent_reorg_depth:'0'};
  const beforeOrder=await order.read(),beforeSwap=await swap.withWriter(w=>w.read());let ordinary_funds_rejected=false,private_sender_rejected=false;
  try{
   const decision=await order.resolveRecoveredSwapInventory(swap,{first_backend:readers.first,second_backend:readers.second,parameters,proof_provider:q=>{proof_requests++;return window.settledInventoryProof(q);},approve:q=>{if(q.operation!=='APPROVE_INVENTORY_RESOLUTION'||q.body.resolution!=='Settled'||!q.keys_verified)throw Error('wrong inventory approval');approval_requests++;return true;}});
   const afterOrder=await order.read(),afterSwap=await swap.withWriter(async wr=>{
    const saved=await wr.read();try{await wr.stageParticipantRedeem({});}catch{ordinary_funds_rejected=true;}return saved;
   });
   try{await order.withPrivateSender(JSON.parse(d.context).accept.event_id+':ACCEPT',()=>{network_sends++;});}catch{private_sender_rejected=true;}
   const duplicate=await order.resolveRecoveredSwapInventory(swap,{first_backend:readers.first,second_backend:readers.second,parameters,proof_provider:()=>{throw Error('history retry asks new proof');},approve:()=>{throw Error('history retry asks new consent');}});
   order.close();swap.close();const coldOrder=await Maker.open(d.orderId,new Uint8Array(32).fill(81),w),coldSwap=await Swap.open(d.namespace,new Uint8Array(32).fill(d.keyByte),w);
   try{
    const cold=await coldOrder.read(),saved=await coldSwap.withWriter(w=>w.read());
    let current_receipt_proof;
    if(d.receipt_proof){
     const {BrowserSwapWatcher}=await import('/dist/watcher.js');
     current_receipt_proof=await coldSwap.withWriter(async writer=>{
      const before=await writer.read(),watch=new BrowserSwapWatcher(writer,d.context,JSON.parse(d.context).order.author_pubkey,w,readers);
      const result=await watch.withSettlementReview(parameters,async review=>{
       const proof=JSON.parse(review.prepare_receipt_body(String(Math.floor(Date.now()/1000)))),maker=await window.fixtureCurrentReceipt(proof.receipt_body,1,proof.checked_at_utc),taker=await window.fixtureCurrentReceipt(proof.receipt_body,2,proof.checked_at_utc);
       const pair=JSON.parse(review.verify_receipt_pair(JSON.stringify(maker),JSON.stringify(taker),String(Math.floor(Date.now()/1000))));
       if(pair.receipt_id!==proof.receipt_id||BigInt(pair.checked_at_utc)<BigInt(proof.checked_at_utc)||pair.expires_at_utc!==proof.expires_at_utc)throw Error('receipt body or original deadline changed');
       return {proof,pair,signed_events:[maker,taker]};
      });
      return {format:'purity-browser-core-current-receipt-v1',...result,unchanged:same(before,await writer.read()),network_uploads:network_sends};
     });
    }
    return {...(current_receipt_proof?{current_receipt_proof}:{}),format:'purity-browser-core-redeem-inventory-v1',role:d.role,before_ledger_json:beforeOrder.ledger_json,ledger_json:afterOrder.ledger_json,checkpoint_ledger_json:afterSwap.snapshot.private_material.inventory_resolution.ledger_json,
     source_order_revision:beforeOrder.revision,result_order_revision:afterOrder.revision,source_swap_revision:beforeSwap.revision,result_swap_revision:afterSwap.revision,decision,duplicate,proof_requests,approval_requests,network_sends,ordinary_funds_rejected,private_sender_rejected,
     order_recovery_only:afterOrder.recovery_only,swap_recovery_only:afterSwap.snapshot.state.recovery_only,source_private_history_preserved:Object.entries(beforeSwap.snapshot.private_material).every(([k,v])=>same(v,afterSwap.snapshot.private_material[k])),source_outbox_preserved:same(beforeSwap.snapshot.outbox,afterSwap.snapshot.outbox),cold_ledger_preserved:cold.ledger_json===afterOrder.ledger_json&&cold.recovery_only,cold_checkpoint_preserved:saved.snapshot.private_material.inventory_resolution.ledger_json===afterOrder.ledger_json&&saved.snapshot.state.recovery_only};
   }finally{coldOrder.close();coldSwap.close();}
  }finally{order.close();swap.close();}
 },{receipt_proof:c.receipt_proof===true,role:makerRole,context:c.negotiation===true?boundContexts[makerRole]:ctx,orderId:first.context.order.event_id,namespace:c.negotiation===true?terms.trade_id:(makerRole==='Initiator'?'e1':'e2').repeat(32),keyByte:c.negotiation===true?21:(makerRole==='Initiator'?21:22),configs:Object.fromEntries(['first','second'].map(n=>[n,f.chains.find(v=>v.config.expected_profile_id===terms[n].chain_profile).config]))});
 expect(results.inventory_result.decision).toMatchObject({inventory_release_authorized:true,funds_authorized:false,recovery_reactivated:false,receipt_authorized:false});expect(results.inventory_result.duplicate.inventory_release_authorized).toBe(false);
 if(c.post_inventory_redeem){
  const protectingRole=c.post_inventory_initiator_redeem?'Initiator':'Participant',peerRole=protectingRole==='Initiator'?'Participant':'Initiator',targetLeg=protectingRole==='Initiator'?'second':'first',prefix=protectingRole.toLowerCase();
  if(protectingRole==='Participant')expect(makerRole).toBe('Participant');
  for(const role of ['Initiator','Participant'])await pages[role].evaluate(async d=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher:W}=await import('/dist/watcher.js');
   const e=window.money={data:d,wasm:w,journal:await J.open(d.namespace,new Uint8Array(32).fill(d.keyByte),w),stop:new AbortController(),step:'idle',parked:false,results:{},approvals:[],uploads:[],signatures:0};
   e.running=e.journal.withWriter(async writer=>{
    e.writer=writer;const query=async(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined){const s=(await writer.read()).snapshot;if(!e.postCandidate||q.raw!==e.postCandidate.record.signed_tx_hex||(s.private_material[d.prefix+'_redeem_attempts']?.length??0)!==(e.postSource.private_material[d.prefix+'_redeem_attempts']?.length??0)+1)throw Error('protective upload before exact durable attempt');e.uploads.push(q.op);}return fetch(url,o);};
    e.readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new B(c,w,(url,o)=>{if(e.protecting)e.queryLegs.push(n);return query(url,o);})]));
    const watch=new W(writer,d.context,d.actor,w,e.readers,{interval_ms:1});
    await watch.run(async()=>{e.view=(await writer.read()).snapshot;e.parked=true;await new Promise(r=>e.resume=r);e.parked=false;if(e.stop.signal.aborted)return;const step=e.step;e.step='idle';if(step==='protect'){
     e.protecting=true;try{const terms=JSON.parse(d.context).accept.payload.settlement,parameters={policy:{min_confirmations:'1',min_chainwork_delta:'1',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_mempool:false,require_replacement:false},clock_uncertainty:'2',allow_refund_race:false,fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:terms[d.targetLeg].min_net_amount},fees={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'1000000',require_estimate:false},approve=r=>{e.approvals.push(r.operation);return true;};
      const stage=d.protectingRole==='Initiator'?writer.stageInitiatorRedeem:writer.stageParticipantRedeem,dispatch=d.protectingRole==='Initiator'?writer.dispatchInitiatorRedeem:writer.dispatchParticipantRedeem;
      e.postCandidate=await stage({backend:e.readers[d.targetLeg],parameters_json:JSON.stringify(parameters),creation_height:d.creationHeight,fee_policy:fees,approve,signer:r=>{e.signatures++;return window.financialSigner(r);}});e.results.redeem=await dispatch({backend:e.readers[d.targetLeg],fee_policy:fees,max_fee_sat:'1000',approve});
     }finally{e.protecting=false;}
    }},e.stop.signal);
   }).catch(error=>e.error=String(error));
  },{role,protectingRole,targetLeg,prefix,context:c.negotiation===true?boundContexts[role]:ctx,actor:actors[role],namespace:c.negotiation===true?terms.trade_id:(role==='Initiator'?'e1':'e2').repeat(32),keyByte:c.negotiation===true?(actors[role]===first.context.order.author_pubkey?21:22):(role==='Initiator'?21:22),creationHeight:(targetLeg==='second'?results.secondConfirmed:results.firstConfirmed).height,configs:Object.fromEntries(['first','second'].map(n=>[n,f.chains.find(v=>v.config.expected_profile_id===terms[n].chain_profile).config]))});await parked();
  const source=await pages[protectingRole].evaluate(async()=>{const e=money;e.postSource=(await e.writer.read()).snapshot;e.queryLegs=[];return {approvals:e.approvals.length,uploads:e.uploads.length,candidates:e.postSource.private_material[e.data.prefix+'_redeems']?.length??0,attempts:e.postSource.private_material[e.data.prefix+'_redeem_attempts']?.length??0,deliveries:e.postSource.private_material[e.data.prefix+'_redeem_deliveries']?.length??0};});
  const peerBefore=await pages[peerRole].evaluate(()=>({round:money.view.runtime.watch.round}));
  await control({action:'remove_'+targetLeg+'_redeem'});for(const p of Object.values(pages))await p.evaluate(()=>money.resume());await parked();
  await move(protectingRole,'protect');const outcome=await pages[protectingRole].evaluate(()=>money.results.redeem);expect(outcome.state).toBe('accepted');const confirmed=await control({action:'confirm_protective_redeem',txid:outcome.txid});for(const p of Object.values(pages))await p.evaluate(()=>money.resume());await parked();
  const observedMakerLedger=await pages[makerRole].evaluate(async()=>{const e=money,{BrowserMakerOrderJournal:M}=await import('/dist/order-journal.js'),order=await M.open(JSON.parse(e.data.context).order.event_id,new Uint8Array(32).fill(81),e.wasm);try{return (await order.read()).ledger_json;}finally{order.close();}});
  results.post_inventory_redeem=await pages[protectingRole].evaluate(async d=>{
   const e=money,current=await e.writer.read(),s=current.snapshot,ledger=d.ledger_json;
   const check=e.wasm['validate_browser_'+e.data.prefix+'_redeem_history'],before=JSON.stringify(s),native_history=JSON.parse(check(before,current.revision,e.writer.epoch));
   if(native_history.trade_id!==s.trade_id||native_history.agreement_id!==s.agreement_id||native_history.local_author_pubkey!==s.private_material.local_author_pubkey||native_history.journal_revision!==current.revision||native_history.writer_epoch!==e.writer.epoch)throw Error('Native history identity or journal binding changed');
   for(const [field,kind] of [['candidate_count','redeems'],['attempt_count','redeem_attempts'],['delivery_count','redeem_deliveries']])if(native_history[field]!==String(s.private_material[e.data.prefix+'_'+kind].length))throw Error('Native history omitted retained records');
   const altered=structuredClone(s);altered.private_material[e.data.prefix+'_redeem_deliveries'].at(-1).result.txid='00'.repeat(32);let native_history_rejected_mutation=false;try{check(JSON.stringify(altered),current.revision,e.writer.epoch);}catch{native_history_rejected_mutation=true;}
   let first_reveal_history=null,first_reveal_history_rejected_mutation=null;
   if(e.data.protectingRole==='Initiator'){
    const checkFirst=e.wasm.validate_browser_first_reveal_history;first_reveal_history=JSON.parse(checkFirst(before,current.revision,e.writer.epoch));
    for(const key of ['trade_id','agreement_id','local_author_pubkey','journal_revision','writer_epoch'])if(first_reveal_history[key]!==native_history[key])throw Error('Native first reveal identity or journal binding changed');
    if(first_reveal_history.marker_count!=='1'||first_reveal_history.candidate_count!==String(s.private_material.queued_first_redeem===undefined?0:1)||first_reveal_history.attempt_count!==String(Object.keys(s.private_material).filter(k=>k.startsWith('first_redeem_attempt_')).length)||first_reveal_history.delivery_count!==String(s.runtime.first_redeem_deliveries?.length??0))throw Error('Native first reveal omitted retained records');
    const changed=structuredClone(s);changed.private_material.first_reveal_exposure.record.marked_at_utc=String(BigInt(changed.private_material.first_reveal_exposure.record.marked_at_utc)+1n);first_reveal_history_rejected_mutation=false;try{checkFirst(JSON.stringify(changed),current.revision,e.writer.epoch);}catch{first_reveal_history_rejected_mutation=true;}
   }
   const after=await e.writer.read(),native_history_snapshot_unchanged=JSON.stringify(after.snapshot)===before&&after.revision===current.revision;
   const first_reveal_history_snapshot_unchanged=first_reveal_history!==null&&native_history_snapshot_unchanged;
   const watch=v=>({round:v.runtime.watch.round,legs:Object.fromEntries(Object.entries(v.runtime.watch.legs).map(([n,x])=>[n,{tip_hash:x.last.tip_hash,tip_height:x.last.tip_height,reorg_seen:x.reorg_seen,error:x.error,known_output_count:x.known_outputs.length,known_spend_count:x.known_spends.length}]))});
   return {first_reveal_history,first_reveal_history_rejected_mutation,first_reveal_history_snapshot_unchanged,native_history,native_history_rejected_mutation,native_history_snapshot_unchanged,format:e.data.protectingRole==='Initiator'?'purity-browser-post-inventory-initiator-redeem-v1':'purity-browser-post-inventory-redeem-v1',role:s.state.role,cold_initial:true,state:s.state,source_state:e.postSource.state,checkpoint:s.private_material.inventory_resolution??null,source_checkpoint:e.postSource.private_material.inventory_resolution??null,ledger_json:ledger,known_secret_preserved:JSON.stringify(s.private_material.observed_secret)===JSON.stringify(e.postSource.private_material.observed_secret)&&JSON.stringify(s.private_material.observed_mempool_preimage)===JSON.stringify(e.postSource.private_material.observed_mempool_preimage),old_material_preserved:Object.entries(e.postSource.private_material).every(([k,v])=>JSON.stringify(Array.isArray(v)?s.private_material[k]?.slice(0,v.length):s.private_material[k])===JSON.stringify(v)),outbox_preserved:JSON.stringify(s.outbox)===JSON.stringify(e.postSource.outbox),approvals:e.approvals.slice(d.approvals),raw_uploads:e.uploads.slice(d.uploads),candidate:e.postCandidate,signatures:e.signatures,query_legs:e.queryLegs,new_candidates:(s.private_material[e.data.prefix+'_redeems']?.length??0)-d.candidates,new_attempts:(s.private_material[e.data.prefix+'_redeem_attempts']?.length??0)-d.attempts,new_deliveries:(s.private_material[e.data.prefix+'_redeem_deliveries']?.length??0)-d.deliveries,outcome:e.results.redeem,watch:watch(s),source_watch:watch(e.postSource)};
  },{...source,ledger_json:observedMakerLedger});results.post_inventory_redeem.maker_ledger_observed_separately=true;results.post_inventory_redeem.source_peer_watch=peerBefore;results.post_inventory_redeem.confirmed=confirmed;results.post_inventory_redeem.peer_watch=await pages[peerRole].evaluate(()=>({round:money.view.runtime.watch.round,legs:Object.fromEntries(Object.entries(money.view.runtime.watch.legs).map(([n,x])=>[n,{tip_hash:x.last.tip_hash,tip_height:x.last.tip_height,reorg_seen:x.reorg_seen,error:x.error,known_output_count:x.known_outputs.length,known_spend_count:x.known_spends.length}]))}));
  if(c.post_inventory_initiator_redeem)results.post_inventory_redeem.maker_checkpoint=await pages[makerRole].evaluate(async()=>((await money.writer.read()).snapshot.private_material.inventory_resolution??null));
  expect(results.post_inventory_redeem.native_history?.format).toBe('purity-browser-native-public-redeem-history-v1');
  expect(results.post_inventory_redeem.native_history?.role).toBe(protectingRole);
  expect(results.post_inventory_redeem.native_history_rejected_mutation).toBe(true);
  expect(results.post_inventory_redeem.native_history_snapshot_unchanged).toBe(true);
  if(c.post_inventory_initiator_redeem){
   expect(results.post_inventory_redeem.first_reveal_history?.format).toBe('purity-browser-native-first-reveal-history-v1');
   expect(results.post_inventory_redeem.first_reveal_history_rejected_mutation).toBe(true);
   expect(results.post_inventory_redeem.first_reveal_history_snapshot_unchanged).toBe(true);
   for(const key of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(results.post_inventory_redeem.first_reveal_history?.[key]).toBe(false);
  }
  for(const key of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(results.post_inventory_redeem.native_history?.[key]).toBe(false);
  for(const p of Object.values(pages))await p.evaluate(async()=>{const e=money;e.stop.abort();e.resume();await e.running;e.journal.close();window.flow={d:e.data,wasm:e.wasm};});
  if(c.tls){const recovery=await collectControlTlsRecovery(pages,browser,{settlement_source:c.mixed_source_audit===true});results.post_inventory_tls_recovery=recovery.proof;if(c.mixed_source_audit)results.mixed_source_imports=recovery.mixed_source;Object.assign(tlsRecovery,recovery.recovery_contexts);}
 }
 if(c.tls){
  const security=await page.context().tlsSecurity;expect(security).toBeTruthy();
  results.tls_evidence={format:'purity-browser-normal-tls-v1',normal_verification:true,secure_context:await page.evaluate(()=>isSecureContext),frontend:c.tls.frontend,https_chain_endpoints:c.tls.chains,wss_relay_endpoints:c.tls.relays,security:{issuer:security.issuer,protocol:security.protocol,subjectName:security.subjectName},actors:Object.fromEntries(await Promise.all(Object.entries(pages).map(async([role,p])=>[role,await readTlsNetwork(p)]))),recovery_contexts:tlsRecovery};
 }
 await negotiatedContext?.close();
 await testInfo.attach('browser-financial-evidence',{body:JSON.stringify({results,phase7_complete:false,mainnet_enabled:false,limits:[c.negotiation?'Static ORDER discovery, private negotiation, bound journals and READY/funding notices use actual relays; public fixture events and signer keys remain test inputs.':'Starts from signed agreement and supplied authentic READY messages; live discovery/negotiation transport is tested separately.','Core fixture wallet prepares funding signatures; Chrome validates, freezes and sends them.',c.tls?'Normal HTTPS/WSS verification uses a private isolated-profile test CA; page HTTP/WebSocket official endpoints are denied. This does not prove public-network availability or production PKI.':'HTTP loopback does not prove normal TLS or official-service independence.',c.receipt_lifecycle?'Optional receipt lifecycle uses actual isolated regtest evidence and explicit independent grants; no production finality.':'One confirmation is an explicit isolated regtest inventory policy, not production finality; no trade receipt proof.']}),contentType:'application/json'});
});

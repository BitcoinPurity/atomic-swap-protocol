import {readFileSync} from 'node:fs';
import {installWalletSettlement} from './signet-wallet-settlement.mjs';
import {attachSpentInputAccess} from './signet-spent-inputs.mjs';

// Wallet signatures/AEAD and retained short history are real; mature chain facts and Native completion are models.
export async function installWalletIsolatedSettlement(page,options={}){
 await page.route('**/test-hashes/*.js',route=>{const name=new URL(route.request().url()).pathname.split('/').at(-1);if(!/^[\w-]+\.js$/.test(name))throw Error('unexpected hash fixture path');return route.fulfill({contentType:'application/javascript',body:readFileSync('node_modules/@noble/hashes/'+name,'utf8')});});
 await installWalletSettlement(page,options);
 await page.evaluate(()=>{window.fundingHarness=window.settlementHarness;});
 await attachSpentInputAccess(page);
 await page.evaluate(async options=>{
  const h=window.settlementHarness,a=h.inputAccess,{canonicalJson}=await import('/dist/canonical.js'),{sha256}=await import('/test-hashes/sha2.js');
  const hex=b=>Array.from(b,n=>n.toString(16).padStart(2,'0')).join(''),hash=(tag,body)=>{const t=sha256(new TextEncoder().encode(tag)),raw=new TextEncoder().encode(canonicalJson(body)),all=new Uint8Array(64+raw.length);all.set(t);all.set(t,32);all.set(raw,64);return hex(sha256(all));};
  const rows=await a.rows(),frozen=rows.find(([slot])=>slot.startsWith('record/')),signed=rows.find(([slot])=>slot.startsWith('signed/')),f=await a.decode(...frozen),s=await a.decode(...signed),request=JSON.parse(s.request_json),inputPolicy={min_input_depth:'3',intended_min_depth:'101',opposite_min_depth:'7'},locators=request.inputs.map((i,index)=>({root_height:'327023',root_vout:String(index),outpoint_txid:i.txid,outpoint_vout:i.vout,ancestry:[{height:'327123',txid:i.txid,next_vout:i.vout}]}));
  const carrier={format:'purity-signet-wallet-frozen-record-v2',record:f,input_source:{format:'purity-signet-wallet-frozen-inputs-v1',locators,input_policy:inputPolicy,fee_sat:request.fee_sat,local_fee_cap:request.local_fee_cap,local_cpfp_reserve:request.local_cpfp_reserve,first_funding_hint:null}};
  s.locators=locators;s.input_policy=inputPolicy;await a.write(frozen[0],carrier);await a.write(signed[0],s);
  h.isoSources={frozen,signed,carrier,record:s};h.isoInputs=request.inputs;h.isoMode={bad:null,onInput:null,onConstruct:null,onCombinedFinish:null};h.isoCalls=[];h.isoResources={funding:[],settlement:[],combined:[]};
  const flags={source_authenticated:false,history_completeness_proved:false,signing_authorized:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false};
  const tipView=t=>({tip_hash:t.tip_hash,height:t.height,segment_work:t.segment_work,mtp:t.mtp});
  for(const chain of ['bitcoin','purity']){
   const r=h.readers[chain],base=await r.getVerifiedSnapshot(),capture=r.captureScriptEvidence.bind(r),discover=r.discoverConfirmedScript.bind(r),recheck=r.recheckVerifiedTip.bind(r),block=r.getVerifiedBlockHash.bind(r),tip=Object.freeze({...base,height:'327132',tip_hash:(chain==='bitcoin'?'a1':'a2').repeat(32),segment_work:'01'.repeat(32)});
   r.getVerifiedSnapshot=async signal=>{signal?.throwIfAborted();h.isoCalls.push('snapshot:'+chain);return tip;};
   r.getWatchSnapshot=async(_height,signal)=>{signal?.throwIfAborted();h.isoCalls.push('snapshot:'+chain);return tip;};
   r.assertCurrentSnapshot=value=>{if(value!==tip||h.states[chain].stale)throw Error('modeled current snapshot changed');};
   r.getVerifiedBlockHash=(value,height)=>{r.assertCurrentSnapshot(value);return BigInt(height)<=BigInt(base.height)?block(base,height):(chain==='bitcoin'?'b1':'b2').repeat(32);};
   r.captureScriptEvidence=(_tip,...args)=>capture(base,...args);
   r.discoverConfirmedScript=async(_tip,...args)=>({...await discover(base,...args),tip_hash:tip.tip_hash,tip_height:tip.height});
   r.recheckVerifiedTip=async(value,signal)=>{r.assertCurrentSnapshot(value);h.isoCalls.push('recheck:'+chain);await recheck(base,signal);};
   r.withInputIsolation=async(selected,other,opposite,locator,policy,consume,signal)=>{
    signal?.throwIfAborted();r.assertCurrentSnapshot(selected);other.assertCurrentSnapshot(opposite);h.isoCalls.push('input:'+chain);
    const input=h.isoInputs.find(i=>i.txid===locator.outpoint_txid&&i.vout===locator.outpoint_vout);if(!input)throw Error('unexpected model input');
    const proof={format:'purity-signet-input-isolation-v1',network:'signet',intended_chain:chain,opposite_chain:opposite.chain,intended_tip:selected.tip_hash,opposite_tip:opposite.tip_hash,root_height:locator.root_height,intended_root_block:r.getVerifiedBlockHash(selected,locator.root_height),opposite_root_block:other.getVerifiedBlockHash(opposite,locator.root_height),root_txid:'c1'.repeat(32),opposite_coinbase_txid:'c2'.repeat(32),outpoint_txid:input.txid,outpoint_vout:input.vout,creation_height:'327123',creation_block:r.getVerifiedBlockHash(selected,'327123'),amount_sat:input.amount,script_pubkey:input.script_pubkey,utxo_status:'unknown',mempool_status:'unknown',funds_authorized:false};
    if(h.isoMode.bad==='input')proof.amount_sat=String(BigInt(input.amount)+1n);
    const now=String(Math.floor(Date.now()/1000)),summary={format:'purity-signet-native-input-isolation-v1',network:'signet',request_id:hash('model/input',proof),proof,policy:{...policy,intended_max_age_seconds:'7200',opposite_max_age_seconds:'7200'},tips:{intended:tipView(selected),opposite:tipView(opposite)},observed_at_utc:String([selected.observed_at_utc,opposite.observed_at_utc].map(BigInt).reduce((a,b)=>a>b?a:b)),checked_at_utc:now,expires_at_utc:String([selected.mtp,opposite.mtp].map(n=>BigInt(n)+7200n).reduce((a,b)=>a<b?a:b)),...flags};
    await h.isoMode.onInput?.();signal?.throwIfAborted();let moved=false;
    return consume(receiver=>{if(moved)throw Error('model input moved twice');moved=true;receiver.add_input(summary,now);},Object.freeze(summary),signal);
   };
   const spend=r.withConfirmedSpend.bind(r);
   r.withConfirmedSpend=(tip,script,start,point,consume,signal)=>spend(tip,script,start,point,(proof,summary,stop)=>{
    if(h.isoMode.bad!=='chronology')return consume(proof,summary,stop);
    const change=value=>({...value,creation_height:'327122'}),copy={finish:now=>JSON.stringify(change(JSON.parse(proof.finish(now)))),review_contract:(...args)=>JSON.stringify(change(JSON.parse(proof.review_contract(...args))))};
    return consume(copy,Object.freeze(change(summary)),stop);
   },signal);
   r.getOutpointStatusHints=async()=>{throw Error('unified settled review must not query UTXO availability');};
  }
  class Funding {
   constructor(raw,now){const native=new h.w.BrowserSignetFundingIsolationReview(raw,now);try{this.id=native.request_id();}finally{native.free();}this.request=JSON.parse(raw);this.created=now;this.inputs=[];this.state={freed:0,moved:0};h.isoResources.funding.push(this.state);}
   check(){if(this.state.freed||this.state.moved)throw Error('model funding no longer owned');}
   request_id(){this.check();return this.id;}
   add_input(summary){this.check();this.inputs.push(summary);}
   finish(now){this.check();const r=this.request,inputs=JSON.parse(r.binding.request_json).inputs;if(this.inputs.length!==inputs.length)throw Error('incomplete model input coverage');const tips=this.inputs[0].tips,expiry=[...this.inputs.map(i=>BigInt(i.expires_at_utc)),...Object.values(tips).map(t=>BigInt(t.mtp)+BigInt(r.policy.max_tip_age_seconds))].reduce((a,b)=>a<b?a:b);return canonicalJson({format:'purity-signet-funding-isolation-review-v1',network:'signet',request_id:this.id,binding:JSON.parse(h.w.verify_signet_contract_binding(r.chain,r.context_json,r.actor,canonicalJson(r.binding),now)),policy:r.policy,input_count:String(inputs.length),inputs:inputs.map((i,index)=>({input_index:String(index),isolation:{...this.inputs.find(v=>v.proof.outpoint_txid===i.txid&&v.proof.outpoint_vout===i.vout),checked_at_utc:now}})),tips,created_at_utc:this.created,checked_at_utc:now,expires_at_utc:String(expiry),funding_confirmed:false,...flags});}
   take(){this.check();this.state.moved=1;return()=>{this.state.freed++;};}
   free(){this.check();this.state.freed++;}
  }
  const Base=h.provider.BrowserSignetSettlementReview;
  class Settlement extends Base {
   constructor(...args){super(...args);this.state={freed:0,moved:0};h.isoResources.settlement.push(this.state);}
   finish(now){if(this.state.freed||this.state.moved)throw Error('model settlement no longer owned');return super.finish(now);}
   take(){if(this.state.freed||this.state.moved)throw Error('model settlement moved twice');this.state.moved=1;return()=>{this.state.freed++;super.free();};}
   free(){if(this.state.freed||this.state.moved)throw Error('model settlement double free');this.state.freed++;super.free();}
  }
  class Combined {
   constructor(s,f,now){const settlement=JSON.parse(s.finish(now)),funding=JSON.parse(f.finish(now)),drop=[s.take(),f.take()];this.state={freed:0};h.isoResources.combined.push(this.state);try{h.isoMode.onConstruct?.();const leg=funding.binding.leg;if(canonicalJson(funding.binding)!==canonicalJson(settlement[leg].binding))throw Error('modeled binding mismatch');this.expires=String([settlement.expires_at_utc,funding.expires_at_utc].map(BigInt).reduce((a,b)=>a<b?a:b));this.value={format:'purity-signet-isolated-settlement-review-v1',network:'signet',request_id:hash('Purity/SignetIsolatedSettlement/v1',{settlement_request_id:settlement.request_id,funding_isolation_request_id:funding.request_id,created_at_utc:now}),trade_id:settlement.trade_id,agreement_id:settlement.agreement_id,accept_event_id:settlement.accept_event_id,local_author_pubkey:settlement.local_author_pubkey,local_leg:leg,local_chain:funding.binding.chain,input_isolation_scope:'local_funding_only',local_funding_inclusion_bound:true,outcome:settlement.outcome,settlement,funding_isolation:funding,created_at_utc:now,checked_at_utc:now,expires_at_utc:this.expires,decision:'passes_declared_signet_isolated_settlement_assumptions',...flags};this.drop=drop;}catch(e){for(const free of drop)free();this.state.freed++;throw e;}}
   finish(now){if(this.state.freed)throw Error('combined model already freed');h.isoMode.onCombinedFinish?.();const s=structuredClone(this.value);s.checked_at_utc=now;s.settlement.checked_at_utc=now;s.settlement.utc_lower=String(BigInt(now)-(BigInt(this.value.settlement.utc_upper)-BigInt(this.value.settlement.utc_lower)));s.settlement.utc_upper=now;s.funding_isolation.checked_at_utc=now;s.funding_isolation.inputs=s.funding_isolation.inputs.map(i=>({...i,isolation:{...i.isolation,checked_at_utc:now}}));const bad=h.isoMode.bad;if(bad==='id')s.request_id='ff'.repeat(32);if(bad==='binding')s.funding_isolation.binding.outpoint_txid='ff'.repeat(32);if(bad==='expiry')s.expires_at_utc=String(BigInt(s.expires_at_utc)+1n);if(bad==='flags')s.signing_authorized=true;if(bad==='scope')s.input_isolation_scope='both_fundings';if(bad==='raw')s.preimage='00';if(bad==='tip')s.settlement.first.tip_hash='ff'.repeat(32);if(bad==='creation')s.created_at_utc=String(BigInt(s.created_at_utc)+1n);return canonicalJson(s);}
   free(){if(this.state.freed)throw Error('combined model double free');this.state.freed++;for(const free of this.drop)free();}
  }
  h.isolationPolicy={...inputPolicy,max_tip_age_seconds:'7200'};
  h.isolatedProvider={...h.provider,BrowserSignetFundingIsolationReview:Funding,BrowserSignetSettlementReview:options.nativeSettlement?h.w.BrowserSignetSettlementReview:Settlement,BrowserSignetIsolatedSettlementReview:Combined};
  const id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.isolatedProvider);
 },options);
}

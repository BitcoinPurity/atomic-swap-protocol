import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import * as module from '../../web/dist/signet-reader.js';
import {canonicalJson} from '../../web/dist/canonical.js';
import {archivedSignetScript,captureIndexedSignetScript,indexedSignetEvidenceFixture,signetEvidenceFixture,evidenceNow as now} from '../helpers/signet-evidence-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const script='0014c84acadd8fd3ff61729e832e30e8515589a05eec',sameScript='00146f53c77e05e66869f55a5cac70dcb01d52af0bb8';
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
const reader=f=>new module.BrowserSignetReader(f.config,w,f.fetcher,()=>f.state.clock);
test('Signet indexed script evidence captures real witnesses and replays after reader close with no network or authority',async()=>{
 assert.equal(typeof module.BrowserSignetReader.prototype.captureScriptEvidence,'function');assert.equal(typeof module.inspectSignetScriptEvidence,'function');
 for(const [chain,height]of[['bitcoin',327022],['purity',327022],['purity',327023]]){const f=indexedSignetEvidenceFixture(chain,height,height===327023?script:sameScript),r=reader(f);let raw;try{const tip=await r.getVerifiedSnapshot();raw=await r.captureScriptEvidence(tip,height===327023?script:sameScript,'327022');assert.equal(raw,canonicalJson(JSON.parse(raw)));const captured=JSON.parse(raw);assert(!Object.hasOwn(captured,'blocks'));assert.equal(captured.header.headers_hex.length,12*160);assert.equal(captured.transactions.length,f.index.transactions.length);assert(!raw.includes('one.example'));assert(!raw.includes('two.example'));assert(!JSON.stringify(f.state.requests).includes(height===327023?script:sameScript));assert(captured.discovery.matches.some(m=>m.spend));}finally{r.close();}const before=f.state.requests.length,s=module.inspectSignetScriptEvidence(raw,w);assert.equal(f.state.requests.length,before);assert.equal(s.format,'purity-signet-script-evidence-inspection-v1');assert.equal(s.header.tip.chain,chain);assert(s.discovery.matches.some(m=>m.spend));assert(Object.isFrozen(s)&&Object.isFrozen(s.discovery.matches));for(const k of flags)assert.equal(s[k],false);assert.equal(s.source_authenticated,false);assert(!Object.hasOwn(s,'blocks'));assert(!Object.hasOwn(s.header,'proof_batches'));}
});
test('Signet captured header evidence retains two bounded windows across a tip advance',async()=>{
 assert.equal(typeof module.BrowserSignetReader.prototype.captureHeaderEvidence,'function');assert.equal(typeof module.inspectSignetHeaderEvidence,'function');const f=signetEvidenceFixture(),r=reader(f);try{const old=await r.getVerifiedSnapshot(),raw=await r.captureHeaderEvidence(old);f.state.height=327024;const next=await r.getVerifiedSnapshot(),current=await r.captureHeaderEvidence(next);assert.equal(JSON.parse(current).headers_hex.length,12*160);assert.equal(module.inspectSignetHeaderEvidence(current,w).tip.height,'327024');assert.equal(module.inspectSignetHeaderEvidence(raw,w).tip.height,'327023');await assert.rejects(r.captureHeaderEvidence({...next}));await assert.rejects(r.captureHeaderEvidence(old));}finally{r.close();}
});
test('retired Signet block archives cannot enter the SDK chain review',()=>{
 const raw=archivedSignetScript(w,'purity',327023,script), {header}=JSON.parse(raw);
 let opens=0;
 const verifier={...w,BrowserSignetHeaderPath:class extends w.BrowserSignetHeaderPath {
  constructor(...args){super(...args);opens++;}
 }};
 for (const [inspect,value] of [[module.inspectSignetHeaderEvidence,canonicalJson(header)],[module.inspectSignetScriptEvidence,raw]])
  assert.throws(()=>inspect(value,verifier),/only retained Electrum/);
 assert.equal(opens,0);
});
test('Signet offline Electrum evidence rejects inconsistent positions, transaction bytes and aliases',async()=>{
 const raw=await captureIndexedSignetScript(w,'purity',327023,script),original=JSON.parse(raw);
 for(const change of [a=>a.extra=true,a=>a.funds_authorized=true,a=>a.header.tip.chain='bitcoin',
   a=>a.header.tip.segment_work='00'.repeat(32),a=>a.header.headers_hex=a.header.headers_hex.slice(0,-2),
   a=>a.start_block_hash='ff'.repeat(32),a=>a.transactions.pop(),a=>a.transactions[0].block_hash='ff'.repeat(32),
   a=>a.transactions[0].tx_hex='00',a=>a.discovery.matches=[],a=>a.header.observed_at_utc='01792404000',a=>a.header.max_tip_age_seconds='0']){
  const a=structuredClone(original);change(a);assert.throws(()=>module.inspectSignetScriptEvidence(canonicalJson(a),w));
 }
 assert.throws(()=>module.inspectSignetScriptEvidence(' '+raw,w));assert.throws(()=>module.inspectSignetScriptEvidence(raw.replace('"transactions":','"transactions":[],"transactions":'),w));
});
test('Signet evidence capture rejects cancellation moved tips and a rewound clock without exporting partial proofs',async()=>{
 assert.equal(typeof module.BrowserSignetReader.prototype.captureScriptEvidence,'function');for(const mode of ['abort','stale','clock','close']){const f=indexedSignetEvidenceFixture('purity',327023,script),r=reader(f),stop=new AbortController();try{const tip=await r.getVerifiedSnapshot();f.state.onBlock=()=>{if(mode==='abort')stop.abort();if(mode==='stale')f.state.stale=true;if(mode==='clock')f.state.clock=String(BigInt(now)-1n);if(mode==='close')r.close();};await assert.rejects(r.captureScriptEvidence(tip,script,'327022',stop.signal));}finally{r.close();}}
});
test('Signet verified historical evidence can be retained before a failed final tip check without gaining current authority',async()=>{
 assert.equal(typeof module.inspectSignetScriptEvidence,'function');const f=indexedSignetEvidenceFixture('purity',327023,script),r=reader(f),retained=[];try{const tip=await r.getVerifiedSnapshot();f.state.onBlock=()=>{f.state.stale=true;};await assert.rejects(r.captureScriptEvidence(tip,script,'327022',undefined,(raw,signal)=>{assert(!signal.aborted);retained.push(raw);}));assert.equal(retained.length,1);const s=module.inspectSignetScriptEvidence(retained[0],w);assert.equal(s.header.tip.tip_hash,tip.tip_hash);assert.equal(s.header.tip.height,tip.height);assert(s.discovery.matches.some(m=>m.spend));for(const k of flags)assert.equal(s[k],false);}finally{r.close();}
});
test('Signet evidence retention exceptions timeout and cancellation reject current success and close their callback scope',{timeout:4000},async()=>{
 assert.equal(typeof module.BrowserSignetReader.prototype.captureHeaderEvidence,'function');for(const mode of ['throw','timeout','abort']){const f=signetEvidenceFixture();f.config.timeout_ms=1000;const r=reader(f),stop=new AbortController();let seen;try{const tip=await r.getVerifiedSnapshot();await assert.rejects(r.captureHeaderEvidence(tip,stop.signal,(_raw,signal)=>{seen=signal;if(mode==='throw')throw Error('local retention failure');if(mode==='abort')stop.abort();return new Promise(()=>{});}));assert(seen?.aborted);}finally{r.close();}}
});

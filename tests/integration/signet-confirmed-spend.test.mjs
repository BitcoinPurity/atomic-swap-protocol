import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';
import {indexedSignetEvidenceFixture} from '../helpers/signet-evidence-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const load=name=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+name+'.json',import.meta.url)));
const activation=load('signet-activation-coinbases'),successors=load('signet-header-successors'),checkpoint=load('signet-header-checkpoint');
const now='1792404000',age='7200',script='0014c84acadd8fd3ff61729e832e30e8515589a05eec',sameScript='00146f53c77e05e66869f55a5cac70dcb01d52af0bb8';
const point={txid:'1861607d8e66626067e2cf6039129e0396e0894abe0271d849678f5b07f6f0a5',vout:'15',wtxid:'4ffd4289cf7ef12628cd81d4e979e29de231650ade9cf5a545bedf2518eac0f8'};
const rows=chain=>[activation[chain],...successors[chain].successors].map(({header_hex,coinbase_hex,merkle_branch})=>({header_hex,coinbase_hex,merkle_branch}));
const median=(chain,height)=>{const headers=[...checkpoint.recent_header_hex,...rows(chain).slice(0,height-327022).map(r=>r.header_hex)];return String(headers.slice(-11).map(h=>Buffer.from(h,'hex').readUInt32LE(68)).sort((a,b)=>a-b)[5]);};
function scanned(chain='purity',height=327023,selectedScript=script,observed=now){
 const {index,headers}=indexedSignetEvidenceFixture(chain,height,selectedScript);
 const path=w.BrowserSignetHeaderPath.from_electrum_headers(chain,headers);
 const scan=path.start_script_scan(selectedScript,'327022',age,observed);
 scan.load_electrum_history(JSON.stringify(index.transactions.map(row=>({...row,height:String(row.height)}))));
 return {path,scan,index,finish(){return JSON.parse(scan.finish(now));},free(){scan.free();path.free();}};
}
function rawSpend(c,match){return c.index.transactions.find(row=>row.txid===match.spend.txid).tx_hex;}
const permissions=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
function readOnly(s){for(const k of permissions)assert.equal(s[k],false);assert.equal(s.spend_semantics,'unchecked');for(const k of ['secret_hex','preimage','raw_hex','signed_tx_hex','private_key'])assert(!JSON.stringify(s).includes('"'+k+'"'));}

test('Signet parent MTP uses the original parent window on both branches and survives a path fork',()=>{
 for(const chain of ['bitcoin','purity']){const headers=rows(chain).map(row=>row.header_hex),p=w.BrowserSignetHeaderPath.from_electrum_headers(chain,headers.join('')),old=w.BrowserSignetHeaderPath.from_electrum_headers(chain,headers[0]);try{assert.equal(typeof p.parent_mtp,'function');for(let h=327022;h<=327024;h++)assert.equal(p.parent_mtp(String(h)),median(chain,h));assert.equal(old.parent_mtp('327022'),median(chain,327022));for(const h of ['327021','327025','0327022'])assert.throws(()=>p.parent_mtp(h));assert.throws(()=>old.parent_mtp('327023'));}finally{old.free();p.free();}}
});

test('confirmed Signet cross-block spend evidence binds full witness identity work and parent MTP without settlement authority',()=>{
 assert.equal(typeof w.BrowserSignetConfirmedSpend,'function');const c=scanned();let proof;
 try{const match=c.finish().matches.find(x=>x.txid===point.txid&&x.vout===point.vout),raw=rawSpend(c,match);proof=c.scan.confirmed_spend(point.txid,point.vout,point.wtxid,raw,now);assert(proof instanceof w.BrowserSignetConfirmedSpend);assert.throws(()=>new w.BrowserSignetConfirmedSpend().finish(now));const s=JSON.parse(proof.finish(now));assert.throws(()=>Object.assign(new w.BrowserSignetConfirmedSpend(),s).finish(now));readOnly(s);assert.equal(s.format,'purity-signet-confirmed-spend-v1');assert.equal(s.chain,'purity');assert.equal(s.network,'signet');assert.equal(s.script_pubkey,script);assert.equal(s.start_height,'327022');assert.equal(s.funding_txid,point.txid);assert.equal(s.funding_wtxid,point.wtxid);assert.equal(s.funding_vout,'15');assert.equal(s.amount_sat,'100006052');assert.equal(s.creation_height,'327022');assert.equal(s.creation_block_hash,activation.purity.block_hash);assert.equal(s.funding_confirmations,'2');assert.equal(s.spend_txid,match.spend.txid);assert.equal(s.spend_wtxid,match.spend.wtxid);assert.equal(s.spend_height,'327023');assert.equal(s.spend_block_hash,successors.purity.successors[0].block_hash);assert.equal(s.spend_confirmations,'1');assert.equal(s.spend_chainwork_delta,c.path.work_from('327023'));assert.equal(s.tip_chainwork,JSON.parse(c.path.tip()).segment_work);assert.equal(s.parent_mtp,median('purity',327023));assert.equal(s.observed_at_utc,now);assert.equal(s.checked_at_utc,now);assert.equal(s.expires_at_utc,String(BigInt(JSON.parse(c.path.tip()).mtp)+BigInt(age)));assert(!JSON.stringify(s).includes(raw));proof.finish(String(BigInt(now)+1n));assert.throws(()=>proof.finish(now));assert.equal(JSON.parse(proof.finish(s.expires_at_utc)).checked_at_utc,s.expires_at_utc);assert.throws(()=>proof.finish(String(BigInt(s.expires_at_utc)+1n)));}finally{proof?.free();c.free();}assert.throws(()=>proof.finish(now));
});

test('same-block positive Signet spends on both chains retain a fixed native snapshot after scanner and path release',()=>{
 assert.equal(typeof w.BrowserSignetConfirmedSpend,'function');for(const chain of ['bitcoin','purity']){const c=scanned(chain,327022,sameScript);let proof;try{const match=c.finish().matches.find(x=>x.spend&&x.creation_height===x.spend.height);assert(match);proof=c.scan.confirmed_spend(match.txid,match.vout,match.wtxid,rawSpend(c,match),now);}finally{c.free();}try{const s=JSON.parse(proof.finish(now));readOnly(s);assert.equal(s.chain,chain);assert.equal(s.creation_height,'327022');assert.equal(s.spend_height,'327022');assert.equal(s.spend_confirmations,'1');assert.equal(s.funding_confirmations,'1');assert.equal(s.parent_mtp,median(chain,327022));assert.equal(s.creation_block_hash,s.spend_block_hash);assert.equal(s.tip_hash,activation[chain].block_hash);}finally{proof.free();}}
});

test('incomplete stale unspent and malformed Signet proofs cannot promote an unchecked hint into confirmed evidence',()=>{
 assert.equal(typeof w.BrowserSignetConfirmedSpend,'function');const c=scanned(),unspent=scanned('purity',327022),unobserved=scanned('purity',327023,script,null);const p=c.path.fork();let incomplete;
 try{const match=c.finish().matches.find(x=>x.txid===point.txid&&x.vout==='15'),raw=rawSpend(c,match);for(const args of [ ['00'.repeat(32),'15',point.wtxid,raw,now],[point.txid,'015',point.wtxid,raw,now],[point.txid,'4294967296',point.wtxid,raw,now],[point.txid,'14',point.wtxid,raw,now],[point.txid,'15','00'.repeat(32),raw,now],[point.txid,'15',point.wtxid,raw+'00',now],[point.txid,'15',point.wtxid,raw.toUpperCase(),now],[point.txid,'15',point.wtxid,'',now],[point.txid,'15',point.wtxid,raw,'01792404000'],[point.txid,'15',point.wtxid,raw,String(BigInt(now)-1n)],[point.txid,'15',point.wtxid,raw,'1792500000'] ])assert.throws(()=>c.scan.confirmed_spend(...args));assert.throws(()=>unspent.scan.confirmed_spend(point.txid,'15',point.wtxid,raw,now));assert.throws(()=>unobserved.scan.confirmed_spend(point.txid,'15',point.wtxid,raw,now));incomplete=p.start_script_scan(script,'327022',age,now);assert.throws(()=>incomplete.confirmed_spend(point.txid,'15',point.wtxid,raw,now));}finally{incomplete?.free();p.free();unobserved.free();unspent.free();c.free();}
});

function source(){
 const {state,config,fetcher}=indexedSignetEvidenceFixture('purity',327023,script);
 return {state,reader:new BrowserSignetReader({...config,timeout_ms:1000},w,fetcher,()=>state.clock)};
}

test('Signet reader lends genuine native spend evidence from indexed history',async()=>{
 assert.equal(typeof BrowserSignetReader.prototype.withConfirmedSpend,'function');const {reader,state}=source();let borrowed;try{const tip=await reader.getVerifiedSnapshot();const result=await reader.withConfirmedSpend(tip,script,'327022',point,(proof,summary,signal)=>{borrowed=proof;assert(!signal.aborted);assert(Object.isFrozen(summary));readOnly(summary);assert.deepEqual(JSON.parse(proof.finish(now)),summary);return summary;});assert.equal(result.funding_txid,point.txid);assert.equal(reader.getVerifiedParentMtp(tip,'327023'),median('purity',327023));assert.throws(()=>borrowed.finish(now));assert.deepEqual(state.requests.map(row=>row.url),['/electrum/signet/window','/electrum/signet/history','/electrum/signet/headers','/electrum/signet/headers']);assert(!JSON.stringify(state.requests).includes(script));assert(!JSON.stringify(state.requests).includes(point.txid));await assert.rejects(reader.withConfirmedSpend({...tip},script,'327022',point,()=>{}));}finally{reader.close();}
});

test('a spend below the tip is reviewed with only its indexed position and median times', async () => {
 const chain = 'purity', height = 327024;
 const {config, fetcher} = indexedSignetEvidenceFixture(chain, height - 1, script);
 const spend = successors[chain].successors[0], tip_hash = successors[chain].successors[1].block_hash;
 const headers_hex = [...checkpoint.recent_header_hex, ...rows(chain).map(row => row.header_hex)].slice(-12).join('');
 const frame = {chain, tip_hash, tip_height: height, activation_block_hash: activation[chain].block_hash};
 for (const wrong of [false, true]) {
  const requests = [];
  const reader = new BrowserSignetReader(config, w, async (url, init) => {
   const body = JSON.parse(init.body);
   requests.push(url);
   if (url.endsWith('/window')) return Response.json({...frame, headers_hex});
   if (url.endsWith('/spend-time')) {
    assert.deepEqual(body, {chain, height, tip_hash, spend_height: 327023, spend_hash: spend.block_hash});
    return Response.json({...frame, height: 327023, block_hash: wrong ? tip_hash : spend.block_hash,
     parent_mtp: Number(median(chain, 327023)), block_mtp: Number(median(chain, 327024))});
   }
   if (url.endsWith('/headers')) {
    assert.equal(body.tip_only, true);
    return Response.json({...frame, headers_hex: null});
   }
   return Response.json({...await (await fetcher(url, init)).json(), ...frame});
  }, () => now);
  try {
   const tip = await reader.getWatchSnapshot('327022');
   const review = reader.withConfirmedSpend(tip, script, '327022', point, (_, summary) => summary);
   if (wrong) await assert.rejects(review, /Electrum spend time/);
   else {
    const summary = await review;
    assert.equal(summary.spend_block_hash, spend.block_hash);
    assert.equal(summary.parent_mtp, median(chain, 327023));
    assert.equal(summary.spend_confirmations, '2');
   }
   assert.deepEqual(requests.slice(0, 3), ['/electrum/signet/window', '/electrum/signet/history', '/electrum/signet/spend-time']);
  } finally { reader.close(); }
 }
});

test('Signet borrowed spend callback cancellation tip change and exceptions free the proof and cannot return stale evidence',{timeout:4000},async()=>{
 assert.equal(typeof BrowserSignetReader.prototype.withConfirmedSpend,'function');for(const mode of ['abort','stale','throw','timeout','close']){const {reader,state}=source();let borrowed,entered;const started=new Promise(r=>{entered=r;}),stop=new AbortController();try{const tip=await reader.getVerifiedSnapshot(),pending=reader.withConfirmedSpend(tip,script,'327022',point,proof=>{borrowed=proof;entered();if(mode==='stale'){state.stale=true;return 'forbidden';}if(mode==='throw')throw Error('injected callback failure');if(mode==='close'){reader.close();return 'forbidden';}return new Promise(()=>{});},stop.signal);if(mode==='abort'){await started;stop.abort();}await assert.rejects(pending);assert(borrowed);assert.throws(()=>borrowed.finish(now));}finally{reader.close();}}
});

test('Signet reader captures the funding point and rejects a callback clock rewind without renewing the proof',async()=>{
 assert.equal(typeof BrowserSignetReader.prototype.withConfirmedSpend,'function');for(const rewind of [false,true]){const {reader,state}=source(),mutable={...point};let borrowed;try{const tip=await reader.getVerifiedSnapshot();state.onBlock=()=>{mutable.vout='16';mutable.wtxid='00'.repeat(32);};const pending=reader.withConfirmedSpend(tip,script,'327022',mutable,(proof,summary)=>{borrowed=proof;assert.equal(summary.funding_vout,'15');if(rewind)state.clock=String(BigInt(now)-1n);return summary;});if(rewind)await assert.rejects(pending);else assert.equal((await pending).funding_vout,'15');assert.throws(()=>borrowed.finish(now));}finally{reader.close();}}
});

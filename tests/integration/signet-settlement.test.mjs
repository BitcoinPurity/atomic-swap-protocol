import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {signetHistoryFixture,historyNow as now} from '../helpers/signet-history-fixture.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('Signet settlement Native class is an independent capability',()=>{assert.equal(typeof w.BrowserSignetSettlementReview,'function');});
test('real unrelated Native Signet inclusion and histories cannot be promoted into a BTC1/BTC settlement',()=>{
 assert.equal(typeof w.BrowserSignetSettlementReview,'function');const v=JSON.parse(readFileSync('test-vectors/local-wallet/signet-contract-semantics-v1.json')),f=signetHistoryFixture(w,'purity',{crossBlock:true}),s=signetHistoryFixture(w,'bitcoin');let a,b,ah,bh,as,bs;
 try{const make=x=>{const path=x.paths[x.chain==='purity'?1:0],tip=JSON.parse(path.tip()),scan=path.start_script_scan(x.script,'327022','7200',now);scan.load_electrum_history(JSON.stringify(x.observations));const match=JSON.parse(scan.finish(now)).matches.find(m=>m.txid===x.point.txid&&m.vout===x.point.vout),proof=scan.confirmed_spend(match.txid,match.vout,match.wtxid,x.raw,now),history=proof.review_history(JSON.stringify({prior_tips:[{tip_hash:tip.tip_hash,tip_height:tip.height,segment_work:tip.segment_work,observed_at_utc:now}],anchors:[],prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'}),now);history.add_path(path);return [scan,proof,history];};[as,a,ah]=make(f);[bs,b,bh]=make(s);
 const chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'},request={context_json:JSON.stringify(v.context),actor:v.cases[0].actor,bindings:{first:v.cases[0].notice,second:v.cases[1].notice},policy:{first:chain,second:chain,max_clock_uncertainty:'2',max_first_amount:'1000000000000',max_second_amount:'1000000000000'},utc_lower:now,utc_upper:now};
 assert.throws(()=>new w.BrowserSignetSettlementReview(JSON.stringify(request),a,b,ah,bh,now));assert.throws(()=>new w.BrowserSignetSettlementReview(JSON.stringify(request),JSON.parse(a.finish(now)),b,ah,bh,now));assert.throws(()=>new w.BrowserSignetSettlementReview(JSON.stringify(request),a,b,JSON.parse(ah.finish(now)),bh,now));assert.equal(JSON.parse(a.finish(now)).spend_semantics,'unchecked');
 }finally{ah?.free();bh?.free();a?.free();b?.free();as?.free();bs?.free();f.free();s.free();}
});

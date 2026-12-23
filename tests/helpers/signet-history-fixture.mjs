import {readFileSync} from 'node:fs';
import {checkpointHeaderWindow} from './signet-evidence-fixture.mjs';
import {indexedSignetScript} from './signet-indexed-fixture.mjs';
const load=name=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+name+'.json',import.meta.url)));
const activation=load('signet-activation-coinbases'),successors=load('signet-header-successors');
export const historyNow='1792404000';
export function signetHistoryFixture(w,chain='purity',{retreat=false,crossBlock=false}={}){
 const rows=[activation[chain],...successors[chain].successors].map(({header_hex,coinbase_hex,merkle_branch})=>({header_hex,coinbase_hex,merkle_branch}));
 const windows=rows.map((_,index)=>[...checkpointHeaderWindow,...rows.slice(0,index+1).map(row=>row.header_hex)].slice(-12).join(''));
 const paths=windows.map((headers,index)=>w.BrowserSignetHeaderPath.from_electrum_window(chain,String(327022+index),headers));
 const current=paths[2];
 const meta=(index,offset)=>{const tip=JSON.parse(paths[index].tip());return {tip_hash:tip.tip_hash,tip_height:tip.height,segment_work:tip.segment_work,observed_at_utc:String(BigInt(historyNow)+BigInt(offset))};};
 const prior_tips=retreat?[meta(2,-2),meta(0,-1),meta(2,0)]:[meta(0,-2),meta(1,-1)];
 const block=h=>readFileSync(new URL('../fixtures/'+chain+'-signet-'+h+'.bin',import.meta.url)).toString('hex');
 const index=crossBlock?1:0,script=crossBlock?'0014c84acadd8fd3ff61729e832e30e8515589a05eec':'00146f53c77e05e66869f55a5cac70dcb01d52af0bb8';
 const blocks=Object.fromEntries(rows.slice(0,index+1).map((_,i)=>[327022+i,block(327022+i)]));
 const observations=indexedSignetScript({chain,proofs:rows.slice(0,index+1),blocks,script,startHeight:'327022'})
  .transactions.map(row=>({...row,height:String(row.height)}));
 const scan=paths[index].start_script_scan(script,'327022','7200',historyNow);
 scan.load_electrum_history(JSON.stringify(observations));
 const match=JSON.parse(scan.finish(historyNow)).matches.find(m=>m.spend&&(!crossBlock||m.vout==='15'));scan.free();if(!match)throw Error('real historical spend fixture missing');
 const raw=observations.find(row=>row.txid===match.spend.txid).tx_hex;
 const tip=prior_tips.find(t=>t.tip_height===(crossBlock?'327023':'327022'));if(!tip)throw Error('anchor tip fixture missing');
 const anchor={spending_txid:match.spend.txid,spending_block:match.spend.block_hash,spending_height:match.spend.height,tip};
 const request={prior_tips,anchors:[anchor],prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'};
 return {chain,current,paths,windows,script,observations,point:{txid:match.txid,vout:match.vout},request,block_hash:anchor.spending_block,raw,spend_wtxid:match.spend.wtxid,
  create(requestOverride=request){return new w.BrowserSignetHistoryReview(current,match.txid,match.vout,JSON.stringify(requestOverride),historyNow,historyNow,'7200');},
  populate(review){for(const hash of new Set(request.prior_tips.map(t=>t.tip_hash)))review.add_path(paths.find(p=>JSON.parse(p.tip()).tip_hash===hash));review.add_indexed_spender(anchor.spending_block,raw);},
  free(){for(const p of paths)p.free();}};
}

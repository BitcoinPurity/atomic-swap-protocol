import {captureIndexedSignetScript,evidenceNow} from './signet-evidence-fixture.mjs';

export const borrowNow=evidenceNow;
const scripts={bitcoin:'00146f53c77e05e66869f55a5cac70dcb01d52af0bb8',purity:'0014c84acadd8fd3ff61729e832e30e8515589a05eec'};
export async function historyBorrowFixture(w,chain='purity'){
 const archives=[];
 for(const [height,at] of [[327022,String(BigInt(borrowNow)-2n)],[chain==='purity'?327023:327022,borrowNow]]){
  archives.push(await captureIndexedSignetScript(w,chain,height,scripts[chain],at));
 }
 const [early,current]=archives,match=JSON.parse(current).discovery.matches.find(m=>m.spend&&(chain!=='purity'||m.vout==='15'));
 if(!match)throw Error('missing real historical spent output fixture');
 return {current,point:{txid:match.txid,vout:match.vout},history:{observations:[{evidence_json:early,observed_at_utc:String(BigInt(borrowNow)-2n)}],prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'}};
}

export function countedHistoryVerifier(w,{badSummary=false}={}){
 const counts={paths:0,reviews:0,pathFree:0,reviewFree:0};
 return {counts,verifier:{...w,BrowserSignetHeaderPath:class extends w.BrowserSignetHeaderPath {
  static from_electrum_window(...args){
   const path=w.BrowserSignetHeaderPath.from_electrum_window(...args);
   const freePath=path.free.bind(path),review=path.review_history.bind(path);
   counts.paths++;path.free=()=>{counts.pathFree++;freePath();};
   path.review_history=(...args)=>{
    const proof=review(...args),free=proof.free.bind(proof),finish=proof.finish.bind(proof);counts.reviews++;
    proof.free=()=>{counts.reviewFree++;free();};
    if(badSummary)proof.finish=(now)=>JSON.stringify({...JSON.parse(finish(now)),funding_vout:'4294967295'});
    return proof;
   };
   return path;
  }
 }}};
}

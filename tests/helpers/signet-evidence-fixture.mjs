import {readFileSync} from 'node:fs';
import {BrowserSignetReader} from '../../web/dist/signet-reader.js';
import {canonicalJson} from '../../web/dist/canonical.js';
import {indexedSignetScript} from './signet-indexed-fixture.mjs';
export const evidenceNow='1792404000';
const load=n=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+n+'.json',import.meta.url)));
const activation=load('signet-activation-coinbases'),successors=load('signet-header-successors');
export const checkpointHeaderWindow=load('signet-header-checkpoint').recent_header_hex;
export function signetEvidenceFixture(chain='purity',height=327023){
 const rows=[activation[chain],...successors[chain].successors].map(({header_hex,coinbase_hex,merkle_branch})=>({header_hex,coinbase_hex,merkle_branch}));
 const hashes=[activation[chain].block_hash,...successors[chain].successors.map(r=>r.block_hash)];
 const state={height,clock:evidenceNow,stale:false,onBlock:null,requests:[]};
 const block=h=>readFileSync(new URL('../fixtures/'+chain+'-signet-'+h+'.bin',import.meta.url)).toString('hex');
 const fetcher=async(url,init)=>{
  const query=JSON.parse(init.body);
  state.requests.push({url,query});
  const tip_height=state.stale&&query.known_tip?327022:state.height,tip_hash=hashes[tip_height-327022];
  const frame={chain,activation_block_hash:hashes[0],tip_height,tip_hash};
  if(url==='/electrum/signet/window')return Response.json({...frame,
   headers_hex:[...checkpointHeaderWindow,...rows.slice(0,tip_height-327021).map(row=>row.header_hex)].slice(-12).join('')});
  if(url==='/electrum/signet/headers'&&query.tip_only)return Response.json({...frame,headers_start:null,headers_hex:null});
  throw Error('unexpected Electrum header query');
 };
 return {state,rows,hashes,block,fetcher,config:{chain,max_tip_age_seconds:'7200',timeout_ms:10000}};
}

export function archivedSignetScript(wasm, chain, height, script, at=evidenceNow){
  const {rows,block}=signetEvidenceFixture(chain,height);
  const {index,headers}=indexedSignetEvidenceFixture(chain,height,script);
  const path=wasm.BrowserSignetHeaderPath.from_electrum_headers(chain,headers);
  let scan;
  try{
    const proof_batches=[canonicalJson(rows.slice(0,height-327021))];
    const tip=JSON.parse(path.tip());
    scan=path.start_script_scan(script,'327022','7200',at);
    scan.load_electrum_history(JSON.stringify(index.transactions.map(row=>({...row,height:String(row.height)}))));
    const blocks=[];
    for(let value=327022;value<=height;value++){
      const height=String(value),block_hex=block(height);
      blocks.push({height,block_hex});
    }
    const flags={source_authenticated:false,funds_authorized:false,broadcast_authorized:false,
      secret_exposure_authorized:false,recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false};
    return canonicalJson({...flags,format:'purity-signet-script-evidence-v1',
      header:{...flags,format:'purity-signet-header-evidence-v1',tip,observed_at_utc:at,max_tip_age_seconds:'7200',proof_batches},
      script_pubkey:script,start_height:'327022',blocks,discovery:JSON.parse(scan.finish(at))});
  }finally{scan?.free();path.free();}
}

export function indexedSignetEvidenceFixture(chain, height, script){
  const {rows,block,state,config,fetcher:headers}=signetEvidenceFixture(chain,height);
  const index=indexedSignetScript({chain,proofs:rows.slice(0,height-327021),script,startHeight:'327022',
    blocks:Object.fromEntries(Array.from({length:height-327021},(_,i)=>[327022+i,block(327022+i)]))});
  const fetcher=async(url,init)=>{
    const query=JSON.parse(init.body);
    if(url==='/electrum/signet/window'||url==='/electrum/signet/headers')return headers(url,init);
    state.requests.push({url,query});
    if(url!=='/electrum/signet/history'||query.scripthash!==index.scripthash||query.height!==index.height)
      throw Error('unexpected Electrum history query');
    state.onBlock?.();
    return Response.json(index);
  };
  return {state,config,fetcher,index,headers:rows.slice(0,height-327021).map(row=>row.header_hex).join('')};
}

export async function captureIndexedSignetScript(wasm,chain,height,script,at=evidenceNow){
 const fixture=indexedSignetEvidenceFixture(chain,height,script);
 fixture.state.clock=at;
 const reader=new BrowserSignetReader(fixture.config,wasm,fixture.fetcher,()=>fixture.state.clock);
 try {
  return await reader.captureScriptEvidence(await reader.getVerifiedSnapshot(),script,'327022');
 } finally {reader.close();}
}

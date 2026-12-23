import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {branch} from './isolation.mjs';
import {electrumEvidence,hash,indexedTransaction,profileId} from './browser-chain.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
const scalar=n=>{const b=Buffer.alloc(32);b[31]=n;return b;};
const pub=n=>Buffer.from(secp256k1.getPublicKey(scalar(n),true)).toString('hex');
const script=n=>'0014'+createHash('ripemd160').update(sha(Buffer.from(pub(n),'hex'))).digest('hex');
export const fundingPolicy={max_own_amount:'100000000',min_root_depth:'2',min_first_confirmations:'1',min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'30',min_refund_headroom_seconds:'600'};
export function fundingReviewFixture(side='SELL',initiator='maker',inputCount=1,nowUtc,legacyMarket=false) {
  const branches={bitcoin:branch('bitcoin',21,101,false,script(10),nowUtc===undefined?undefined:nowUtc-63600),purity:branch('purity',22,101,false,script(13),nowUtc===undefined?undefined:nowUtc-63600)};
  const now=String(Buffer.from(branches.bitcoin.headers.at(-1),'hex').readUInt32LE(68)+3600);
  const root=resolve('target/phase7-funding-review-model');mkdirSync(root,{recursive:true});const dir=mkdtempSync(join(root,`${side}-${initiator}-`));
  for(const [name,b] of Object.entries(branches))writeFileSync(join(dir,`${name}.json`),JSON.stringify(b.profile));
  const generated=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...process.env,PURITY_VECTOR_OUTPUT_DIR:dir,PURITY_VECTOR_LEGACY_MARKET:legacyMarket?'1':'0',PURITY_REGTEST_PROFILE_DIR:dir,PURITY_REGTEST_ANCHOR_UTC:now,PURITY_REGTEST_BUY_ORDER:side==='BUY'?'1':'0',PURITY_REGTEST_REVERSE_LEGS:initiator==='taker'?'1':'0'},encoding:'utf8'});
  if(generated.status!==0)throw Error('funding review public transcript generation failed');
  const events=JSON.parse(readFileSync(join(dir,'events.json'))).map(v=>v.event),event=kind=>events.find(e=>e.message_type===kind),order=event('ORDER'),take=event('TAKE'),accept=event('ACCEPT'),c=order.payload.context;
  const context={order,take,accept,now_utc:now,asset_limits:{...Object.fromEntries(['base_asset_profile','quote_asset_profile','base_chain_profile','quote_chain_profile'].map(k=>[k,c[k]])),base_decimals:'8',quote_decimals:'8',base_max_money:'2100000000000000',quote_max_money:'2100000000000000',base_dust:'546',quote_dust:'546'}};
  const legs=Object.fromEntries(['first','second'].map(name=>[name,Object.values(branches).find(b=>profileId(b.profile)===accept.payload.settlement[name].chain_profile)]));
  const candidates=Object.fromEntries(['first','second'].map(leg=>{
    const b=legs[leg],key=b.profile.chain==='bitcoin'?10:13;
    const funding={leg,inputs:Array.from({length:inputCount},(_,i)=>({txid:hash(b.transactions[i][0]),vout:'0',amount:'5000000000',script_pubkey:script(key)})),change_script:script(key),fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',initiator_ready:events.find(e=>e.message_type==='READY'&&e.payload.sender_role==='Initiator'),participant_ready:events.find(e=>e.message_type==='READY'&&e.payload.sender_role==='Participant')};
    const built=JSON.parse(wasm.build_swap_funding(JSON.stringify(context),JSON.stringify(funding))),signed=JSON.parse(wasm.sign_swap_funding(JSON.stringify(context),JSON.stringify(funding),built.unsigned_tx_hex,JSON.stringify(funding.inputs.map(()=>scalar(key).toString('hex'))),scalar(key).toString('hex')));
    const final=JSON.parse(wasm.finalize_swap_funding(JSON.stringify(context),JSON.stringify(funding),built.unsigned_tx_hex,JSON.stringify(signed.signatures),pub(key)));
    return [leg,{funding,candidate:{signed_tx_hex:final.signed_tx_hex,change_pubkey:pub(key)},policy:structuredClone(fundingPolicy),first_notice:null,built,final}];
  }));
  const notice=signRiskEvent(event('FUNDING_NOTICE'),b=>{b.author_pubkey=initiator==='maker'?order.author_pubkey:take.author_pubkey;b.payload.txid=candidates.first.final.txid;b.payload.script_hash=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(order),JSON.stringify(take),JSON.stringify(accept),JSON.stringify(context.asset_limits),now)).first.script_pubkey.slice(4);},initiator==='maker'?1:2);
  candidates.second.first_notice=notice;
  return {context,now,legs,candidates,actor:leg=>leg==='first'?(initiator==='maker'?order.author_pubkey:take.author_pubkey):(initiator==='maker'?take.author_pubkey:order.author_pubkey)};
}
export function fundingTip(f, leg) {
  const branch=f.legs[leg],roots=Array.from({length:f.candidates[leg].funding.inputs.length},(_,i)=>i+1);
  return electrumEvidence(branch.headers,f.now,roots);
}
export function fundingInputProof(f,leg,index=0) {
  const intended=f.legs[leg],opposite=f.legs[leg==='first'?'second':'first'];
  const ownEvidence=fundingTip(f,leg),otherEvidence=fundingTip(f,leg==='first'?'second':'first');
  const root_height=String(index+1),root_vout='0';
  const coinbase=(branch,evidence)=>({format:'regtest-electrum-coinbase-v1',tip:evidence.electrum.tip,
    transaction:indexedTransaction(evidence,root_height,branch.transactions[index][0])});
  const intended_coinbase=coinbase(intended,ownEvidence),opposite_coinbase=coinbase(opposite,otherEvidence);
  const funding=intended_coinbase.transaction;
  const terminal={format:'regtest-electrum-outpoint-v1',tip:ownEvidence.electrum.tip,
    txid:funding.txid,vout:root_vout,script_pubkey:f.candidates[leg].funding.inputs[index].script_pubkey,
    available:true,funding,spender:null,spend_parent_mtp:null};
  return {root_height,root_vout,intended_coinbase,opposite_coinbase,steps:[],terminal};
}
export function newReview(wasm,f,leg,change=()=>{},actor=f.actor(leg)) {
  const {built,final,...request}=structuredClone(f.candidates[leg]);change(request);
  return new wasm.BrowserFundingReview(JSON.stringify(f.context),JSON.stringify(request),JSON.stringify(f.legs.first.profile),JSON.stringify(fundingTip(f,'first')),JSON.stringify(f.legs.second.profile),JSON.stringify(fundingTip(f,'second')),actor);
}
export function appendFundingModel(f) {
  const b=f.legs.first,next=branch(b.profile.chain,b.profile.chain==='bitcoin'?21:22,102,false,script(b.profile.chain==='bitcoin'?10:13),Buffer.from(b.headers[1],'hex').readUInt32LE(68));
  const cb=Buffer.from(next.transactions.at(-1)[0],'hex'),tx=Buffer.from(f.candidates.first.built.unsigned_tx_hex,'hex'),h=Buffer.from(next.headers.at(-1),'hex');
  Buffer.from(hash(b.headers.at(-1)),'hex').reverse().copy(h,4);double(Buffer.concat([double(cb),double(tx)])).copy(h,36);
  for(let n=0;;n++){h.writeUInt32LE(n,76);if(BigInt('0x'+hash(h.toString('hex')))<=(0x7fffffn<<232n))break;}
  b.headers.push(h.toString('hex'));b.blocks.push(Buffer.concat([h,Buffer.from([2]),cb,tx]).toString('hex'));b.transactions.push([cb.toString('hex'),tx.toString('hex')]);b.tipHeight=102;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {readWalletBalance} from '../../web/dist/wallet-balance.js';
const profiles={bitcoin_profile:'11'.repeat(32),purity_profile:'22'.repeat(32)};
const publicKeys={bitcoin:{script_pubkey:'0014'+'aa'.repeat(20)},purity:{script_pubkey:'0014'+'bb'.repeat(20)}};
function caseData(){
 const owner={id:'33'.repeat(32),async getPublic(){return structuredClone(publicKeys);},async getProfiles(){return {...profiles};}};
 const readers={},reads=[],tipReads={bitcoin:0,purity:0};
 for(const asset of ['bitcoin','purity']){
  const bitcoin=asset==='bitcoin',profile=profiles[asset+'_profile'],script_pubkey=publicKeys[asset].script_pubkey;
  const tip={profile,chain:asset,hash:(bitcoin?'44':'55').repeat(32),height:'102'};
  const matches=[
   {txid:(bitcoin?'67':'68').repeat(32),vout:'0',amount_sat:'5000000000',is_coinbase:true,confirmations:'101',creation_height:'2',creation_block_hash:(bitcoin?'aa':'bb').repeat(32),script_pubkey,chain_status:'no_confirmed_spend'},
   {txid:'77'.repeat(32),vout:'0',amount_sat:'5000000000',is_coinbase:true,confirmations:'1',creation_height:'102',script_pubkey,chain_status:'no_confirmed_spend'},
   {txid:'88'.repeat(32),vout:'0',amount_sat:'1234',is_coinbase:false,confirmations:'2',creation_height:'101',creation_block_hash:(bitcoin?'98':'89').repeat(32),script_pubkey,chain_status:'no_confirmed_spend'},
   {txid:'99'.repeat(32),vout:'0',amount_sat:'9999',is_coinbase:false,confirmations:'3',creation_height:'100',script_pubkey,chain_status:'spent'},
  ];
  const indexed=match=>({txid:match.txid,wtxid:match.txid,height:match.creation_height,block_hash:match.creation_block_hash,
   amount_sat:match.amount_sat,script_pubkey:match.script_pubkey,confirmations:match.confirmations});
  const ancestor={...indexed(matches[0]),txid:(bitcoin?'ab':'ba').repeat(32),wtxid:(bitcoin?'ab':'ba').repeat(32),
   height:'1',block_hash:(bitcoin?'ac':'ca').repeat(32),confirmations:'102'};
  readers[asset]={
   tip,matches,
   async getElectrumTip(){tipReads[asset]++;return {...tip};},
   async discoverElectrumScript(selected,script,start){
    assert.equal(selected.chain,asset);reads.push({asset,script,start});
    return {profile,network:'regtest',source:'electrum',tip_hash:selected.hash,tip_height:selected.height,start_height:start,
     expires_at_utc:'130',matches:structuredClone(matches),funds_authorized:false,mempool_status:'unknown',utxo_status:'unknown'};
   },
   async getElectrumCoinbase(selected,height,index){
    assert.equal(selected.chain,asset);assert.equal(index,'0');
    assert(['1','2'].includes(height));
    return height==='1'?{...ancestor}:indexed(matches[0]);
   },
   async getElectrumSpendOutput(selected,previous,vout,step){
    assert.equal(selected.chain,asset);assert.deepEqual(previous,ancestor);assert.equal(vout,'0');
    assert.deepEqual(step,{height:'101',txid:matches[2].txid,next_output_vout:'0'});
    return indexed(matches[2]);
   },
   async getVerifiedSnapshot(){assert.fail('unexpected full path read');},
   async getIsolatedInputEvidence(){assert.fail('unexpected full block read');},
  };
 }
 return {owner,readers,reads,tipReads};
}
const options={start_height:'1',policy:{min_root_height:'0',min_root_depth:'2'},locators:{bitcoin:[],purity:[]}};
test('wallet balances on two Electrum gateways use indexed history and recheck original tips',async()=>{
 const c=caseData(),{reads,tipReads}=c;
 const out=await readWalletBalance(c.owner,c.readers,options,undefined,()=> '100');
 assert.equal(out.coverage,'electrum_script_index');
 assert.deepEqual(reads.map(r=>r.asset),['bitcoin','purity']);
 assert.deepEqual(tipReads,{bitcoin:2,purity:2});
 for(const asset of ['bitcoin','purity']){
  assert.equal(out[asset].observed_no_confirmed_spend,'10000001234');
  assert.equal(out[asset].immature_coinbase,'5000000000');
  assert.equal(out[asset].unresolved_source,'1234');
  assert.equal(out[asset].isolated_mature_candidates,'5000000000');
  const proof=out[asset].outputs[0].evidence;
  assert.equal(proof.source,'electrum'); assert.equal(proof.coinbase_txid,c.readers[asset].matches[0].txid);
  assert.notEqual(proof.coinbase_txid,proof.opposite_coinbase_txid);
 }
 assert.equal(out.funds_authorized,false);
 c.readers.purity.matches[0].txid=c.readers.bitcoin.matches[0].txid;
 const sameRoot=await readWalletBalance(c.owner,c.readers,options,undefined,()=> '100');
 assert.equal(sameRoot.bitcoin.isolated_mature_candidates,'0');
 assert.equal(sameRoot.purity.isolated_mature_candidates,'0');
 const original=c.readers.purity.getElectrumTip;
 const finalTipRead=tipReads.purity+2;
 c.readers.purity.getElectrumTip=async()=>({...await original(),hash:tipReads.purity===finalTipRead?'aa'.repeat(32):c.readers.purity.tip.hash});
 await assert.rejects(()=>readWalletBalance(c.owner,c.readers,options,undefined,()=> '100'),/tip changed/);
});
test('wallet summary is exact indexed accounting, maturity separated and source evidence never a funds grant',async()=>{
 const c=caseData(),v=await readWalletBalance(c.owner,c.readers,options,undefined,()=> '100');
 for(const asset of ['bitcoin','purity']){assert.equal(v[asset].observed_no_confirmed_spend,'10000001234');assert.equal(v[asset].immature_coinbase,'5000000000');assert.equal(v[asset].isolated_mature_candidates,'5000000000');assert.equal(v[asset].unresolved_source,'1234');assert.equal(v[asset].outputs.length,4);}
 assert.equal(v.funds_authorized,false);assert.equal(v.signing_authorized,false);assert.equal(v.broadcast_authorized,false);assert.equal(v.mempool_status,'unknown');assert.ok(Object.isFrozen(v.bitcoin.outputs));
});
test('ordinary transfer source locator is verified, mismatched wallet/profile, stale tip, overflow and closed owner refuse output',async()=>{
 const c=caseData(),locator={root_height:'1',root_vout:'0',outpoint_txid:'88'.repeat(32),outpoint_vout:'0',steps:[{height:'101',txid:'88'.repeat(32),next_output_vout:'0'}]},v=await readWalletBalance(c.owner,c.readers,{...options,locators:{bitcoin:[locator],purity:[]}},undefined,()=> '100');assert.equal(v.bitcoin.isolated_mature_candidates,'5000001234');assert.equal(v.bitcoin.unresolved_source,'0');
 for(const change of [c=>{c.owner.getProfiles=async()=>({...profiles,bitcoin_profile:'aa'.repeat(32)});},c=>{let n=0;c.readers.bitcoin.getElectrumTip=async()=>({...c.readers.bitcoin.tip,...(++n>1?{hash:'ff'.repeat(32)}:{})});},c=>{c.readers.bitcoin.matches[0].amount_sat='18446744073709551615';},c=>{let n=0;c.owner.getPublic=async()=>{if(++n>1)throw Error('closed');return publicKeys;};}]){const bad=caseData();change(bad);await assert.rejects(()=>readWalletBalance(bad.owner,bad.readers,options,undefined,()=> '100'));}
});

test('regtest balance refuses a non-Electrum source before requesting any local chain proofs',async()=>{
 const c=caseData();c.readers.bitcoin.getElectrumTip=async()=>null;
 await assert.rejects(()=>readWalletBalance(c.owner,c.readers,options,undefined,()=> '100'),/requires Electrum on both chains/);
});

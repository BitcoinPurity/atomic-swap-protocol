import assert from 'node:assert/strict';
import test from 'node:test';
import {advanceSignetWatchLeg} from '../../web/dist/signet-watch.js';

const hash=n=>n.toString(16).padStart(64,'0');
const identity={wallet_id:hash(1),trade_id:hash(2),leg:'first',chain:'bitcoin'};
const tip=(n,matches)=>({tip_hash:hash(n),tip_height:String(n),observed_at_utc:'1000',matches});
const output=(n,spend=null)=>({txid:hash(n),vout:'0',amount_sat:'1',script_pubkey:'51',
  creation_height:'1',creation_block_hash:hash(1),is_coinbase:false,confirmations:'2',
  chain_status:spend?'spent':'no_confirmed_spend',spend});
const spend=(n,block)=>({txid:hash(n),block_hash:hash(block),height:String(block),confirmations:'1'});

test('Signet watch retains the first confirmed spender and durable pause across replacement and recovery',()=>{
  const initial=advanceSignetWatchLeg(identity,null,tip(2,[output(3,spend(4,2))]),null,'1000');
  const failure=advanceSignetWatchLeg(identity,initial,null,'read_failed','1001');
  assert.strictEqual(failure.latest,initial.latest);
  assert.equal(failure.pause.reason,'read_failed');
  const recovered=advanceSignetWatchLeg(identity,failure,tip(3,[output(3,spend(5,3))]),null,'1002');
  assert.equal(recovered.outcome,'chain_reorg');
  assert.equal(recovered.pause.reason,'read_failed');
  assert.equal(recovered.latest.matches[0].spend.txid,hash(5));
  assert.deepEqual(recovered.history[0].first_spend,{txid:hash(4),block_hash:hash(2),height:'2',
    observed_tip_hash:hash(2),observed_tip_height:'2'});
  assert(Object.isFrozen(recovered.history[0].first_spend));
  assert.throws(()=>advanceSignetWatchLeg(identity,recovered,null,'read_failed','1001'),/clock moved backwards/);
});

test('Signet watch records disappearance without erasing evidence and pauses before history exceeds its bound',()=>{
  const initial=advanceSignetWatchLeg(identity,null,tip(2,Array.from({length:16384},(_,i)=>output(i+1))),null,'1000');
  const missing=advanceSignetWatchLeg(identity,initial,tip(3,[]),null,'1001');
  assert.equal(missing.pause.reason,'chain_reorg');
  assert.equal(missing.history.length,16384);
  const over=advanceSignetWatchLeg(identity,missing,tip(4,[output(16385)]),null,'1002');
  assert.equal(over.outcome,'history_limit');
  assert.strictEqual(over.latest,missing.latest);
  assert.equal(over.history.length,16384);
  assert.equal(over.funds_authorized,false);
  assert.equal(over.broadcast_authorized,false);
});

test('Signet watch adds verified witness evidence to older records and retains the first mismatch',()=>{
  const original=output(3),expected=hash(8);
  const bound=(found,n)=>({local_wtxid:expected,first_output:found,first_tip_hash:hash(n),first_tip_height:String(n)});
  const legacy=advanceSignetWatchLeg(identity,null,tip(2,[original]),null,'1000',bound(original,2));
  assert.equal(legacy.funding.first_witness,undefined);
  const mismatch={...original,wtxid:hash(9),creation_block_hash:hash(7)};
  const changed=advanceSignetWatchLeg(identity,legacy,tip(3,[mismatch]),null,'1001',bound(mismatch,3));
  assert.equal(changed.outcome,'witness_mismatch');
  assert.equal(changed.pause.reason,'witness_mismatch');
  assert.strictEqual(changed.funding.first_output,original);
  assert.deepEqual(changed.funding.first_witness_mismatch,{wtxid:hash(9),block_hash:hash(7),height:'1',tip_hash:hash(3),tip_height:'3'});
  assert.deepEqual(changed.funding.first_witness,changed.funding.first_witness_mismatch);
  const exact={...original,wtxid:expected};
  const restored=advanceSignetWatchLeg(identity,changed,tip(4,[exact]),null,'1002',bound(exact,4));
  assert.equal(restored.latest.matches[0].wtxid,expected);
  assert.equal(restored.pause.reason,'witness_mismatch');
  assert.deepEqual(restored.funding.first_witness_mismatch,changed.funding.first_witness_mismatch);
  assert(Object.isFrozen(restored.funding.first_witness_mismatch));
});

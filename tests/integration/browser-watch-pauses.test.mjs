import test from 'node:test';
import assert from 'node:assert/strict';
import {validateWatchPauseCauses,validateWatchPauseTransition} from '../../web/dist/watch-pauses.js';
const cause={reason:'LOCAL_ABORT',leg:null,round:'1',observed_at_utc:'2',tip_hash:null};
test('pause causes enforce exact fields, known reasons, canonical counters, legs and bounded unique history',()=>{
 for(const change of [x=>x.reason='INVALID_ABORT',x=>x.round='01',x=>x.observed_at_utc='18446744073709551616',x=>x.leg='first',x=>x.tip_hash='ff'.repeat(32),x=>x.extra=true,x=>delete x.reason]){
  const next=structuredClone(cause);change(next);assert.throws(()=>validateWatchPauseCauses([next]));
 }
 assert.throws(()=>validateWatchPauseCauses([cause,cause]));
 assert.throws(()=>validateWatchPauseCauses(Array(25).fill(cause)));
 assert.throws(()=>validateWatchPauseCauses(null));
 assert.throws(()=>validateWatchPauseCauses([{...cause,reason:'CHAIN_READ_FAILED'}]));
 const copy=validateWatchPauseCauses([cause]);copy[0].reason='LEGACY_UNKNOWN';assert.equal(cause.reason,'LOCAL_ABORT');
});
test('pause history allows appends but preserves each exact record and ordering independent of key order',()=>{
 const read={...cause,reason:'CHAIN_READ_FAILED',leg:'first',tip_hash:'ab'.repeat(32)};
 validateWatchPauseTransition([cause],[Object.fromEntries(Object.entries(cause).reverse()),read],true);
 for(const after of [undefined,[],[read],[{...cause,observed_at_utc:'3'}],[read,cause]])assert.throws(()=>validateWatchPauseTransition([cause],after,true));
});
test('legacy paused history requires an unknown first cause before any new specific observation',()=>{
 const unknown={...cause,reason:'LEGACY_UNKNOWN'};
 assert.throws(()=>validateWatchPauseTransition(undefined,[cause],true));
 assert.throws(()=>validateWatchPauseTransition([],[cause],true));
 validateWatchPauseTransition(undefined,[unknown,cause],true);
 validateWatchPauseTransition(undefined,[cause],false);
 validateWatchPauseTransition(undefined,undefined,true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSignetObservationSettings} from '../../web/dist/signet-observation-ui.js';
import {parseTradingSettings} from '../../web/dist/trading-settings.js';

const settings={version:'1',network:'signet',bitcoin_endpoints:['https://bitcoin.example'],
  purity_endpoints:['https://purity.example/v1/query'],max_tip_age_seconds:'7200'};

test('Signet observation settings normalize only public endpoint lists',()=>{
  assert.deepEqual(parseSignetObservationSettings(settings),{...settings,bitcoin_endpoints:['https://bitcoin.example/']});
  assert.throws(()=>parseTradingSettings(settings),/regtest/);
});

test('Signet settings reject sensitive, insecure, mixed or ambiguous input',()=>{
  for(const patch of [
    {password:'fixture'},{network:'mainnet'},{network:'regtest'},{max_tip_age_seconds:7200},
    {max_tip_age_seconds:'0'},{max_tip_age_seconds:'07200'},{max_tip_age_seconds:'86401'},
    {bitcoin_endpoints:[]},{bitcoin_endpoints:'https://bitcoin.example'},
    {bitcoin_endpoints:['https://bitcoin.example','https://bitcoin.example/']},
    {bitcoin_endpoints:settings.purity_endpoints},
    {bitcoin_endpoints:['https://name:fixture@bitcoin.example']},
    {bitcoin_endpoints:['https://bitcoin.example/?token=fixture']},
    {bitcoin_endpoints:['https://bitcoin.example/#fixture']},
    {bitcoin_endpoints:['http://bitcoin.example/']},
  ])assert.throws(()=>parseSignetObservationSettings({...settings,...patch}));
});

test('official public Mempool sources are bound to their chains',()=>{
  const bitcoin='https://mempool.space/signet/api';
  const purity='https://mempool.bitcoinpurity.org/signet/api';
  const publicSettings={...settings,bitcoin_endpoints:[bitcoin],purity_endpoints:[purity]};
  assert.deepEqual(parseSignetObservationSettings(publicSettings),publicSettings);
  assert.throws(()=>parseSignetObservationSettings({...settings,bitcoin_endpoints:[purity]}),/chain/i);
  assert.throws(()=>parseSignetObservationSettings({...settings,purity_endpoints:[bitcoin]}),/chain/i);
});

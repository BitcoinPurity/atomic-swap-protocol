import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTradingSettings } from '../../web/dist/trading-settings.js';
const settings = { version:'1', network:'regtest', relays:['wss://relay-a.example/ws','wss://relay-b.example/ws'], bitcoin_chain:'https://chain-a.example/api', purity_chain:'https://chain-b.example/api', bitcoin_profile:'11'.repeat(32), purity_profile:'22'.repeat(32) };
test('public trading settings bind explicit local profiles and never accept private material',()=>{
 assert.deepEqual(parseTradingSettings(settings),settings);
 assert.throws(()=>parseTradingSettings({...settings, private_key:'03'.repeat(32)}));
 assert.throws(()=>parseTradingSettings({...settings, network:'mainnet'}));
 assert.throws(()=>parseTradingSettings({...settings, bitcoin_profile:''}));
 assert.throws(()=>parseTradingSettings({...settings, purity_profile:settings.bitcoin_profile}));
});
test('trading settings reject credential URLs and remote plaintext without contacting them',()=>{
 for(const patch of [{bitcoin_chain:'https://chain-a.example/api?token=fixture'},{bitcoin_chain:'https://user:pass@chain-a.example/api'},{purity_chain:'http://chain-b.example/api'},{relays:['ws://relay-a.example/ws','wss://relay-b.example/ws']},{relays:[settings.relays[0],settings.relays[0]]}])assert.throws(()=>parseTradingSettings({...settings,...patch}));
 const local={...settings,bitcoin_chain:'http://127.0.0.1:18081/',relays:['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws']};assert.deepEqual(parseTradingSettings(local),local);
});

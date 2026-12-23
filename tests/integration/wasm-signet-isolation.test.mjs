import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';

const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const profile=name=>JSON.parse(readFileSync(new URL('../../specs/chain-profiles/'+name+'.json',import.meta.url)));
const activation=profile('signet-activation-coinbases');
const successors=profile('signet-header-successors');
const prefix=chain=>[activation[chain],...successors[chain].successors].map(row=>row.header_hex).join('');

test('public Signet WASM rejects pre-fork roots and immature post-fork evidence',()=>{
  const bitcoin=wasm.BrowserSignetHeaderPath.from_electrum_headers('bitcoin',prefix('bitcoin')),purity=wasm.BrowserSignetHeaderPath.from_electrum_headers('purity',prefix('purity'));
  const now='1792404000';
  try{
    const request={root_height:'327022',root_vout:'0',
      intended_coinbase:activation.purity.coinbase_hex,opposite_coinbase:activation.bitcoin.coinbase_hex,
      ancestry:[],outpoint_txid:'35453173b38a5f533be32e4552740949340255aaa88d3bed2ed513f0e3472155',
      outpoint_vout:'0',intended_min_depth:'1',opposite_min_depth:'1',
      intended_max_age_seconds:'7200',opposite_max_age_seconds:'7200'};
    const verify=(candidate,opposite=bitcoin)=>purity.verify_input_isolation(opposite,now,JSON.stringify(candidate));
    assert.throws(()=>verify(request),/Electrum isolation evidence/);
    assert.throws(()=>verify({...request,root_height:'327023'}),/Electrum isolation evidence/);
    assert.throws(()=>verify({...request,root_height:'327023'},purity),/Electrum isolation evidence/);
    assert.throws(()=>verify({...request,root_vout:'4294967296'}),/vout/);
    assert.throws(()=>verify({...request,root_height:'0327023'}),/malformed or unsupported message/);
    assert.throws(()=>verify({...request,extra:false}),/Electrum isolation evidence/);
  }finally{bitcoin.free();purity.free();}
});

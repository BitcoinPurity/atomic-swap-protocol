import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),vectors=JSON.parse(readFileSync('test-vectors/wallet-public-derivation.json'));
for(const c of vectors.cases)test(`wallet derivation stays byte-exact for seed class ${c.seed_byte}, ${c.role}, nonce ${c.nonce_hex.slice(0,2)}`,()=>{
 const seed=c.seed_byte.toString(16).padStart(2,'0').repeat(32),material={format:'purity-wallet-signer-material-v1',identity_key_hex:'00'.repeat(31)+c.identity_scalar.toString(16).padStart(2,'0'),role:c.role,secret_hash:c.role==='Initiator'?'11'.repeat(32):null};
 assert.equal(w.derive_browser_wallet_public(seed),c.wallet_json);assert.equal(w.derive_wallet_signer_public(seed,c.nonce_hex,JSON.stringify(material)),c.signer_json);
});

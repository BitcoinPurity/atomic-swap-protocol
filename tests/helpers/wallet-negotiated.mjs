import {createRequire} from 'node:module';
import {signerCase} from './wallet-signer.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const scalar=n=>n.toString(16).padStart(64,'0');
export function walletNegotiatedFixture(side='SELL',initiator='maker',party='maker'){
 const f=signerCase(side,initiator),c=f.context,p=f.cases[party],kind=party,material={format:'purity-wallet-journal-material-v1',identity_key_hex:p.material.identity_key_hex,encryption_key_hex:scalar(party==='maker'?21:22),role:p.material.role,secret_hex:party===initiator?'07'.repeat(32):null};
 let source;
 if(party==='maker'){
  const initial=w.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc);
  source=JSON.parse(w.prepare_browser_order_accept(initial,JSON.stringify(c.take),JSON.stringify(c.accept),c.now_utc)).ledger_json;
 }else{
  const context={order_json:JSON.stringify(c.order),take_json:JSON.stringify(c.take),asset_limits_json:JSON.stringify(c.asset_limits),local_author_pubkey:c.take.author_pubkey};
  source=w.create_browser_taker_intent(JSON.stringify(context),JSON.stringify(party===initiator?{secret_hex:material.secret_hex}:{}),c.now_utc);
  const maker={...context,local_author_pubkey:c.order.author_pubkey},outer=w.seal_browser_order_message(JSON.stringify(maker),JSON.stringify(c.accept),scalar(1),JSON.stringify({nonce:scalar(81),entropy:scalar(82),aux:scalar(83)}),c.now_utc);
  source=JSON.parse(w.prepare_browser_taker_reply(source,outer,scalar(22),JSON.stringify({relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'wallet-bound',cursor:'42:1'}),c.now_utc)).intent_json;
 }
 const call=(overrides={})=>{const x={seed:p.seed,nonce:p.nonce,profiles:f.profiles,context:c,kind,source,material,now:c.now_utc,...overrides};return w.prepare_wallet_negotiated_swap(x.seed,x.nonce,JSON.stringify(x.profiles),JSON.stringify(x.context),x.kind,x.source,JSON.stringify(x.material),x.now);};
 return {...f,p,kind,source,material,call};
}

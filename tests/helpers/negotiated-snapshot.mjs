import {createRequire} from 'node:module';
import {bindingMaterial} from './swap-binding.mjs';
import {riskFixture} from './reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),key=n=>n.toString(16).padStart(64,'0');
export function negotiationFixture(side, role, maker) {
  const c = riskFixture(side, role).context, actor = c[maker ? 'order' : 'take'].author_pubkey;
  const creator = c.order.payload.initiator_party === (maker ? 'maker' : 'taker');
  const material = bindingMaterial(c,maker);
  let source;
  if (maker) {
    const raw = wasm.create_browser_order_ledger(JSON.stringify(c.order), JSON.stringify(c.asset_limits), actor, c.now_utc);
    source = JSON.parse(wasm.prepare_browser_order_accept(raw, JSON.stringify(c.take), JSON.stringify(c.accept), c.now_utc)).ledger_json;
  } else {
    const context = JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: actor });
    const intent = wasm.create_browser_taker_intent(context, JSON.stringify(creator ? { secret_hex: '07'.repeat(32) } : {}), c.now_utc);
    const outer = wasm.seal_browser_order_message(JSON.stringify({ order_json: JSON.stringify(c.order), take_json: JSON.stringify(c.take), asset_limits_json: JSON.stringify(c.asset_limits), local_author_pubkey: c.order.author_pubkey }), JSON.stringify(c.accept), key(1), JSON.stringify({ nonce: key(81), entropy: key(82), aux: key(83) }), c.now_utc);
    source = JSON.parse(wasm.prepare_browser_taker_reply(intent, outer, key(22), JSON.stringify({ relay_url: 'ws://127.0.0.1:18877/ws', subscription_id: 'binding', cursor: '42:1' }), c.now_utc)).intent_json;
  }
  return { c, actor, source, material, creator, kind: maker ? 'maker' : 'taker', action: c.accept.event_id + ':ACCEPT' };
}

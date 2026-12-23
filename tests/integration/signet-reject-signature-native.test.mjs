import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {signetRejectRecovery} from '../helpers/signet-reject-signature-recovery.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),j=JSON.stringify;
const recover=(f,at='1800001001',patch={})=>{const q={...f,...patch};return JSON.parse(w.recover_signet_reject_signature(new Uint8Array(q.seed),q.parent,q.ledger,q.take,j(q.draft),q.prepared,q.event,at));};
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const inventory of ['empty','reserved'])test(`Native original REJECT ${side}/${initiator}/${inventory} verifies expired evidence without changing inventory`,()=>{
 assert.equal(typeof w.recover_signet_reject_signature,'function');const f=signetRejectRecovery(side,initiator,inventory),r=recover(f);
 assert.equal(r.format,'purity-signet-reject-signature-recovery-v1');assert.equal(r.event_json,f.event);assert.equal(r.event_id,JSON.parse(f.event).event_id);assert.equal(r.take_id,JSON.parse(f.take).event_id);assert.equal(r.ledger_before_json,f.ledger);assert.equal(r.inventory_changed,false);assert(!('ledger_after_json' in r));
 assert.equal(r.evaluated_at_utc,f.at);assert.equal(r.adopted_at_utc,'1800001001');assert.equal(r.signature_time,'not_proved');assert.equal(r.prior_propagation_possible,true);
 for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized','source_authenticated','history_completeness_proved'])assert.equal(r[k],false);
 assert.equal(w.validate_browser_order_ledger(f.ledger,'1800001001'),f.ledger);assert.throws(()=>w.sign_signet_reject(new Uint8Array(f.seed),f.parent,f.ledger,f.take,j(f.draft),j(f.entropy),'1800001001'));
 const context=j({order_json:f.order,take_json:f.take,asset_limits_json:j(f.market.asset_limits),local_author_pubkey:JSON.parse(f.order).author_pubkey});assert.throws(()=>w.seal_signet_order_message(new Uint8Array(f.seed),f.parent,context,r.event_json,new Uint8Array(96).fill(51),'1800001001'));
});
test('Native original REJECT preserves the valid closed-order rejection path',()=>{assert.equal(typeof w.recover_signet_reject_signature,'function');const f=signetRejectRecovery('SELL','maker','closed'),r=recover(f);assert.equal(r.ledger_before_json,f.ledger);assert.equal(JSON.parse(f.ledger).closed,true);assert.equal(JSON.parse(f.ledger).reserved_amount,'50000000');});
test('Native REJECT recovery rejects changed owner, TAKE, original preview, event bytes and adoption clocks',()=>{
 assert.equal(typeof w.recover_signet_reject_signature,'function');const f=signetRejectRecovery();for(const patch of [{seed:Array(32).fill(18)},{parent:'a3'.repeat(32)},{take:j({...JSON.parse(f.take),signature:'00'.repeat(64)})},{draft:{...f.draft,reason_code:'OTHER'}},{prepared:j({...JSON.parse(f.prepared),extra:false})},{prepared:f.prepared.replace('{','{"body":{},')},{event:f.event+' '},{event:'\ufeff'+f.event},{event:j({...JSON.parse(f.event),signature:'00'.repeat(64)})}])assert.throws(()=>recover(f,'1800001001',patch));assert.throws(()=>recover(f,'1800000002'));assert.throws(()=>recover(f,'01800001001'));
});

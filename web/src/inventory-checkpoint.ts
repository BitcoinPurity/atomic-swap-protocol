import {canonicalJson} from './canonical.js';
import type {BrowserSwapSnapshot} from './journal.js';
import type {InventoryApprovalVerifier,InventoryResolutionRecord} from './inventory-approval.js';
const fail=()=>Error('invalid browser inventory checkpoint');
const object=(v:unknown):Record<string,unknown>=>{if(v===null||typeof v!=='object'||Array.isArray(v))throw fail();return v as Record<string,unknown>;};
const count=(v:unknown):bigint=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,6})$/.test(v)||BigInt(v)>1048575n)throw fail();return BigInt(v);};

export function validateInventoryCheckpoint(snapshot:BrowserSwapSnapshot,verifier:Pick<InventoryApprovalVerifier,'validate_browser_order_ledger'>,revision:string,epoch:string):InventoryResolutionRecord|null{
 const raw=snapshot.private_material.inventory_resolution;if(raw===undefined)return null;
 const c=object(raw);if(Object.keys(c).sort().join()!=='format,ledger_json'||c.format!=='purity-browser-inventory-checkpoint-v1'||typeof c.ledger_json!=='string'||!snapshot.state.recovery_only)throw fail();
 const ledger=object(JSON.parse(c.ledger_json)),entries=ledger.entries;if(!Array.isArray(entries))throw fail();const last=object(entries.at(-1));
 if(last.kind!=='Resolution'||typeof last.record_json!=='string'||typeof last.recorded_at_utc!=='string'||typeof verifier.validate_browser_order_ledger!=='function'||verifier.validate_browser_order_ledger(c.ledger_json,last.recorded_at_utc)!==c.ledger_json)throw fail();
 const record=JSON.parse(last.record_json) as InventoryResolutionRecord,b=record.body;
 if(typeof snapshot.private_material.signed_context_json!=='string'||canonicalJson(JSON.parse(b.context_json))!==canonicalJson(JSON.parse(snapshot.private_material.signed_context_json))||b.trade_id!==snapshot.trade_id||b.agreement_id!==snapshot.agreement_id||b.keys.identity_pubkey!==snapshot.private_material.local_author_pubkey||ledger.order_id!==b.order_id||
  count(b.binding.swap_revision)+1n>count(revision)||count(b.binding.writer_epoch)>count(epoch))throw fail();
 return record;
}

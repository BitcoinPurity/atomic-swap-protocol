import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {createRequire} from 'node:module';
import {signerCase} from './wallet-signer.mjs';
import {inventoryCheckpoint} from './inventory-checkpoint.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export async function walletInventoryOwner(side='SELL',party='maker',branch='redeem'){
 const owner=signerCase(side,party),prior=await inventoryCheckpoint(side,party,branch),context=owner.context,c=prior.record.body,terms=context.accept.payload.settlement,review=structuredClone(c.review);
 const tag=createHash('sha256').update('Purity/BrowserSettlementContext/v1').digest();review.context_id=createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize(context))])).digest('hex');
 Object.assign(review,{trade_id:terms.trade_id,agreement_id:context.accept.payload.agreement_id,accept_event_id:context.accept.event_id,local_author_pubkey:context.order.author_pubkey});
 const agreement=JSON.parse(w.validate_swap_agreement(JSON.stringify(context.order),JSON.stringify(context.take),JSON.stringify(context.accept),JSON.stringify(context.asset_limits),context.now_utc));
 for(const name of ['first','second']){const leg=terms[name],proof=review[name];Object.assign(proof,{trade_id:terms.trade_id,agreement_id:context.accept.payload.agreement_id,accept_event_id:context.accept.event_id,local_author_pubkey:context.order.author_pubkey});Object.assign(proof.funding,{amount_sat:leg.amount,script_pubkey:agreement[name].script_pubkey});}
 const ledger=JSON.parse(w.prepare_browser_order_accept(w.create_browser_order_ledger(JSON.stringify(context.order),JSON.stringify(context.asset_limits),context.order.author_pubkey,context.now_utc),JSON.stringify(context.take),JSON.stringify(context.accept),context.now_utc)).ledger_json;
 return {owner,prior,context,review,ledger,binding:c.binding,now:review.checked_at_utc};
}

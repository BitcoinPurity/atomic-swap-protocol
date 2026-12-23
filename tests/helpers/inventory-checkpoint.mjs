import {settledSourceEnvironment,settlementWasm as wasm} from './browser-settlement-source.mjs';
import {recoveryProof} from './recovery-keys.mjs';
import {prepareBrowserInventoryApprovalSession} from '../../web/dist/inventory-approval.js';
export async function inventoryCheckpoint(side='SELL',party='maker',branch='redeem'){
 const e=await settledSourceEnvironment(side,party,party==='maker'?'first':'second',branch),c=e.f.context;
 const ledger=JSON.parse(wasm.prepare_browser_order_accept(wasm.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc),JSON.stringify(c.take),JSON.stringify(c.accept),c.now_utc)).ledger_json;
 const order={read:async()=>({ledger_json:ledger,revision:'1',recovery_only:false,funds_authorized:false,outbox:[],transport:[]})};
 const session=await prepareBrowserInventoryApprovalSession(e.writer,order,wasm,{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,clock:()=>e.f.now,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true});
 try{const snapshot=structuredClone(session.original_swap.snapshot);snapshot.state.recovery_only=true;snapshot.private_material.inventory_resolution={format:'purity-browser-inventory-checkpoint-v1',ledger_json:session.ledger_json};return {snapshot,revision:String(BigInt(session.original_swap.revision)+1n),epoch:e.writer.epoch,record:session.evidence.record};}finally{session.close();}
}

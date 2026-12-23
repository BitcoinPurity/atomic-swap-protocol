import {cancellationJournalEnvironment,cancellationJournalWasm as w} from './cancellation-journal.mjs';
import {recoveryProof} from './recovery-keys.mjs';
export async function cancellationInventoryEnvironment(side='SELL',party='maker'){
 const e=await cancellationJournalEnvironment(side,party),c=e.e.f.context;let ledger=JSON.parse(w.prepare_browser_order_accept(w.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc),JSON.stringify(c.take),JSON.stringify(c.accept),c.now_utc)).ledger_json,revision='1',cold=false;
 const calls=[],order={read:async()=>({ledger_json:ledger,revision,recovery_only:cold,funds_authorized:false,outbox:[],transport:[]})};
 const options={first_backend:e.e.readers.first,second_backend:e.e.readers.second,candidate_context:e.candidate.context,location:e.location,parameters:e.parameters,clock:()=>e.e.f.now,proof_provider:r=>{calls.push('proof');return JSON.stringify(recoveryProof(r.keys,r.context));},approve:()=>{calls.push('approve');return true;}};
 return {...e,order,options,calls,changeOrder:mode=>{if(mode==='revision')revision='2';if(mode==='cold')cold=true;if(mode==='ledger'){const d=JSON.parse(ledger);d.remaining_amount='0';ledger=JSON.stringify(d);}},orderState:()=>({ledger,revision,cold})};
}

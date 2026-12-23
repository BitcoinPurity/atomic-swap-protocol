import {recoveryApprovalEnvironment} from './browser-recovery-approval.mjs';
import {unfundedEnvironment} from './browser-unfunded-recovery.mjs';
import {recoveryProof} from './recovery-keys.mjs';
export async function watchApprovalFixture(scope='funded',side='SELL',party='maker',leg='first'){
 const e=scope==='funded'?await recoveryApprovalEnvironment(side,party,leg):await unfundedEnvironment(side,party,leg==='first'?'Initiator':'Participant',true);
 const s=e.saved();s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_READ_FAILED',leg:'first',round:s.runtime.watch.round,observed_at_utc:e.f.now,tip_hash:null}];e.replace(s);const terms=e.f.context.accept.payload.settlement;
 const chain={min_confirmations:'1',min_chainwork_delta:'0',mtp_advance:'10',mtp_lag:'10',confirmation_budget:'60',observation_budget:'60',reorg_margin:'60',fee_bump_margin:'60',max_age:'30',require_replacement:false,fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}};
 const policy={format:'purity-browser-watch-risk-policy-v1',max_first_amount:terms.first.amount,max_second_amount:terms.second.amount,max_clock_uncertainty:'2',first:structuredClone(chain),second:structuredClone(chain)};
 e.calls.length=0;
 const options={...e.options,scope,policy,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true};return {...e,options,policy};
}

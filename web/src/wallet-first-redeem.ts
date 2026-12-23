import type {WalletSigningApproval} from './wallet-signing.js';
import type {RevealPlan,RevealFeeAssessment} from './chain-backend.js';
import type {FirstRedeemPolicy,FirstRedeemApproval} from './watcher.js';
export type WalletFirstRedeemOptions={risk_request_json:string;spend_request_json:string;policy:FirstRedeemPolicy;approveSigning:(request:Readonly<WalletSigningApproval & {reveal_plan:RevealPlan;fee_assessment:RevealFeeAssessment}>,signal:AbortSignal)=>boolean|Promise<boolean>;approveReveal:(request:Parameters<FirstRedeemApproval>[0],signal:AbortSignal)=>boolean|Promise<boolean>};
export type WalletFirstRedeemQueue=Readonly<{action_id:string;txid:string;secret_exposure_possible:true;funds_authorized:false;broadcast_authorized:false}>;

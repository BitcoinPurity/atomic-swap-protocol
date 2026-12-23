import type {WalletSigningApproval} from './wallet-signing.js';
import type {FundingFeePolicy,ParticipantRedeemPlan,CheckedParticipantRedeem} from './chain-backend.js';
import type {ParticipantRedeemOptions} from './participant-redeem.js';
export type WalletParticipantRedeemOptions={parameters_json:string;fee_policy:FundingFeePolicy;approveStage:(request:Readonly<Parameters<ParticipantRedeemOptions['approve']>[0]&{session_id:string}>,signal:AbortSignal)=>boolean|Promise<boolean>;approveSigning:(request:Readonly<WalletSigningApproval&{participant_plan:ParticipantRedeemPlan;fee_assessment:CheckedParticipantRedeem}>,signal:AbortSignal)=>boolean|Promise<boolean>};
export type WalletParticipantRedeemCandidate=Readonly<{candidate_context:string;txid:string;leg:'first';funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;

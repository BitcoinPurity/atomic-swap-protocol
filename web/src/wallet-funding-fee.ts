import type {FundingFeeOptions} from './funding-fees.js';
import type {WalletSigningApproval} from './wallet-signing.js';
export type WalletFundingFeeOptions=Omit<FundingFeeOptions,'first_backend'|'second_backend'|'return_script'|'signer'|'approve'|'clock'|'signal'> & {approveFee:FundingFeeOptions['approve'];approveSigning:(request:WalletSigningApproval,signal:AbortSignal)=>boolean|Promise<boolean>};
export type WalletFundingFeeCandidate=Readonly<{context:string;txid:string;kind:'CANCEL'|'CPFP';chain_profile:string;fee_sat:string;funds_authorized:false;broadcast_authorized:false;secret_exposure_authorized:false}>;

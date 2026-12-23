import {publicRedeemRuntime, type PublicRedeemCandidate, type PublicRedeemOptions, type PublicRedeemDispatchOptions} from './public-redeem.js';
export type InitiatorRedeemCandidate = PublicRedeemCandidate<'Initiator'>;
export type InitiatorRedeemOptions = PublicRedeemOptions<'Initiator'>;
export type InitiatorRedeemDispatchOptions = PublicRedeemDispatchOptions<'Initiator'>;
const runtime = publicRedeemRuntime('Initiator');
export const prepareInitiatorRedeem = runtime.prepare;
export const dispatchInitiatorRedeem = runtime.dispatch;
export const validateInitiatorRedeemHistory = runtime.validateHistory;

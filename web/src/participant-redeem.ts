import {publicRedeemRuntime, type PublicRedeemCandidate, type PublicRedeemOptions, type PublicRedeemDispatchOptions} from './public-redeem.js';
export type ParticipantRedeemCandidate = PublicRedeemCandidate<'Participant'>;
export type ParticipantRedeemOptions = PublicRedeemOptions<'Participant'>;
export type ParticipantRedeemDispatchOptions = PublicRedeemDispatchOptions<'Participant'>;
const runtime = publicRedeemRuntime('Participant');
export const prepareParticipantRedeem = runtime.prepare;
export const dispatchParticipantRedeem = runtime.dispatch;
export const validateParticipantRedeemHistory = runtime.validateHistory;

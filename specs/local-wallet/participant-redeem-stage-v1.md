# Owned wallet Participant redeem staging v1

`WalletWatchActions.stageParticipantRedeem(options)` MUST require the original
active Participant wallet callback, current authenticated wallet/negotiation and
created journal origin. Stopped, paused, recovery-only or settled contexts MUST
NOT stage via this ordinary interface. Protective recovery remains a separate
explicit path. Existing pause/recovery markers MUST NOT be cleared.

Options are exactly `{parameters_json,fee_policy,approveStage,approveSigning}`.
They MUST be captured/cloned before asynchronous preparation. The existing SDK
Participant parameters and Native risk/fee rules apply, including refund headroom
and explicit refund-race policy. The target is the first HTLC. Creation height
MUST come from the original validated first-leg watch and signed first notice in
the Participant's frozen funding request, not an editable caller hint.

Public secret knowledge MUST already exist in the original SDK's confirmed spend
or mempool observation history. A runtime boolean alone is not evidence: the SDK
MUST verify the exact observed spend, branch, signature, secret hash and original
contract. No local preimage, peer message or caller-provided secret may replace
that knowledge. The target-chain proof, node hints, fees and original first
funding notice MUST be independently re-reviewed by the existing SDK.

`approveStage` receives the SDK `STAGE_PARTICIPANT_REDEEM` review/context plus owned
session ID. It MUST contain only the existing secret-free assessment and
commitments. Refusal MUST prevent signing and candidate persistence.
`approveSigning` independently approves the exact owned `SIGN_HTLC_SPEND` body,
Participant plan and fee assessment. The signer MUST receive no preimage or
assembled private witness. Wallet strict signing intent MUST precede signing and
completed authenticated signature persistence MUST precede returning DER to the
SDK. No new secret-reveal permission is implied: the preimage is already public.

The wallet MUST recheck current session, negotiation predecessors, origin,
frozen funding and unchanged public knowledge before/after approval/signing and
before/after the SDK staging call. SDK proof/revision/epoch checks remain active.
Cancellation, UTC monotonicity and a single real monotonic 30-second wallet budget
apply in addition to SDK evidence expiry. Nonboolean grants MUST fail. Cold or
escaped callback handles MUST NOT stage, sign or activate recovery.

The existing journal MUST independently validate and encrypt the complete staged
candidate. Wallet and swap stores are separate: no cross-database atomicity is
claimed. Failure after a committed signature or candidate MUST retain that record;
post-persistence source failure MUST refuse the current result without erasing
it. Later delivery MUST freshly validate the original candidate and current
sources. This interface MUST NOT perform raw uploads or broadcast.

Successful results contain only `{candidate_context,txid,leg:"first",
funds_authorized:false,broadcast_authorized:false,
secret_exposure_authorized:false}`. They MUST NOT expose raw bytes or preimages,
acknowledge an outbox, release inventory, sign a receipt or report settlement.
Signed candidate history MUST survive cold reopening without ordinary authority.

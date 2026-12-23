# TASK-006 HTLC validation and signer boundaries

Requirement [REQ-005](../../input/requirements.md). Phase 4.

## Scope

- Define the two-leg HTLC agreement, funding and spend templates, role binding and timing constraints.
- Keep keys local and require exact transaction and policy checks before signing or submission.
- Retain the original transaction and separate signing, observation, redemption, refund and recovery authority.

## Validation

Exercise both chain roles, signature and script validation, mismatched transaction identities, fees, locktime boundaries and reorg evidence. Follow the [swap specification](../../specs/swap/v1/README.md) and [security policy](../security.md).

## Status

Experimental core, signer interfaces and automated tests are implemented. External signer and production approval remain separate release gates.

# TASK-014 Live two-profile Signet demo

Requirement [REQ-012](../../input/requirements.md).

## Scope

Provide the fixed test-coin demonstration using two independent wallet profiles. Cover invitation and order negotiation, READY exchange, wallet approvals, funding, redemption, refund, refresh and settlement progress. Preserve the original agreement and saved transaction when an operation resumes.

The confirmation thresholds and deadlines are defined in the [product specification](../requirements/product-spec.md#live-signet-demo). The [Signet runbook](../signet-manual-acceptance.md) describes supported acceptance procedures.

## Validation

Validate delayed Relay delivery, wallet reload and original-case recovery, large encrypted journals, transient chain read failures, and both browser participants' final native verification.

## Status

A live two-Signet test-coin exchange completed on 2026-12-21 using Chrome and Safari. Both wallets verified the same two redemptions, each with four confirmations at acceptance. The test covered one demonstration flow. Independent audit and production authorization remain open.

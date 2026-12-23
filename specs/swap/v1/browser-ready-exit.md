# Browser READY loss and exit obligations

REQ-006 / TASK-009. This regtest acceptance contract composes the existing
negotiated binding, READY, terminal controls, unfunded inventory and isolated
refund contracts. It adds no wire message, HTLC or funds permission.

A client MUST install and persist both-chain script observation before committing
its local READY. Once committed, a lost publication / ACK, missing opposite READY,
the original signed READY expiry, ABORT, ABORT_ACK or local reservation release
MUST NOT remove that observation obligation. A saved READY MUST NOT be re-signed
or republished after expiry to extend its lifetime. Missing peer READY MUST prevent
new local funding, not prevent observation of the already agreed scripts.

The actual reference fixture MUST run independent browser storage contexts through
public ORDER discovery and authenticated TAKE / ACCEPT into their original bound
swap journals. It MUST exercise both BUY / SELL and maker / taker Initiator roles.
Both Initiator READY publications MUST be dropped after the actual relay handshake
and before upstream admission; its exact unknown attempts MUST remain durable.
The Participant's READY MUST reach the Initiator through the two actual relays.

After the Initiator's exact first funding confirms, the Participant MUST discover
that HTLC through current authenticated chain data while peer_ready remains false
and without using a funding notice as activation. A second-funding attempt MUST
request no approval, raw upload or local state change. Both original observers
MUST still find the exact first output after the actual signed READY expiry and
after both parties independently commit and exchange ABORT. Expired republish
MUST fail without changing the original outbox or attempts.

A never-funded maker Participant MAY independently release only its local
reservation through the existing original warm writer / maker, signed own ABORT,
Native source, three-key proof and paired commit gates. Its peer's observed first
HTLC MUST remain in history. A funded maker Initiator MUST reject this
UnreleasedAborted route and retain its reservation. Missing second-chain outputs
in this fixture are local observations, never global absence or refund evidence.
This contract does not introduce a single-leg RefundConfirmed inventory decision.

Both actual pages MUST reload and reopen their encrypted journals into recovery
isolation. Full original private material, recovery origin, binding and outbox MUST
remain intact. Fresh-context encrypted import MUST preserve them without automatic
raw upload, new cooperation or funds authority. A cold observer MUST continue
both-chain script reads despite expired READY and ABORT.

The first-chain tip MTP MUST strictly exceed T1 before a dedicated isolated refund
can request an independent approval or secret-free signature. Staging and dispatch
MUST retain separate approvals; the exact refund candidate / encrypted attempt MUST
exist before its raw preflight or broadcast. The other party MUST NOT fund or sign.
Both cold observers MUST find the exact confirmed refund without clearing isolation,
pauses, READY history or original funding uncertainty. Refund does not settle a
trade, reveal its secret, publish a receipt or grant new inventory permission.

The evidence MUST independently compare Core's exact funding / refund txids,
inclusion blocks / heights, one-confirmation test policy and MTP maturity with
the original script observations. It MUST retain true missing-peer READY state,
increasing rounds across expiry / ABORT / cold recovery, actual drop counts,
original history / outbox and exact funds approvals / uploads. Signed fixture
events, public test keys, controlled regtest mining and HTTP loopback / WS MUST be
identified as limitations. This is not background execution, normal TLS, global
finality, external antirollback or full Phase 7–9 acceptance.

The normal HTTPS/WSS composition is additionally governed by
[browser-tls.md](browser-tls.md). It uses service-captured TLS fault proxy URLs and
independent handshake/drop counters, original READY expiry, both actors' and fresh
imports' official-service denial, and read-only import observation. HTTP-only
acceptance does not prove that composition; success TLS swap evidence does not
prove READY exit refunds. No funds or inventory authority changes.

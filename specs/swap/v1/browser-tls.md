# Browser HTTPS/WSS and unavailable official endpoints acceptance

This document defines the bounded REQ-006 / TASK-009 experimental regtest
acceptance contract. It does not change wire messages, HTLCs, signing, chain
profiles, funding permissions or independent recovery grants.

The transport, trust, and isolation requirements below apply to the current
Electrum gateways. The funded scenario sections also record the historical
Core-based acceptance matrix. Use the [current regtest suite](../../../tests/regtest/README.md)
for executable cases and keep the historical results associated with their original runner.

## Trust and transport

The acceptance runner MUST use real Chrome with `ignoreHTTPSErrors: false` and
MUST NOT supply certificate-error or SPKI bypass flags. A test CA MAY be trusted
only in a newly created private Chrome profile under the private test directory.
Existing profiles MUST NOT be reused or changed; OS and daily-browser trust MUST
remain untouched. PKI private keys and browser profiles MUST NOT be committed or
included in public evidence. The test is not a production certificate deployment.

`prepareTestChromeProfile` is a version-sensitive test adapter for Chrome's local
certificate database, not a stable product API. It stores the public CA DER and
SHA256 fingerprint with trusted CertificateMetadata in `Default/ServerCertificate`.
The exact Chrome executable digest MUST be captured. A separate real-browser test
MUST prove normal HTTPS and WSS acceptance, untrusted-CA rejection, wrong-hostname
rejection and inheritance by fresh contexts. A future Chrome database change MUST
fail the test rather than enable verification bypasses.

The format is described by Chromium's
[database source](https://chromium.googlesource.com/chromium/src/+/main/components/server_certificate_database/server_certificate_database.cc),
[metadata schema](https://chromium.googlesource.com/chromium/src/+/main/components/server_certificate_database/server_certificate_database.proto)
and [profile factory](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/net/server_certificate_database_service_factory.cc).

## Configured independent services

The downloaded static frontend MUST load through HTTPS. Two independently running
replaceable relay processes MUST be configured by WSS URL. Bitcoin Core and Bitcoin Purity
chain-access processes MUST be configured by distinct HTTPS URLs. TLS proxies MAY
terminate test TLS and forward opaque HTTP/WebSocket bytes to loopback processes;
they MUST preserve protocol bytes and Origin and MUST reject non-loopback upstreams.
Each chain-access process uses the Electrum URL and trusted regtest profile for
its chain. The browser receives only the two gateway URLs and relies on its
local wallet and verifier. Historical Core wallet funding signatures and public
swap signer keys were explicit fixture inputs for the original matrix.

Each trading and fresh import context MUST block service workers and intercept page
HTTP and WebSocket connections before upstream connection. Only the configured
static frontend / chain HTTP origins and relay WebSocket URLs MAY be allowed.
All other destinations MUST be denied. Explicit HTTP and WSS probes to
`api.purity.org`, `orders.purity.org`, `matcher.purity.org` and `swap.purity.org`
MUST be rejected by the interception policy, not merely by DNS, remote errors or
certificate failure. Record only origins / endpoint URLs / blocked hostnames and
unexpected destination counts, never request bodies, secrets or credentials.
This policy covers application page networking; it is not an OS firewall or a
claim about all Chrome background traffic.

The test MUST verify a secure page context and actual TLS issuer, subject and
protocol. Both trading contexts MUST actually use both relays and both chain
origins. Fresh import contexts MUST load the same HTTPS frontend, demonstrate the
same official-service denial and read both chains; isolated receipt operations
MUST remain denied and MUST NOT create relay connections.

## Actual flow and evidence

BUY / SELL crossed with maker / taker Initiator MUST each execute static ORDER
publication / discovery, private TAKE / ACCEPT, independently bound journals,
READY and funding notices, two Core-confirmed funding transactions and two
Core-confirmed redeem transactions. Optional receipt private proposal, independent
public consent / signatures / publication / peer reception, cold journal reopening,
fresh encrypted backup import and independent recovery review / authorization and
maker inventory resolution MUST preserve existing protocol and journal gates.

Core transaction assertions and the independent JCS / tagged-hash / BIP340 receipt
verifier MUST pass. The strict TLS evidence checker MUST reject missing recovery
contexts, missing configured services, missing official blocks, insecure endpoint
schemes, missing normal verification and unexpected destinations. All runs MUST
capture matching source / runtime artifact / actual program hashes and retain
failed or preliminary attempts separately. Public evidence MUST contain only
filtered statistics, checksums and explicit scope limits.

This success matrix does not close complete Phase 7. Refund / cancellation / fee
replacement / reorg / multi-tab / full antirollback and the final stage audit remain
separate requirements. One-confirmation regtest policies do not establish production
finality. Loopback test PKI does not establish public CA issuance, public-network
reachability, hostname provisioning or mobile background execution. Personal
operators without a domain may use user-managed trust on supported clients or
obtain a domain and publicly trusted TLS certificate; a hosted static frontend
cannot bypass browser certificate verification for arbitrary self-signed services.

## READY loss / expiry and cold refund composition

The `browser_control_live.py --ready-exit` TLS mode MUST satisfy the independent
[basic READY exit contract](browser-ready-exit.md) using configured HTTPS chain
services and WSS relays. The service runner MAY create two additional isolated
TLS endpoints terminating at its loopback `drop_publish` fixture proxies. Those
URLs MUST be captured in the fixture before Chrome starts, distinct from the two
normal relay URLs and bound by the strict TLS checker. Only the Initiator MUST
actually use both fault URLs; Participant traffic MUST use normal relays. TLS
termination and fault injection are local fixture operations, not a transport
fallback or a production relay behavior.

The service process MUST record only `drop_count` and `handshakes`, independently
of the page result. Both MUST equal two. Each Initiator READY is dropped after
WELCOME and before upstream publication, produces a durable unknown delivery,
and MUST NOT grant Participant funding permission. The original signed 60-second
READY expiry MUST really elapse; no signature / TTL renewal is allowed. ABORT and
continued observations MUST use the ordinary configured TLS services.

Both original actor contexts and fresh encrypted import contexts MUST demonstrate
normal secure page state, actual dual HTTPS origin usage and official HTTP/WSS
interception. A fresh import MUST perform a bounded read-only watcher iteration,
retain protected private history / outbox, remain isolated and create no funding
or relay action. The cold Initiator MUST stage / sign without secret / durably
attempt / send its exact refund after strict current MTP maturity and independent
approval. Both cold actors MUST continue observing that Core-confirmed refund.
A funded maker's reservation MUST remain held; an unfunded maker MAY release only
its reservation under the existing explicit proof / approval gate. This adds no
single-leg RefundConfirmed inventory authority.

This composition does not establish refund reorg, fee replacement, every recovery
path, public network TLS deployment or the complete Phase 7 gate.

## Paired refunds, inventory checkpoint and cold refund reorg

The TLS `browser_control_live.py --post-refund-reorg` composition MUST additionally
satisfy [browser-post-refund-reorg.md](browser-post-refund-reorg.md). Both actors
MUST have independent browser contexts, the same configured HTTPS frontend / two
HTTPS chain services / two WSS relays, normal isolated-profile certificate
verification and explicit official page HTTP/WSS interception. Mixed terminal
outcomes MUST remain unsupported in this mode until separately verified.

Real browser READY / funding notices / ABORT / ACK, both browser-broadcast funding
transactions and both initial browser refunds MUST retain their original approval,
secret-free signer and durable-attempt requirements. Paired current Native chain /
history review and independently approved RefundConfirmed maker inventory MUST
preserve the historical ledger / checkpoint and recovery isolation. This is paired
refund inventory, not single-leg inventory permission. The original signed
proposal / agreement MUST commit the 2000 sat fee allowance before funding; initial
refunds use 1000 sat. No agreement may be altered to raise that allowance later.

After paired inventory resolution, both actors MUST export encrypted backups and
import them into fresh isolated contexts. Imports MUST demonstrate official HTTP /
WSS interception and actual read-only usage of both HTTPS chain services. A bounded
watch iteration MUST advance while preserving original state, protected private
history, outbox and checkpoint; ordinary recovery activation MUST be rejected and
raw financial upload count MUST be zero. The exact `tls_recovery` format
`purity-browser-refund-tls-import-v1` MUST include both actors, all boolean
preservation / isolation / mutation-refusal facts and zero integer `raw_uploads`.
Missing or null TLS / recovery evidence MUST fail outer validation. No import may
create a new maker ledger, activate old actions, authorize funds or imply external
antirollback protection.

The original pages MUST then reload, reopen authentic journals and hold new
writers / watchers. The isolated controller MAY invalidate both refund tip blocks,
restart nodes without pool persistence and mine competing empty blocks. The exact
old own HTLCs and strict MTP maturity MUST be positively re-proved. Browser clients
MUST independently approve / restage / sign / durably send new 2000 sat refunds;
protective staging / dispatch MUST query only their respective own chain. Both
watchers MUST continue to the actual final double-chain tips with reorg history,
unchanged original accounting, state, private-history prefixes and outbox. This is
a new valid refund after local pool eviction, not proof of public RBF reliability.

Evidence MUST be independently compared against both Core nodes and the existing
strict refund / history / inventory / post-reorg checkers. BUY / SELL × maker /
taker Initiator MUST pass; matching input / runtime / actual-program maps and
retained failed attempts MUST be recorded. Signed negotiation bootstrap, public
fixture signers and one-confirmation regtest policies remain explicit limits.
This does not prove full live negotiation to refund, deeper funding loss,
external rollback, in-pool fee replacement, public PKI or complete Phase 7–9.

## Live order negotiation to paired refund / cold reorg

`PURITY_LIVE_NEGOTIATION=1` in the paired-refund TLS control runner MUST execute
actual static ORDER publication / discovery, private TAKE / ACCEPT over both
configured WSS relays and independently created bound swap journals. It MUST NOT
substitute manually bootstrapped journals or recreate the maker order / reservation
after transport. Existing pre-signed public fixture events / signer keys remain
explicit test inputs; this is not production UI approval or wallet key management.

Both original actor contexts MUST be independent. The resulting journal namespace,
key, signed context / original creation UTC and negotiation binding MUST be retained
through READY / funding notices, funds, ABORT / ACK, paired refunds, inventory,
fresh encrypted import and original-page cold reorg recovery. Bound contexts MUST
retain all original signed fields / terms / amounts / fees / deadlines; only the
creator's legitimate original `now_utc` may differ from preparation time, within
the existing reservation deadline. Neither source nor context may be re-created
or re-signed to extend that window.

The existing strict negotiation evidence schema MUST prove both relay deliveries,
peer intake / deduplication, original order / TAKE / ACCEPT and source IDs, initial
lack of funds / READY / secret permissions, persistent binding, actual peer READY
and each counterparty's exact Core-confirmed funding notice. The outer control
validator MUST reject missing negotiation evidence, changed source / role /
control delivery or peer funding references. It MUST first verify the bound maker
context before passing that context to inventory comparison; a different local
creation UTC is not permission to alter signed terms or weaken chain checks.

Current Native history / source / refund / inventory / import guards MUST remain
mandatory. Post-inventory cold refunds MUST reopen those same bound journals,
preserve histories / original ledger / checkpoint / quarantine and retain own-chain
staging / dispatch and independent approvals under the pre-signed fee allowance.
The standard four BUY / SELL × maker / taker Initiator actual Core / Chrome TLS
cases MUST pass with matching inputs and retained failures. Mainnet remains disabled;
this does not close fees, mixed terminal TLS, deeper reorg / external rollback,
complete product UI or the full Phase 7–9 gates.

## Mixed terminal outcomes over TLS

Both mixed directions (first redeem / second refund, or first refund / second
redeem) MUST be independently verified for BUY / SELL × maker / taker Initiator.
The `--mixed-redeem-leg` fixture MAY install an exceptional redeem after ABORT
using only its isolated nodes / public test keys. It MUST identify the controller
broadcast and MUST NOT present it as an application-approved secret reveal, a
successful atomic swap or proof against arbitrary refund races.

The ordinary TLS / actual negotiation / bound-journal / READY and funding-notice
requirements MUST remain. The browser MUST send only the allowed refund leg under
existing current chain / secret / approval / signer / durable-attempt guards. Both
Core nodes MUST independently verify the exact two final branches. Both clients
MUST reject current settlement and complete journal settlement callbacks for a
mixed pair; callback count MUST stay zero. Maker inventory attempts MUST be rejected
before ownership / approval / financial upload, retain the original signed
reservation / ledger and create no inventory checkpoint or receipt authority.

Original actor cold reopening and fresh encrypted imports MUST retain private
history, observed public knowledge, outbox, actor state and quarantine. Shared TLS
import evidence format remains `purity-browser-refund-tls-import-v1`; it describes
read-only import preservation and DOES NOT claim a refunded settlement outcome.
Its checkpoint-preservation fact MUST preserve absence of a checkpoint in mixed
cases. Fresh contexts MUST demonstrate official HTTP/WSS interception, actual
read-only HTTPS use of both chain services, advancing watch, ordinary mutation
refusal and zero raw uploads / relay sockets. Trading actors MUST use both normal
WSS relays with no certificate bypass.

Mixed TLS transcripts MUST pass the strict mixed Core / inventory checker and the
same shared TLS / import rules as paired refunds. Actual negotiation evidence MUST
bind sources, signed terms, creator UTC, READY and both peer funding notices. No
new fund / inventory / receipt / ordinary recovery authority may be introduced.
All eight actual configurations MUST retain matching inputs / runtime / program
hashes and failed attempts. Mainnet stays disabled; deeper reorg / rollback, fees,
public TLS deployment, complete UI and the full Phase 7–9 gates remain separate.

## First-funding CPFP / cancellation fee-only TLS acceptance

The `--funding-fee-dispatch-only` runner MAY enable normal TLS independently of
order transport. Fixture `tls.fee_only = true` MUST select exactly one Initiator
trading context and one fresh Initiator recovery context, with zero observed relay
sockets. Configured relay URLs are retained only as topology; no actual WSS relay
usage or negotiation delivery may be claimed. HTTPS static frontend / both chain
services, normal certificate verification, actual official page HTTP/WSS denial
and zero unexpected destinations MUST remain mandatory. Default non-fee TLS modes
MUST still require both parties and their actual relay usage.

Bitcoin Core / Bitcoin Purity crossed with maker / taker Initiator MUST each execute original
browser funding then independently staged / approved / signed / durably attempted
CPFP and conflict cancellation. Original frozen funding, change output ownership,
input isolation, current fees / package / node policy, exact destination / net
return and repeated signature / writer / preflight guards MUST remain. The
controller MAY provide Core wallet signatures and mine the already-browser-sent
cancel; it MUST NOT substitute the broadcasts. Current hot / cold Native funding
and fee histories MUST bind the actual Initiator identity, not assume Maker.

Signed agreement / authentic READY remain bootstrap inputs. No second funding,
secret reveal, completed trade, receipt, inventory release or fully negotiated
fee lifecycle is proved by this mode. CPFP admission and local conflict-cancel
confirmation do not prove public RBF reliability or irreversible finality.

The actual original funding / CPFP / CANCEL three-candidate catalogue and all
unacknowledged outbox / fee history MUST survive cold reopening without new chain
queries or grants. Fresh encrypted backup import MUST remain isolated, reject
ordinary state activation, advance a bounded read-only watch against both HTTPS
chains, preserve protected history/outbox, open no relay sockets and send zero
raw financial requests. Strict `purity-browser-fee-tls-import-v1` evidence MUST
contain only format / five true preservation-isolation-watch-mutation-refusal
facts and zero integer raw_uploads. Missing, changed or extra evidence MUST fail.

All four actual chain/Initiator-role cases MUST retain matching technical input /
runtime / actual-program maps and failed attempts. PKI / profiles / keys / private
reports stay local; only filtered aggregates and provenance may be public. Full
negotiation to fees, other fee/recovery paths, public PKI, final Phase 7–9 and
mainnet approval remain separate gates.

## Actual negotiated first-funding fees

`PURITY_LIVE_NEGOTIATION=1` with funding fee dispatch MUST require TLS and execute
actual static ORDER discovery / private TAKE and ACCEPT over both relays, existing
creators and independent bound journals. This mode MUST retain the ordinary
two-party TLS requirements, not set fee_only. Both parties MUST actually publish /
receive READY under their held writer / watch. Only Initiator may fund; its original
funding notice MUST be sent to and authenticated by Participant over both relays.
Participant MUST remain unfunded and must not reveal a secret or queue a fee action.

The strict negotiation evidence checker MAY use explicit first_funding_only mode:
Initiator notice delivery is two accepted messages but its peer notice / intake
MUST be absent; Participant notice delivery MUST be absent, its peer notice MUST
bind the actual Initiator funding txid and intake/deduplication MUST be [1,0].
Initial permission denial, signed context / original creator UTC, source IDs,
binding and both actual READY deliveries remain mandatory. Default non-fee
negotiation MUST still require both actual funding notices.

Original bound journal namespace/key/context and agreement terms MUST be reused
through funding, separately approved CPFP / CANCEL, hot/cold Native histories,
catalogue and fresh recovery. Protocol READY/notice ACKs MUST be preserved; they
are not funding/fee/settlement ACKs. Exactly the original BROADCAST_FUNDING action
MUST remain unacknowledged, and its outbox must be unchanged by fee staging/sending.
No synthetic second funding, new maker reservation or manual replacement journal
may stand in for actual source/peer delivery.

Both bound original journals MUST be exported/imported into fresh independent
contexts using the shared strict two-party TLS/import-preservation contract.
Original source/history/outbox/checkpoint absence/state/quarantine must remain,
watch must advance, ordinary activation must be refused, both HTTPS chains must
be actually used and raw uploads/relay sockets MUST be zero in fresh imports.
No inventory, new funding/fee, receipt or ordinary recovery permission is created.
Core confirmation of the browser-sent cancel, originally signed fee budgets and
all template/writer/signature/preflight guards remain mandatory. All four
chain/Initiator-role cases MUST pass with matching current input maps. Other legs,
fee/recovery scenarios, independent rollback protection, final Phase 7–9 and
mainnet approval remain separate.

## Actual negotiated second-funding fees

Explicit `--funding-fee-leg second` MUST require negotiated TLS fee dispatch and
select one BUY/SELL plus maker/taker Initiator configuration in a fresh private
Core/profile directory. Initiator MUST first freeze/queue/attempt/broadcast its
own first funding in its original bound browser journal; the controller MAY
verify and mine that exact browser-sent transaction, never replace browser funding.
Participant MUST receive the actual first notice over both relays, preserve its
READY pair and use the actual first creation height/current chain proof in every
second-funding freeze/queue/dispatch gate. No synthetic first confirmation or
manually restored journal may substitute for this sequence.

After Participant broadcasts second funding, its notice MUST be authenticated by
Initiator over both relays. Default complete negotiation proof MUST require both
actual notices/deliveries/deduplication; first_funding_only MUST NOT be selected.
Participant then separately approves/signs/attempts/sends its CPFP and conflict
cancel under the existing original-input/destination/fee/writer guards. Native
ordinary/fee history summaries MUST bind Participant, leg second and the party
opposite the signed initiator_party. First-leg validation MUST remain unchanged.

The Participant catalogue MUST retain its three own second-leg candidates and no
invented first-leg candidate. Both original journals MUST preserve their signed
source/creation time/history and original funding action through cold/isolated
imports and dual-chain read-only watch, with no raw upload or ordinary activation.
The Initiator's confirmed first HTLC remains locked after second cancellation:
its observation/refund obligation and recovery material MUST be retained. This
acceptance MUST NOT claim its refund completed, inventory released, secret
revealed or funds finally settled. Actual first confirmation and second conflict
confirmation are local one-confirmation evidence, not irreversible finality.
All four side/Initiator-role cases MUST pass; complete recovery, other fee paths,
Phase 7–9 and mainnet remain separate gates.

## Cold first refund after second funding cancellation

`--post-fee-first-refund` MUST require the explicit negotiated second-leg TLS fee
mode. After the actual second cancel confirmation, Initiator MUST release its
writer, reload the page and open the original encrypted journal in quarantine.
It MUST retain creator/source/READY/notices/frozen funding/outbox and current
recovery origin; no replacement snapshot, cleared quarantine or new trade grant
may substitute for original recovery. Participant's complete private/outbox
history MUST remain unchanged throughout this first-chain protection action.

Before first-chain MTP maturity, the refund operation MUST fail without approval,
signing, raw upload or a new refund candidate. The test controller MAY advance
isolated first-chain mining time only after this refusal; it MUST record actual
`tip MTP > signed first refund locktime`. The cold Initiator MUST independently
approve preparation and broadcast, sign without secret material, and persist the
exact candidate-bound attempt before any raw preflight/upload. Preparation and
broadcast MUST query only the first chain; background read-only watch MAY query
both. Original fee and refund ceilings MUST remain unchanged.

The controller MUST confirm the browser-broadcast refund spending the actual first
funding vout 0, RBF sequence, refund witness branch, signed timestamp locktime,
refund destination and net amount after its exact fee. A one-confirmation result
is local evidence, not irreversible finality. Cold source/private/outbox history,
new refund candidate/attempt/delivery linkage, paused isolation and no secret or
settlement/checkpoint permissions MUST be retained. Both final original journals
MUST still pass fresh encrypted imports and bounded dual-chain read-only watch.
This task MUST NOT claim inventory release, new trading permission, full storage
rollback safety or complete Phase 7–9. All four side/Initiator cases are required.

## Bounded cold first-refund replacement

`--post-fee-refund-replacement` MUST require post-fee-first-refund and all its
negotiated second-leg TLS gates. It MUST retain the original signed fee_cap 1000
and identical settlement/source parameters. This fixture starts with a separately
approved/signed/sent 500-sat emergency refund, not an increased signed budget.
Core MUST observe that exact refund branch/outpoint/destination/lock in mempool,
verify the 500-sat base fee and absence of descendants, and expose full-RBF only
as local capability evidence. It MUST NOT broadcast a replacement for the browser.

The still-isolated browser MUST use stageRefundReplacement with a new approval,
no-secret signature, current own-chain UTXO/spender/package proof, 500-sat minimum
increment and 1000-sat local/signed ceiling. Broadcast MUST use another approval
and a new exact durable candidate-bound attempt before raw preflight/send.
Both first candidate/attempt/delivery and second candidate/attempt/delivery MUST
remain; contexts/txids differ and the second predecessor MUST bind the first exact
context/txid/wtxid/raw/fee/vsize. Financial queries MUST remain first-chain only.

Core MUST verify removal of the first refund from its pool, presence and eventual
confirmation of the browser-sent 1000-sat replacement, preserving original first
funding, refund destination, timestamp lock and net amount. Ordinary nonreplacement
mode MUST retain exactly one 1000-sat candidate/attempt/delivery; replacement mode
MUST retain exactly two, two signatures and four independent approval operations.
Source/outbox/peer history, strict maturity refusal, quarantine and final isolated
imports remain mandatory. Local replacement/one-confirmation is not public RBF
reliability or irreversible finality. No custody, inventory/new-trade permission,
secret exposure or complete Phase 7–9 approval is created. Four cases are required.

## Funded same-context tab writer takeover

`--post-fee-tab-takeover` MUST require post-fee-first-refund and its negotiated
second-leg TLS gates. After actual first funding/second notice and second cancel,
Initiator's original page MUST still hold its live writer. A separate page in the
same browser context MUST open the same encrypted namespace/key and request a
writer; actual Web Locks query MUST show one held and one pending exact journal
lock, with the competing callback not entered. No source snapshot may be installed
as a replacement journal or authorize the competitor.

The original page MUST be closed without first ending its held callback. Only
then may the competitor enter. The adapter MUST authenticate the current record,
increment epoch exactly once and revision exactly once for first isolation,
derive recovery_origin from the preceding epoch/revision, preserve the full
original private history (apart from that new origin), frozen first funding and
exact outbox, and enter recovery_only before invoking the competing caller.
An ordinary commit that clears isolation MUST fail and leave record bytes/revision
unchanged. The boundary MUST upload no raw transaction or mint financial grants.

The new page MUST then reopen the original journal through the existing protected
cold-first-refund flow, retaining independent approval/signature/current-chain
checks. Original peer fee/private history and final encrypted isolated imports
remain mandatory. Four side/Initiator configurations MUST pass with actual Core
funding and refunds; synthetic storage tests cannot substitute. This is same-store
page closure/lease recovery, not external latest-state/complete storage rollback,
all effect-boundary crash recovery, inventory release or full Phase 7–9 approval.

## Actual older/current recovery package comparison

`--post-fee-restore-checkpoint` MUST require the cold first-refund replacement
flow. The actual original adapter MUST export an authenticated older package and
checkpoint before the two emergency refunds and a current package/checkpoint after
their history and confirmed replacement. Neither snapshot may be installed to
manufacture a journal. Both captures MUST preserve real original source/identity.

In a fresh independent context, import of the valid old package against the
separately captured current checkpoint MUST reject before before_commit. The
correct current package with that reference MUST then import into the same empty
destination, retaining exact private/outbox history, counter +1 and isolation.
In another fresh context, old package import without a reference MAY succeed only
in the existing unknown-freshness isolation; its old history/outbox MUST remain
and new authenticated observations MAY be added by bounded read-only watch.
Ordinary activation MUST be refused, raw uploads must remain zero, both HTTPS
chains must be used and fresh relay sockets absent. Known reference mismatch and
unknown freshness are distinct results, not proof of global latest-state.

Both final original journal imports and all signed budget/source/MTP/approval/
signature/attempt protections remain required. Four role/asset configurations MUST
pass. This does not grant inventory/new trading/mainnet, automatically authorize
restored funds or prove full-store/coordinated rollback protection or Phase7–9.

# Protected owned wallet inventory signing v1

`WalletWatchActions.signInventoryOwnership({parameters,approve})` MUST operate
only in the original active watch callback, on the maker's bound fill session
and created hot journal. Stopped/escaped callbacks, locked wallets, cold recovery,
settled/resolved journals and competing raw operations MUST fail before approval.
It MUST clone parameters and capture the approval callback before asynchronous work.

The wrapper MUST authenticate the wallet, fill parent, current maker ledger,
complete negotiation/binding and original created journal source. Exact SDK
revision, writer epoch and snapshot MUST remain current. It MUST obtain a new
SDK `withSettlementReview` using the complete recorded source/history catalogue
and Native dual-chain review. The original Native ownership primitive MUST
reconstruct the complete request; the wallet MUST NOT sign a caller-selected hash.

The request carries operation `SIGN_INVENTORY_OWNERSHIP`, session/parent/binding,
public inventory body, existing tagged context, expiry and false inventory-release
authority. Approval MUST be an independent boolean decision. Refusal returns null.
No raw spending transaction, preimage or private key may enter that request.
A single UTC/monotonic real-time 30-second scope MUST cover all work; native
expiry may shorten it. It MUST NOT renew after approval or persistence.

The existing `Purity/BrowserInventoryResolution/v1` domain is retained. The
body's `order_revision` here is the wallet ledger's append generation
(`entries.length + 1`), not the separate SDK order journal's physical revision.
A future paired checkpoint MUST obtain its own fresh predecessor/body/proof and
independent resolution approval. This history MUST NOT bypass that commit gate.

The caller MUST recheck wallet, origin, ledger and exact SDK predecessors before
and after asynchronous boundaries. Both freshly verified chain tip hashes MUST
still equal the review's bound tips after approval, after intent persistence and
after signing. SDK settlement-source checks remain mandatory after consumption.

Before invoking Native's three signatures, the wallet MUST commit an encrypted
intent with strict IndexedDB durability and exact predecessor checks. A fresh
32-byte random nonce identifies `inventory-signature/<wallet>/<session>/<nonce>`.
Intent binds session, binding, parent/order, ledger, full body and context; it
contains null signature/time. A strict completion replaces that exact intent
with signed time and verified identity plus two chain-key proof. Only completed
persistence and current-source checks permit returning the proof.

If any operation fails, the last durable record MUST remain. An unresolved intent
MUST block subsequent ownership signing before new approval; it MUST NOT be
silently removed or automatically re-signed. A post-completion source/SDK failure
may leave a signed record while refusing the current result. Wallet records and
SDK journals are different databases: no cross-database atomicity is claimed.
At most 32 records may exist per fill in this version.

`getInventorySigningHistory(session)` MUST authenticate/decrypt each exact record,
reconstruct its Native body at original issuance (retaining a valid earlier expiry),
recompute the tagged context, verify all three signatures for signed records and
recheck stored predecessors. Cold reading is allowed; it MUST NOT reactivate
recovery or turn historical proof into current authorization. Returned history
is frozen and retains six false flags: funds, broadcast, secret exposure,
recovery reactivation, inventory release and receipt authority.

This interface MUST NOT mutate the SDK journal, release reservation/inventory,
create a checkpoint, publish a receipt, broadcast or export keys. Paired wallet
ledger/checkpoint persistence, terminal UI and complete recovery remain separate
required Phase 8 deliverables.

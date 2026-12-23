# Purity Atomic Swap requirements

This document is the requirements intake for Purity Atomic Swap. The [product specification](../docs/requirements/product-spec.md) describes the corresponding product behavior. The [normative specifications](../specs/README.md) define protocol and data contracts, and the [task index](../docs/tasks/README.md) tracks the associated work.

## REQ-001 Repository and ownership

Maintain the project in the private Bitcoin Purity repository, with source code, specifications, test vectors, and development instructions under version control. Publishing the repository or distributing a release requires an explicit decision.

## REQ-002 Engineering workflow

Keep changes scoped to the project and align requirements, product behavior, interface contracts, and task traceability when behavior changes. Write tests before implementing behavior changes. Keep Codex settings project-local and keep credentials, wallet secrets, and private recovery material out of repository output.

## REQ-003 Implementation and network scope

Use a Rust sans-I/O core for protocol and transaction verification and TypeScript with Rust/WASM bindings for the browser. Keep the order, relay, and swap layers independently versioned and usable through their own interfaces. License project-owned code under MIT and track third-party notices. Support isolated regtest and specifically authorized Signet flows. Keep mainnet disabled.

## REQ-004 Orders and inventory

Support maker offers, taker requests, and maker acceptance or rejection. Support BUY and SELL, partial fills, integer amount and price calculations, maker-owned revisions and cancellation, and atomic reservation accounting. Bind each accepted fill to its negotiated terms and release or settle its reservation only on the evidence required by the protocol.

## REQ-005 HTLCs and transaction authority

Support BTC–BTC1 HTLCs with one hash commitment, explicit funding order, and a later refund locktime on the first leg. Validate identities, roles, amounts, scripts, outpoints, timing, and chain evidence before the relevant action. Keep private keys and signing local. Require approval for movement of funds. Preserve the original agreement and distinct handling of funding, redemption, refund, and recovery.

## REQ-006 Transport, infrastructure, and recovery

Support replaceable relays and chain services, with public Nostr relays as the only message transport and `wss://relay.bitcoinpurity.org` as the browser demo default, native and browser clients, signed public records, and encrypted peer messages. Browser clients accept WebSocket permessage-deflate when a relay negotiates it, so that relays which enable compression remain usable; compression gives a relay no authority. Keep read and verification functions separate from signing and broadcast authority. Preserve encrypted wallet history and portable recovery data sufficient for the supported original-case recovery paths. Recheck current observations before an action on restored state.

## REQ-007 Security and privacy

Document chainwork, reorg exposure, observation limits, timing and median-time-past, replacement, fees, chain stalls, and privacy assumptions. Separate identity, encryption, and funds keys. Apply the network and feature contracts to remote sources and peer messages. Preserve protocol evidence across failures. Keep experimental thresholds and infrastructure scoped to supported test networks.

## REQ-008 Validation and release gates

Maintain schema and vector tests with pinned BIP340 and RFC 8785 baselines, cross-language interoperability, state and fuzz tests, and two-chain funding, redemption, refund, and crash recovery checks. Cover lost READY, conflicting spends, replacement policy, refund MTP boundaries, and signer isolation. Record simulated, controlled regtest, and live public Signet outcomes distinctly. Production authorization requires completed protocol, chain, browser recovery, and signer validation, an independent external security audit, and explicit approval. Keep mainnet disabled while those conditions are open.

## REQ-009 Experimental implementation

Phase 1–9 development is authorized within the reviewed baseline and test-network scope. Implement and validate the layers, runtime, browser, and recovery incrementally. Individual test results do not complete project-wide acceptance. Public release and mainnet require separate approval.

## REQ-010 Reviewed protocol baseline

Retain the Phase 0 review decision of 2026-09-22 and the frozen draft-v3 baseline at commit `c85fd59`. Track later profile and experimental interface additions against their own specifications. Keep the approval record and current network scope in [specification status](../specs/status.json).

## REQ-011 Browser swaps on two public Signets

Support Bitcoin Core Signet and official Bitcoin Purity Signet from a browser with a local wallet, including both funding legs, redemption, refunds, and funded recovery. End users need no node or node credentials. Apply the relevant chain, transaction, HTLC, and recovery evidence requirements. Preserve the original signed transaction, evidence identity, deadline, and failure record when a still-valid case resumes from a read-only failure.

The Signet trade recovery bundle supports up to 32 MiB of plaintext, including the seed, and 4,096 journal rows. The encrypted JSON file can be larger. Check limits before writing and preserve stored records in full. New obligations (orders, takes, acceptances, controls, rejections, READY, funding signatures, funding notices, receipts and their signing intents) are refused beyond the limit. Protective and closing records (watch observations and evidence, ABORT and ACK, funding cancellation and its observations, inventory resolution, completion of reserved intents, and isolation reconciliation) are still written beyond it, so funds already at risk stay protected. Reads never fail because of the limit. The wallet reports its usage and warns at 75 % of either limit. Export beyond the limit fails with an explicit error, and only the seed backup can then be exported. Continue to read supported older backups. If a receiver’s limit is lower, use an implementation that supports the archive size. Import must verify the original records required by the format. Public broadcasts require user approval. See [TASK-013](../docs/tasks/TASK-013.md).

## REQ-012 Live Signet demo

Provide a fixed SELL demo for 0.00005 BTC1 and 7,500 BTC satoshis. One operator uses two separate browser profiles, each with its own encrypted wallet. The invitation carries the public order ID. Display current connectivity, order handling, READY, funding, redemption, refund, and progress. Keep the unlocked wallet session across demo steps and resume from the original authenticated records.

Each ORDER, TAKE, and ACCEPT approval signs and submits the corresponding original record. The demo can then exchange READY automatically after binding the acceptance and preparing local watch state. Require a wallet approval for each funding or spend action. The supported funding screen can approve signing and submission of one exact local transaction together. Show the transaction identity, chain, amount, fees, change, refund time, and service before approval. Reconcile unknown results using the saved original operation.

Apply the original contract’s thresholds to existing swaps. New demo agreements require four Bitcoin Purity and one Bitcoin Core confirmations for funding, and at least two confirmations on each chain for settlement while retaining any higher agreed threshold. The first-leg funding, second-leg funding, and reveal deadlines for a new demo are 120, 150, and 159 minutes from the signed TAKE. The Participant may prepare the Bitcoin Purity redemption using the preimage from the original matching Bitcoin Core mempool spend. Final progress requires the agreed chain evidence.

## REQ-013 Electrum chain access

Use Electrum for online observations and transaction submission in public Signet, regtest, the SDK, wallets, and recovery tools. Preserve offline interpretation of historical records. Use the preset Electrum service for each public Signet. Only the live Signet demo accepts those service reports as the basis for chain tip, transaction inclusion, confirmations, fees, and chain time under its demo trust policy. Keep local transaction validation, binding, and fresh spend and reorg checks. Apply the stronger evidence and ancestry rules specified for the protocol, SDK, regtest workbench, and recovery.

Check signed bytes, identity, amounts, fees, scripts, and policy locally before submission. Persist attempts and reconcile unknown results against the original transaction. Treat Electrum acceptance and chain confirmation separately. For regtest browser funding CPFP, require an unconfirmed original parent, confirmed original inputs spent by that parent, spendable wallet change, and a fee quote for the intended package. Bind signing and broadcast to the applicable approvals. See [TASK-015](../docs/tasks/TASK-015.md).

## REQ-014 Currency names and protocol market

Use the chain display names Bitcoin Core and Bitcoin Purity, and the currency tickers BTC and BTC1, respectively, throughout the implementation, UI, and documentation. New signed asset descriptors use `BTC1` for Bitcoin Purity, and new signed order and swap contexts use the `BTC1/BTC` market. Keep the internal chain identifiers `bitcoin` and `purity` and existing protocol field names. Recompute the affected asset IDs, context IDs, signatures, and deterministic test vectors. Preserve original historical signed evidence and its identity for interpretation under its original protocol context. Exercise the changed protocol and its interoperability in the regression suite. See [TASK-018](../docs/tasks/TASK-018.md).

## Out of scope for v1

Market orders, derivatives, margin, custody, central accounts, KYC, fiat rails, automated market making, Lightning, adaptor signatures, mobile UI, and a production web interface are outside v1. The test-network workflows make no anonymity or production availability guarantee.

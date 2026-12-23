# Browser mempool public-preimage knowledge (experimental regtest)

This local adapter MUST NOT change signed wire messages or authorize funding, signing, disclosure, broadcasting, settlement, inventory release or a trade receipt. It consumes the user's historically verified signed agreement and exact frozen funding. It is independent of [confirmed public-preimage observation](public-preimage-observation.md).

`observe_browser_mempool_preimage(context, frozen_request, actor, frozen_at_utc, hint, observed_at_utc)` MUST validate the frozen candidate and actor with the native funding validator at its original UTC. The hint MUST use the bounded strict local JSON parser (1 MiB), reject duplicate/unknown fields, JSON numbers and noncanonical integers, and require every nullable field to be present. It MUST contain exactly the documented `core_outpoint_hint` fields: source, txid, vout, tip_hash, tip_height, tip_mtp, tip_chainwork, node_version, mempool_sequence, rbf, chain_utxo, mempool_utxo, spend, funds_authorized, broadcast_authorized. Both permissions MUST be false; vout MUST be `0`, txid MUST equal the frozen candidate, node_version MUST be a positive u32 and mempool_sequence a positive u64 decimal string. RBF is `always` or `unknown`, not a guarantee.

Each non-null UTXO MUST have exactly amount_sat, script_pubkey, confirmations, coinbase. It MUST match the signed contract amount and script, be non-coinbase and have a depth within the declared tip height. A chain UTXO MUST have positive depth; concurrent chain/mempool outputs MUST agree. A spender MUST imply a null mempool UTXO and have exactly txid, wtxid, raw_hex. The raw hex is bounded to 800,000 characters. The native decoder MUST recompute canonical txid/wtxid, reject coinbase/duplicate inputs and bind the unique exact frozen outpoint. Neither the hint nor these checks prove consensus validity, mempool membership, signature validity, canonical branch, payment or confirmation.

The observer MUST inspect that input's witness for a 32-byte preimage whose SHA256 equals the agreement commitment. A valid hint without a matching preimage returns null. A malformed hint fails. Matching knowledge MUST NOT depend on the reference spending template or output destination. The fact is exactly:

```
format = purity-browser-mempool-preimage-v1
trade_id, agreement_id, accept_event_id, local_author_pubkey
leg, chain_profile, funding_txid, funding_wtxid, funding_vout
secret_hash, secret_hex, spending_txid, spending_wtxid
node_hint, observed_at_utc
mempool_admission = unverified_node_hint
funds_authorized = false
broadcast_authorized = false
secret_exposure_authorized = false
```

`node_hint` preserves the exact parsed source fields, including raw spender bytes, once. Its tip/UTXO/policy metadata remains an unverified node claim. `observed_at_utc` MUST be a canonical u64 UTC second at least frozen_at_utc. `validate_browser_mempool_preimage` MUST independently reconstruct the fact from its nested hint, frozen funding, actor and timestamp, then compare the entire value; unknown or altered fields MUST fail. It MUST NOT renew its timestamp or infer current authority from historical validation.

The reader MUST begin with its owned, fresh, proof-validated snapshot and a matching current tip, use an identity-bound bounded HTTP request, and validate the raw source through WASM. Once matching knowledge has been validated it MUST deliver the immutable fact to the durable consumer before post-read tip, freshness, UTC or cancellation checks can discard the observation. The consumer MUST atomically encrypt the first exact fact under `private_material.observed_mempool_preimage`, `runtime.public_mempool_preimage_observed=true` and the native control checkpoint, while holding current writer/revision ownership. It MUST validate the complete history before commit and complete that commit before any next application callback. Storage/ownership failures MUST fence the runtime; they MUST NOT become a successful observation or silent chain-read error.

After committing knowledge the reader MUST still check source-tip metadata, current tip, proof age, monotonic scope, UTC rewind and cancellation. A failure MUST NOT erase the committed fact or confer chain authority; the running watcher records `CHAIN_READ_FAILED` when not cancelled. If the clock rewound during the request, the fact uses the request's starting UTC as a lower-bound observation timestamp and the read still fails its UTC gate. Cancellation after commit MUST retain knowledge and prevent the next callback. Ordinary risk/funding APIs MUST continue to reject stale hints; this knowledge-only path does not relax them.

The first fact MUST remain unchanged across new hints, removal, reorg, cold reopen and source outage. Initiator knowledge MUST monotonically mark secret_exposure_possible; Participant knowledge MUST NOT invent an Initiator exposure state. Cold history MUST be revalidated before chain I/O and remain recovery-only. A conflicting confirmed secret MUST fail. Mempool knowledge MUST NOT acknowledge an outbox, settle a trade, release a reservation, grant new signing/broadcast authority or imply durable background operation. Protective redemption requires its own current target-chain proof, fee, signer, writer and explicit action authorization gates.

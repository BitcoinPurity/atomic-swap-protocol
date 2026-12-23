# Experimental protected wallet TAKE v1

`BrowserLocalWallet.createTake(session_id, profiles_json, asset_limits_json, order_json, controls_json, draft_json, options)` returns a public WalletTakeRecord or null on explicit refusal. `getTake` returns the authenticated original public record; `exportTakeEncrypted` returns only its sealed record.

## Consent and unique use

The wallet MUST load/authenticate its current root and session under the root Web Lock. A bound session, maker-fill child, existing maker ORDER marker or existing TAKE marker MUST be rejected before approval. Maker creation MUST also reject an existing TAKE marker. Each approved attempt consumes that session at the strict prepared write, including when signing/completion later fails. Refusal before prepare MUST not consume it.

Native public review MUST be reconstructed from the session's actual public keys, current supplied signed ORDER/control projection and original profile pins. Approval commits SIGN_TAKE, session_id, original order_json, complete prepared body, local expiry and funds_authorized:false. The callback MUST return a boolean; truthy non-booleans are invalid. One UTC/monotonic/real30second budget starts before lock queuing and includes approval, prepare, signature and completed persistence. Effective expiry is no later than TAKE expiry. Lock/abort, reversed clocks, elapsed budget and source changes MUST reject release.

The caller remains responsible for obtaining a current peer view. Frozen supplied controls do not establish global inventory or guarantee that a maker has not issued an unseen update. Maker acceptance is always required.

## Persistence and signature

The database is the existing `purity-local-wallet-sessions-v1`/sessions store. The slot is `take/<wallet_id>/<session_id>`; format is `purity-local-wallet-take-v1` with exact fields wallet_id, session_id, iv, ciphertext. AES-GCM AAD is the JSON array `["Purity/LocalWalletTake/v1", root_hash, wallet_id, session_id]`, where root_hash is the authenticated session's root binding. Nonce is fresh12bytes; encryption key remains nonextractable and local. The bounded plaintext body includes all public WalletTakeRecord fields plus private intent_json. Public API results MUST exclude intent_json.

A strict create-only transaction MUST commit prepared/null-take/null-intent before invoking Native signature. That transaction and the completed exact-predecessor CAS MUST verify the original session ciphertext and absence of the conflicting maker marker atomically. Native signing re-derives actual seed/session keys/contact. The signed body MUST equal the approved prepared body, and the standard private taker intent MUST be reconstructed with the session secret only for Initiator. That private intent may contain the preimage solely inside encrypted local storage; neither SignRequest nor public getters may include it.

The completed signed record MUST commit before createTake returns. Failure after prepare retires the session and may leave prepared state; it MUST NOT return a signature. This API does not queue or send a network message, so ambiguous local signing does not automatically expose a TAKE.

## Original reads and binding

Historical reads MUST authenticate AAD/root/session, exact plaintext fields, historical Native review, original signature/body equality and exact regenerated initial private intent. They MUST not re-sign or treat current order expiry as destruction of recovery material. Current sealed TAKE is re-read to reject changed sources before returning. Original root/session ciphertexts remain unchanged by TAKE creation.

When a TAKE marker exists, any wallet binding MUST reference its exact signed original ORDER/TAKE, profiles and asset limits; prepared-only state cannot bind. Both initial binding and cold existing binding replay MUST enforce this. Existing sessions without a TAKE marker keep the prior external signed-context binding interface; that does not provide global freshness or anti-rollback evidence.

The standalone approval dialog shows order/maker/local identities, exact amounts/price, observed revision, role and UTC expiry, with committed constraints available to inspect. Reject/Escape/abort closes it without approval, and expiry cannot be extended. The actual static negotiation form and sender are subsequent Phase8 work; this dialog alone is not a completed trading page.

Encrypted TAKE export alone is not a full recovery bundle; root/session/other negotiated histories and independent latestness proofs are still needed. No external anti-rollback, reservation, ACCEPT/REJECT, PRIVATE transport, broadcast, funding, inventory or secret exposure grant is produced. Mainnet stays disabled.

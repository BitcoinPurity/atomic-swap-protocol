# Experimental single-agreement wallet binding v1

REQ-006 / REQ-009 / TASK-010. Local wallet state, not a wire message or a funding
grant. A session MAY bind one complete authenticated accepted agreement. It MUST
NOT be reassigned to another agreement by any supported wallet API.

`validate_wallet_swap_binding(seed,nonce,material,profiles,context)` MUST repeat
[signer-v1](signer-v1.md) validation of both independently configured regtest profiles,
signed ORDER/TAKE/ACCEPT and asset limits, own identity/role, both own HTLC branch
keys and destinations and Initiator secret hash. binding_id is TaggedHash with tag
`Purity/LocalWalletBinding/v1` of canonical UTF-8 JSON
`{bitcoin_profile,purity_profile,signed_context}`. signed_context contains every
strict transaction Context field except now_utc. Current time MUST NOT renew or
change an existing agreement binding. Its omission does not exempt funding actions
from current UTC/deadline checks. The exact original signatures and local asset
limits are committed; this is not a digest of only an ACCEPT ID.

Public view is exactly `{format:"purity-local-wallet-binding-public-v1",binding_id,
trade_id,agreement_id,identity_pubkey,role,bitcoin_profile,purity_profile,terms,
funds_authorized:false,signing_authorized:false,broadcast_authorized:false}`.
agreement_id MUST be rederived from validated settlement terms. No private key or
preimage is output. Browser validation MUST additionally match both profile IDs to
the immutable wallet root pins and the actor's signed contact to the independently
allocated identity/HPKE/mailbox metadata. transport_hints need not be identical;
owner_pubkey/encryption_pubkey/mailbox_salt/recipient_key_id/recipient_mailbox MUST be.

The [session](session-v1.md) store/key remain unchanged. Unbound records retain their
original format. Binding uses a new exact wrapper:
`{format:"purity-local-wallet-bound-session-v1",session,binding}`. session MUST be
the complete original sealed session, preserved byte for byte as JSON field values.
binding is exactly `{format:"purity-local-wallet-agreement-v1",binding_id,iv,ciphertext}`.
ID is lowercase raw32 hex, IV raw12, ciphertext lowercase hex including GCM tag and
at most 262144 characters. Exact binding plaintext is
`{format:"purity-local-wallet-agreement-body-v1",profiles_json,context_json}`.
Each input string is bounded to 32768 characters and existing Native strict byte
limits also apply. Every signed event and original local limit MUST remain present.

AES-256-GCM uses the root unlock key and fresh IV. AAD is UTF-8 JSON.stringify of
`["Purity/LocalWalletAgreement/v1",session.wallet_id,session.root_hash,
session.session_id,binding.binding_id]`. Unknown formats/fields MUST fail safely.
Legacy consumers unable to validate the wrapper MUST reject, never extract a session
and ignore its binding. No database-version migration or new object store is needed.

`bindSession(id,profiles_json,context_json)` MUST hold the root's Web Lock, authenticate
the root/session and all Native/contact constraints, and use one strict readwrite
transaction to compare the exact original stored record and replace it with the
wrapper. An existing binding MUST be reauthenticated first; the identical digest is
idempotent and MUST return its original view without rewriting ciphertext. A different
digest MUST reject and preserve the original. Concurrent handles MUST have one winner.
There is no unbind/delete/reassign API. Closing before entry or commit MUST prevent
successful authorization; a completed write can survive later closure and be read
after reopening without granting an action.

All session get/list/export operations MUST recognize the wrapper, authenticate both
sealed parts, rederive the Native binding/contact and recheck exact stored values.
`getBinding(id)` returns a deeply frozen view or null for an authenticated unbound
session. `exportSessionEncrypted(id)` returns the entire wrapper when bound; original
root-only exports remain unchanged. Export is not import, recovery activation or a
complete trade-journal backup. Restoring an earlier entire record can erase evidence
of binding: encryption/Web Locks are not external anti-rollback/latestness proof.
Future recovery MUST retain the existing journal/source-checkpoint isolation policy.

The reference UI MAY display authenticated original trade/agreement IDs for selected
keys after cold unlock. Lock/settings/selection changes MUST clear the display and
late asynchronous reads MUST NOT overwrite another selection. Displaying a binding
MUST NOT sign, send, fund, reveal, release inventory or activate recovery. Protocol
negotiation UI MUST use this operation to bind the accepted agreement before later
signer consent. Actual signing/fee/risk approval and full trading UI remain required.
Mainnet remains disabled.

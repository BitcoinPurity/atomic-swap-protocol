# Experimental encrypted local wallet sessions v1

REQ-006 / REQ-009 / TASK-010. This local allocation format prepares keys for a
future signed agreement. It changes no wire schema and grants no trading action.
It MUST NOT be treated as an accepted order, bound trade, READY, risk approval,
signer consent, transaction queue or recovery activation.

An unlocked [wallet root](v1.md) MAY allocate Initiator or Participant sessions.
Each allocation MUST independently use browser CSPRNG for a 32-byte session nonce,
BIP340 identity scalar, raw X25519 private key and mailbox salt. Initiator additionally
MUST independently generate a 32-byte secret. Participant stores null. Identity and
HPKE keys MUST NOT be derived from the wallet seed or each other. HTLC branches use
the [signer paths](signer-v1.md). Only SHA256(secret) is given to that primitive.
`derive_wallet_encryption_public(key)` returns only raw X25519 public_key and its
existing Purity/EncryptionKey/v1 tagged key_id using the shared wire HPKE implementation.

IndexedDB purity-local-wallet-sessions-v1, version 1, store sessions, key
`wallet_id + "/" + session_id`. Exact sealed fields:
`{format:"purity-local-wallet-session-v1",wallet_id,root_hash,bitcoin_profile,
purity_profile,session_id,role,iv,ciphertext}`. root_hash is SHA256 of UTF-8 canonical
JSON of the entire authenticated sealed wallet root, not the seed. IDs, hash and
profiles are lowercase raw32 hex; IV is raw12 hex. Ciphertext includes the GCM tag
and is bounded to 4096 hexadecimal characters. Unknown fields MUST reject.

Exact plaintext:
`{format:"purity-local-wallet-session-material-v1",identity_key_hex,
encryption_key_hex,mailbox_salt,secret_hex}`. All non-null keys/secret are raw32
lowercase hex. Initiator secret_hex MUST be present; Participant MUST explicitly
commit null. Plaintext MUST be encrypted with the same user-controlled AES-256-GCM
unlock key and a fresh IV. AAD is UTF-8 JSON.stringify of
`["Purity/LocalWalletSession/v1",wallet_id,root_hash,bitcoin_profile,purity_profile,
session_id,role]`. Private session plaintext MUST NOT leave the local trusted page,
enter public settings, or appear in public methods/network/downloads.

Creation MUST hold the root's exclusive Web Lock, authenticate its unchanged sealed
record, validate native public derivation before writing and use a strict create-only
transaction. A per-root 128-record limit MUST be checked in the same write transaction
as add. Existing roots or sessions MUST NOT be overwritten/deleted on creation failure.
Close while queued MUST prevent entry and creation. Close after durable completion
can suppress the result but cannot undo a completed record; reopening/listing MUST
retain it. Creation uncertainty never authorizes a trading action.

Public get/list/export MUST hold the same root lock, reauthenticate the root,
authenticate session AAD, rederive all metadata and recheck the exact session/root
records and active key before return. Wrong owner/profile/role, closed handle,
corruption or changed ciphertext MUST fail. No caller-provided key callback or
seed/private getter is exposed. Session metadata is signer-v1 public metadata plus
a wire-compatible contact: owner_pubkey equals identity_pubkey; encryption_pubkey
is the derived raw X25519 public key; recipient_key_id is its tagged ID;
recipient_mailbox is TaggedHash(Purity/Mailbox/v1,owner32||encryption32||salt32).
mailbox_salt is public; transport_hints is an empty immutable array until enclosing
order construction. This contact is not signed mailbox registration by itself.
Public metadata and its nested values MUST be frozen; all three permissions are false.

`createSession(role)`, `getSession(session_id)`, `listSessions()` expose only this
metadata. `exportSessionEncrypted(session_id)` returns the authenticated sealed
record, not secret plaintext or unlock key. It MUST NOT be described as a complete
swap recovery package; the root, session and eventual full trade history need separate
backup. No import, rollback/latestness detection or reactivation is granted here.
The root format and existing root-only exports remain unchanged.

Accepted-agreement binding MAY atomically wrap a session while preserving its original
sealed value, using [binding-v1](binding-v1.md). Bound get/list/export MUST authenticate
the wrapper instead of ignoring binding. Creation remains create-only; this does not
allow key replacement, reassignment, deletion or unbinding.

The reference UI MUST clear public session display on lock/profile change, guard
asynchronous results by current wallet/generation/selection, show pending allocation
immediately and finish only after durable creation. Creating a second role MUST
create a distinct record. It MUST NOT silently change the role fixed by a later ORDER.
Binding and signer consent use [binding-v1](binding-v1.md) and [signing-v1](signing-v1.md).
Private messaging and actual money/recovery integration remain subsequent Phase8 tasks. Mainnet remains disabled. JS/WASM full
memory erasure and physical durability are not guaranteed.

Maker per-fill material and bounded authenticated origin use [maker-fill-v1](maker-fill-v1.md); original standalone allocation remains unchanged.

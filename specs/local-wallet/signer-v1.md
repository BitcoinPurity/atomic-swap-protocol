# Experimental local wallet signer primitives v1

REQ-006 / REQ-009 / TASK-010. Local application APIs; no change to frozen wire,
settlement or HTLC schemas. These primitives are not persistent sessions, consent,
current UTXO proof, runtime risk approval, recovery activation or broadcast authority.

All hexadecimal inputs MUST be lowercase with the specified length. Seed and
session nonce are each 32 bytes. Private material is exactly
`{format:"purity-wallet-signer-material-v1",identity_key_hex,role,secret_hash}`.
The identity scalar MUST be an independent random valid secp256k1 scalar, never
derived from the funding seed. Role is Initiator or Participant; Initiator MUST
commit a 32-byte secret hash, Participant MUST use null. This API MUST NOT accept
or need the preimage. The protected application must create and retain the actual
secret separately; a supplied hash alone does not prove secret possession.

Funding derivation remains [wallet v1](v1.md). HTLC keys use
`m/707552'/1'/1'/chunk0'/.../chunk10'/slot'`. Split the nonce bytes left to right
into 3-byte unsigned big-endian chunks; the final chunk has 2 bytes. Every component
is hardened. No nonce bits are masked. Slots 4/5 are Bitcoin Core redeem/refund, slots
6/7 Bitcoin Purity redeem/refund. Nonce uniqueness and one-trade session binding MUST be
enforced by the protected application; this pure primitive cannot establish them.

`derive_wallet_signer_public(seed,nonce,material)` returns root public metadata with
format purity-wallet-signer-public-v1, session_id, identity_pubkey, role, secret_hash
and each chain's redeem_pubkey/refund_pubkey. The three root permissions remain
false. No seed/private scalar/preimage is returned. Paths are an experimental local
namespace, not a registered BIP43 or SLIP allocation.

`sign_wallet_swap_funding(seed,nonce,material,profiles,context,request,unsigned,
max_fee,now_utc)` MUST independently parse both runtime regtest chain profiles and
the original signed agreement. Profiles are exactly `{bitcoin,purity}`. Both own
branch keys and payout/refund scripts, own signed identity and role MUST match;
Initiator's committed hash MUST match. Only the actor's funding leg is permitted.
Every input and change output MUST use the actor's chain-specific funding script.
The fee and request local cap MUST fit the independently supplied nonzero u64
max_fee. Current UTC MUST be canonical u64, no earlier than context.now_utc, and
replace that historical timestamp before READY/deadline validation. The complete
transaction MUST be reconstructed and equal the supplied unsigned transaction.

`sign_wallet_swap_spend(seed,nonce,material,profiles,context,request,unsigned,
max_fee)` MUST repeat identity/profile/both-leg ownership checks, select only the
actor's redeem or refund branch and reconstruct the complete transaction before
signing. Unknown fields including secret_hex MUST fail. Existing transaction
request amount, locktime, destination, sighash and low-S validation remain required.
Refund presigning does not prove maturity. Runtime MUST check current chain MTP,
unspent outpoints, fees, signed risk policy and durable action state before use.

SignRequest MUST NOT carry the secret; the runtime assembles the redeem witness
only at its already-authorized exposure boundary. The signer returns signatures,
not a relay message or transaction broadcast. No private material may be sent to
relays/chain services or public settings. Decoded key arrays and temporary private
hex buffers are cleared where supported; caller JS strings, all library copies and
WASM memory are not claimed fully erasable.

The reference frontend MUST additionally implement encrypted per-trade allocation,
identity/HPKE independence, secret retention, one-agreement binding, explicit user
approval, current source/fee/risk checks and cold recovery. None is inferred from
successful invocation of a pure signing primitive. Mainnet remains disabled.

## Frozen funding fee signatures

`prepare_wallet_funding_fee_signature(seed,nonce,material,profiles,context,
frozen_request,frozen_at_utc,parameters,max_fee,now_utc)` returns format
`purity-wallet-funding-fee-preflight-v1`, the complete original browser funding fee
template, and three false permission flags. `sign_wallet_funding_fee` accepts the
same arguments with `unsigned_tx_hex` inserted before max_fee, and returns format
`purity-wallet-funding-fee-signature-v1`, signatures and fee_sat. Neither API accepts
caller-supplied digests or preimages, exports keys, or broadcasts transactions.

The frozen request MUST retain exactly the existing funding request, signed
candidate `{signed_tx_hex,change_pubkey}`, funding policy and explicit first_notice
(null for the first leg, the authenticated first notice for the second). The signer
MUST reconstruct and verify the original funding and the CANCEL/CPFP template using
the existing fee builder. The funding leg MUST match the original actor role;
both runtime profiles, agreement identity, both branch keys and destinations MUST
match the local wallet. All original funding inputs and change MUST belong to the
actor's chain-specific funding key. CANCEL MUST return to that wallet's funding
script; CPFP MUST spend its verified change. Fee and fee_cap MUST both fit the
independent nonzero u64 max_fee. UTC MUST satisfy now_utc >= frozen_at_utc >=
context.now_utc. The old funding deadline MUST NOT prohibit recovery fee signing;
current termination, cancellation and chain conditions belong to the runtime gate.

The signer MUST compare the complete unsigned transaction, reconstruct every
BIP143/SIGHASH_ALL request, produce low-S signatures and run the original Native
fee finalizer before returning. Successful preflight or signing MUST NOT be treated
as user approval, a durable intent, a fresh fee quote, UTXO/package/RBF evidence,
a staged candidate, cancellation permission or inventory release. Those remain
separate protected-wallet and original SDK responsibilities. Mainnet is disabled.

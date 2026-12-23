# Owned Native inventory ownership primitives v1

`prepare_wallet_inventory_ownership(seed,nonce,material,profiles,context,ledger,
review,binding,now)` MUST validate the existing wallet signer material, complete
32-byte nonce derivation, two regtest profiles and signed agreement. The wallet
identity MUST be the original maker. Both owned refund/redeem keys and destination
scripts MUST match the original agreement for its actual Initiator/Participant
role; a taker identity MUST NOT produce maker inventory ownership evidence.

The primitive MUST reconstruct the existing Native inventory request from the
original ledger, structured review and binding. It MUST preserve the existing
`browser-maker-inventory-resolution-v1` body and
`Purity/BrowserInventoryResolution/v1` tagged hash, not introduce a parallel
signature domain or accept a caller-selected digest. The original SDK public
plan, record shape and six false authority flags are returned. No private key,
seed or preimage is included in that output.

`sign_wallet_inventory_ownership(seed,nonce,material,profiles,context,ledger,body,
now,aux)` MUST reconstruct the same request at its original issued time and
compare the complete body. An earlier SDK-clamped expiry MAY be retained; it MUST
remain after issuance and no later than the original Native expiry. Signing MUST
fail before issuance or at/after expiry. Changes to contract, ledger digest,
resolution, keys, binding or unknown/private fields MUST NOT become an arbitrary
signature request. Local inventory result/body JSON uses the existing strict
local parser (1 MiB); wire event parsing retains its existing 32 KiB bound.

Only the exact canonical body's tagged digest is signed. The output is the
existing `RecoveryKeyProof`: identity BIP340 and first/second compressed-key
low-S ECDSA signatures. Chain keys MUST be internally derived from the original
wallet nonce and correct chain/role slots. The proof MUST be self-verified against
original commitments before return. Secret buffers MUST follow existing
zeroization practices. Proof signing MUST NOT construct or broadcast transactions,
export private keys, create a checkpoint or release inventory.

These primitives validate ownership and the supplied structured request; they
DO NOT independently read chains or prove supplied history. The wallet caller
MUST first obtain the SDK's fresh source-bound Native dual-chain review, then
independently approve and strictly persist the exact signing intent. It MUST
recheck wallet, ledger, agreement and SDK predecessors before/after signatures
and before any inventory commit. A proof alone MUST NOT reactivate recovery or
release inventory. The SDK commit gate MUST obtain fresh proofs and approvals.

Wallet approval/persistence, paired checkpoint/ledger recovery and actual UI are
separate required deliverables. Public fixture reviews used to test signature
scope MUST NOT be described as real funding, settlement or inventory release.

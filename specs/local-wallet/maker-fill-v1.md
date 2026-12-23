# Experimental maker per-fill sessions v1

REQ-006 / REQ-009 / TASK-010. This extends local key allocation, not wire,
inventory or settlement rules. One ORDER may have multiple independent prospective
fills. Maker identity/contact remain stable per order; each fill MUST have a fresh
CSPRNG raw32 nonce, nonce-derived HTLC keys and (for Initiator) independent raw32
secret. Chain-specific root funding keys remain unchanged. No reservation/ACCEPT is
created here; partial-fill inventory remains the maker SDK's authority.

`createMakerFillSession(parent_session_id,{clock?,signal?}?)` MUST authenticate the
root, a non-fill unbound parent and its signed maker ORDER. Current local UTC MUST
validate ORDER signature/expiry. Clock rollback, cancellation, closure and 30-second
wall/monotonic elapsed MUST reject. Missing/prepared/expired ORDER, child-as-parent
or bound parent MUST reject. Hold the root Web Lock through all awaits; one strict
create-only transaction MUST compare exact parent/session/order records and check
the existing per-root 128-session limit. Original root/parent/order/history MUST remain.

Sealed envelope/store/role/key/AAD remain [session-v1](session-v1.md). New plaintext is
exactly `{format:"purity-local-wallet-maker-fill-material-v1",identity_key_hex,
encryption_key_hex,mailbox_salt,secret_hex,parent_session_id,order_id}`. Identity/HPKE/
salt are retained from the authenticated parent: independently random per-order keys,
never seed-derived. Secret MUST be independently fresh for Initiator, explicit null
for Participant. Parent/order IDs are raw32 lowercase hex and encrypted, not unsigned
side hints. Private/secret getters are prohibited. Unknown material versions/fields
MUST fail safely, including on older clients unable to interpret fill material.

Public output is existing native signer metadata/contact plus frozen
`maker_origin:{parent_session_id,order_id}`; all three permissions are false. All
get/list/export/bound loads MUST recognize fill material, rederive branches/hash/contact
and authenticate the parent signed ORDER. Origin traversal is bounded to one non-fill
ancestor; cycles/nested origins MUST reject. Same wallet/profile/role/identity/contact
and private identity/HPKE/salt MUST match; Initiator hash MUST differ from parent's
unused allocation hash. Missing/corrupt/mismatched origin MUST reject without rewriting
child or treating it as an independent standalone session.

`bindSession` MUST require accepted transcript ORDER ID equals authenticated origin,
and continue all native identity/both branch/destination/hash checks. The child binds
one agreement and MUST NOT create another maker ORDER or become an allocation parent.
Allocation is not maker inventory selection, reservation or TAKE acceptance.

Existing fill reads MUST validate historical parent at its original creation time,
not require ORDER unexpired forever. Expiry forbids new allocation but MUST NOT erase
binding/history/keys/refund obligations. Refund presigning still needs explicit current
approval; no MTP maturity, UTXO, fees, risk or SDK broadcast permission is inferred.
Missing history must be recovered/authenticated; no silent source bypass is added.

The reference button allocates from selected original order and switches to the new
metadata, displays authenticated original ORDER ID and disables new-order/parent
allocation actions for children. UI hints are not authority: APIs enforce those rules.
Lock/settings/selection and stale callbacks clear/guard display. No TAKE/ACCEPT,
reservation, network send, funding, inventory release or recovery activation is granted.
Complete encrypted root/parent/order/fill/history import and external latestness remain
required. Single child export is not a complete recovery package. Mainnet disabled.

# PRIVATE / HPKE v1 (draft)

PRIVATE protocol=`purity-wire`, version=`1`. Inner order/swap event MUST be fully signed. Outer author/context/created_at/expires_at MUST equal inner; nonce independent. Nested PRIVATE prohibited. Verify outer bounds/signature before decryption, then inner signature and recipient/author authorization.

Suite: RFC9180 Base, DHKEM(X25519,HKDF-SHA256)=32, HKDF-SHA256=1, ChaCha20Poly1305=3. One message per context. H is the complete outer header excluding payload/event_id/signature. M is exactly `{encryption_version:"1",kem_id:"32",kdf_id:"1",aead_id:"3",padding_mode,recipient_mailbox,recipient_key_id}`.

```
info = UTF8(JCS({domain:"Purity/Private/v1", network_context:H.network_context, ...M}))
(enc, ctx) = SetupBaseS(recipient_pubkey, info)
aad = UTF8(JCS({header:H, encryption:M, enc:lowercase_hex(enc)}))
plaintext = uint32_be(len(inner_bytes)) || inner_bytes || padding
inner_bytes = UTF8(JCS(complete_signed_inner_event))
ciphertext = ctx.Seal(aad, plaintext)
```

payload is M plus enc hex and unpadded base64url ciphertext. HPKE low-order/invalid public keys MUST fail. `none` padding has zero padding length; `bucket-1024` rounds frame length upward to a multiple of 1024 (no additional block if already aligned), with zero bytes. Both modes supported; reference default bucket-1024. Reject invalid length, nonzero padding, oversize or noncanonical inner serialization. Maximum padded frame is 17408 bytes; outer still <=32768.

Decrypting a replay can succeed. Persistent inner event IDs enforce idempotence, not HPKE. Re-encrypting the same inner event MUST NOT repeat its side effects. Recipients verify reply contact / known trade role, not just cryptographic validity. Changing mailbox/context/header/enc must fail authentication. HPKE Base plus signed inner/outer authenticates identity but gives no sender deniability and no post-compromise secrecy for recorded traffic when recipient keys leak.

Mailbox auth and padding reduce some metadata exposure, not relay visibility or network timing analysis. Secrets MUST NOT be placed in any order, swap-control or relay message.

A receiver for an existing swap MUST derive its recipient mailbox/key ID and counterparty identity from the durable signed ORDER/TAKE contact and agreement, not from relay claims or caller-supplied unsigned contact metadata. A mismatched recipient key MUST fail before messages can advance local transport progress. Re-encrypted copies MUST retain the original inner-event idempotence rules. Successful intake MUST NOT grant signing, broadcast, inventory release or recovery activation. Local relay cursors are transport metadata only; evidence MUST commit before such progress can suppress replay.

A native publisher MUST reject plaintext and verify the signed PRIVATE envelope against current wall-clock UTC before transmission. A transport ACK MUST bind the request ID and exact outer event ID and contain a boolean accepted field. A negative or malformed ACK MUST NOT acknowledge a durable inner control event. Transport acceptance MUST NOT count as peer receipt, order acceptance, settlement, or authority for a funds action. The application retains the original signed inner event across retries; freshly encrypted outer copies MAY differ while preserving inner-event idempotence.

The experimental WASM sender contract is defined in [browser-private-send.md](browser-private-send.md); its historical signed contact authentication does not override current negotiation deadlines or agreement-role checks.

# Wire v1 (draft)

## Envelope

All fields required: `protocol, protocol_version, message_type, network_context, author_pubkey, created_at, expires_at, nonce, extensions, payload, event_id, signature`. No other top-level fields.

- protocol: `purity-order`, `purity-swap`, `purity-wire`; version: string `1`.
- message_type: registered uppercase ASCII/underscore name. Domain tokens MUST NOT contain `/`.
- author_pubkey: valid BIP340 x-only point, 32 bytes lowercase hex; signature: 64 bytes hex.
- event_id, context, nonce: 32 bytes hex. Nonce MUST use CSPRNG except labeled fixtures.
- times and all protocol integers: `0|[1-9][0-9]*` strings; unsigned 64-bit maximum, unless stricter field bound. created_at < expires_at.
- Binary hex MUST be lowercase/even length. RPC display txids are decoded and reversed only when serializing transaction outpoints; tagged ID concatenations never reverse hash bytes.
- Strings preserve Unicode, no normalization. Reject lone surrogates, duplicate JSON keys, JSON numeric tokens at every depth, non-finite values and unknown fields. Boolean/null allowed only by field schema.
- Maximum JSON depth 32. Public/inner event <=16384 UTF-8 bytes; PRIVATE <=32768. Limits apply before expensive work. JCS orders properties by UTF-16 code units, not Unicode code points.

JCS property ordering MUST use raw, unescaped UTF-16 code units recursively, including objects within arrays. Arrays MUST retain element order. Sorting escaped key bytes, UTF-8 bytes or a JavaScript object before `JSON.stringify` MUST NOT be used as the canonical object serializer; numeric-string keys MUST remain lexicographically ordered ("10" before "2"). This applies to every hash specified as JCS, including local recovery/history commitments. Existing encrypted backup transport encoding is separate from these commitments and MUST remain readable; no old signed/history digest may be silently rewritten or treated as new authority.

Let B be UTF8(RFC8785-JCS(event excluding event_id/signature)); tag=`Purity/{protocol}/{protocol_version}/{message_type}`; TaggedHash(t,b)=SHA256(SHA256(UTF8(t)) || SHA256(UTF8(t)) || b).

event_id=TaggedHash(tag,B); signature=BIP340.Sign(sk,raw32(event_id)). Recompute ID before verifying. Signing hex, hashing ID again or signing B directly MUST fail. Noncanonical transport whitespace/key ordering MAY be accepted after strict parse; canonical signed value is unchanged.

## Extensions

Array of `{id,critical,data}`; id matches `[a-z][a-z0-9.-]{0,63}`, sorted ascending, unique. data uses permitted JSON types with numeric quantities as strings. Unknown critical -> reject; noncritical -> preserve signed bytes, ignore business effects. No runtime fallback from unknown versions.

## Context and profile hashes

profile_id=TaggedHash(`Purity/ChainProfile/v1`,JCS(profile)); asset_id=TaggedHash(`Purity/AssetProfile/v1`,JCS(asset)). No self-ID field. Context body is `{context_version:"1",market,base_asset_profile,quote_asset_profile,base_chain_profile,quote_chain_profile}` with IDs, ordered by market roles. network_context=TaggedHash(`Purity/NetworkContext/v1`,JCS(body)). Terms MUST derive the identical context and match all market/profile relationships.

The current market is `BTC1/BTC`, with the Bitcoin Purity base asset using ticker `BTC1` and the Bitcoin Core quote asset using ticker `BTC`. Ticker changes alter the canonical asset profile hash. The changed base asset ID and `market` value alter the network context hash. New orders MUST use the corresponding new context identity. Signed records for an existing order MUST retain the original context. Historical records signed for the legacy market `PUR/BTC` retain their original canonical bodies, hashes and signatures. A validator MUST NOT substitute the current ticker, market, or context into historical signed evidence. See the [migration analysis](../../docs/migration-report.md).

## Contact

`{owner_pubkey,encryption_pubkey,mailbox_salt,recipient_key_id,recipient_mailbox,transport_hints}`. owner equals author of ORDER/TAKE as applicable. Keys/salt are raw32 hex. key_id=TaggedHash(`Purity/EncryptionKey/v1`,X25519 pubkey); mailbox=TaggedHash(`Purity/Mailbox/v1`,owner32||X25519pub32||salt32). transport_hints is an array of URLs, sorted unique; it is a hint, never authority. A contact is signed as part of its enclosing event; mailbox registration supplies that signed evidence.

Identity and X25519 keys MUST be independent of each other and of wallet keys; random generation and encrypted persistence in v1. Maker identity per order, taker per attempt by default. Relay observes outer author and mailbox; this protocol does not claim anonymity.

## Errors

Malformed, TooLarge, UnsupportedVersion, UnknownCriticalExtension, NoncanonicalInteger, InvalidPoint, InvalidSignature, IdMismatch, WrongContext, Expired, FutureEvent. Parsing errors MUST NOT trigger signed business responses; REJECT is only for valid TAKE. Core receives time as input. Expired messages may be retained as recovery evidence but MUST NOT authorize new actions.

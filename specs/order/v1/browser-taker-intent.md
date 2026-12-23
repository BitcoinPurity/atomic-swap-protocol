# Browser taker intent and authenticated replies (experimental v1)

REQ-003 / REQ-006 / TASK-009. This local WASM/browser adapter coordinates [private negotiation](browser-private-negotiation.md) with encrypted persistence. It does not change wire v1 or the independent order library. It is not the complete Phase 7 gate, a durable publisher or a funds permission.

## Creation and private material

`create_browser_taker_intent(context_json,private_material_json,now_utc)` MUST verify the current original ORDER/TAKE and independently approved limits using the pre-agreement context. Local author MUST be the taker. Current UTC MUST precede TAKE's latest first-funding cutoff. Exact original context strings MUST be frozen before TAKE transmission.

If ORDER fixes taker as Initiator, private material MUST be exactly `{"secret_hex":"64 lowercase hexadecimal characters"}`. Secret MUST be 32 bytes and SHA256 MUST equal the signed TAKE secret hash. The application MUST obtain it from its local CSPRNG before signing TAKE. If maker is Initiator, material MUST be exactly `{}`; the Participant MUST NOT possess or store the swap secret before its public disclosure. Null, duplicate/unknown fields, malformed/wrong hashes and prematurely supplied secrets MUST be rejected.

Intent MUST NOT contain identity signing keys, X25519 keys or wallet private keys. These remain in the user-controlled signer/key store. Secret and all intent JSON MUST stay in encrypted local persistence; applications MUST NOT publish/log them or pass them to a remote signer. Temporary decoded secret bytes and browser import/plaintext byte buffers are zeroized; full erasure of immutable JS/WASM string copies cannot be guaranteed.

## Native format and replay

Format `purity-browser-taker-intent-v1` has exactly `format,order_id,take_id,taker_pubkey,context_json,private_material_json,created_at_utc,replies,conflicted`. Strings preserve original signed context and material. Maximum encoded UTF-8 size is 524288 bytes; at most 16 distinct replies. Limits MUST fail without pruning obligations. Duplicate/unknown structured fields MUST reject. Embedded JSON strings MUST independently use strict parsing.

Each reply has exactly `inner_event_id,inner_event_json,outer_event_json,received_at_utc,source`. Inner JSON MUST be the canonical verified signed ACCEPT/REJECT. The first received outer JSON MUST remain byte-identical. Source is exactly `relay_url,subscription_id,cursor`; it is transport metadata and MUST NOT establish settlement or peer authority.

Native source metadata is bounded ASCII: relay URL <=1024 bytes, nonempty authority of alphanumerics / dot / colon / hyphen / brackets, WSS or loopback-only WS (`127.0.0.1`, `localhost`, `[::1]`, optional positive u16 port), no userinfo/query/fragment/backslash. Subscription ID is printable nonempty ASCII <=64. Cursor is canonical u128 epoch and u64 sequence separated by `:`. Browser recording additionally requires the existing URL parser's exact canonical checked endpoint; metadata validation is not reachability or TLS authentication.

`validate_browser_taker_intent(intent_json,now_utc)` MUST replay creation and replies at their stored UTC, all no later than current UTC and nondecreasing. Context identity/limits/secret are independently revalidated. Every inner and outer signature, canonical inner, ID, author, network, signed recipient key/mailbox and exact inner/outer times MUST match. ACCEPT MUST pass the same signed settlement validation and reservation deadline at its recorded UTC. Replay is historical and remains readable after order/TAKE/ACCEPT expiry; it MUST NOT reauthorize new trading.

Stored inner/outer association is authenticated local evidence from the original HPKE intake, not independently re-proved decryption without the user's X25519 key. Replay verifies signatures/metadata/settlement again. It does not prove on-chain state or trustworthy relay filtering. Authenticated storage is required; raw pure-function intent JSON is never ownership or funds authority.

## Reply intake and current views

`prepare_browser_taker_reply(intent_json,outer_json,x25519_key,source_json,now_utc)` MUST perform current pinned HPKE intake before preparing any write. Only this maker's matching ACCEPT/REJECT for the frozen TAKE is permitted; unrelated traffic, wrong key, expired or invalid terms MUST reject. It returns `{intent_json,candidate,duplicate,conflicted,funds_authorized:false}`. First new reply commits exact authenticated evidence, initial receive UTC and candidate together. Re-encryption / multi-relay copies with the same inner event ID MUST return the unchanged intent and original candidate/evidence, even when caller supplies another source.

Distinct valid maker reply IDs are retained and `conflicted` MUST equal `replies.length > 1`; repeated IDs in history are invalid. This conservative rule also treats differing rejection reasons as ambiguity. No reply wins by arrival ordering. Conflict MUST prevent new TAKE/current ACCEPT preparation, without deleting first evidence or stopping observation/recovery of an already existing swap. At capacity the application MUST fail and preserve history; it MUST NOT reinterpret rejection as release of funds/inventory.

`check_browser_taker_intent_current(intent_json,now_utc)` requires no replies and current context/cutoff/secret validation. It returns pending TAKE metadata with exact original `context_json,take_json`, IDs and `action_id=take_id+":TAKE"`. It MUST NOT return private material, publish anything or grant transport/funds/secret-exposure authorization.

`check_browser_taker_reply_current(intent_json,now_utc)` requires exactly one nonconflicting ACCEPT and current ORDER/TAKE/ACCEPT/reservation validation. It returns `{candidate,conflicted:false,funds_authorized:false,secret_exposure_authorized:false}`; candidate uses the existing signed-context shape. No reply, REJECT, conflict or expired agreement MUST produce a current ACCEPT. This is a preparation view, not atomic permission to later create READY/funding; callers MUST separately bind a durable trade, install watch and recheck all current action requirements.

## Browser durable owner

`BrowserTakerIntentJournal.create(context,material,key,wasm,{clock})` MUST atomically create one fresh owner in IndexedDB `purity-taker-browser-v1`, version 1, store `intents`, key TAKE.event_id. It MUST NOT overwrite any existing key, including undefined values. Key is user-controlled 32 bytes imported as non-extractable AES-256-GCM; import copies are erased.

Sealed records have exactly `format="purity-browser-taker-journal-v1",id,revision,iv,ciphertext`; revision is canonical decimal 0..1048575, IV random 12 bytes lowercase hex, ciphertext includes a 16-byte authentication tag. AAD is UTF-8 JSON array `["Purity/BrowserTakerJournal/v1",take_id,revision]`. Entire intent, secret and original replies MUST be encrypted. Crypto occurs before the strict-durability transaction, not while an IndexedDB transaction is awaiting unrelated work.

Creation and `recordReply` MUST use the per-intent exclusive Web Lock, exact sealed predecessor CAS and current owner identity. Key presence is queried before reading its result. Signatures, metadata and semantic history MUST be revalidated even inside ciphertext. New reply/initial UTC/derived conflict MUST be committed together. Before put and after put success, current UTC, context/candidate validity, cancellation/check and exact predecessor MUST be rechecked; the frozen initial receive UTC MUST NOT change merely because time advanced. Missing/changed records, authentication errors, clock rewind, quota/abort, close and cancellation MUST fail without claiming an uncommitted result.

`recordReply(outer,key,source,{signal,check})` accepts the receiver's check callback to fence entered storage work. `BrowserPrivateReceiver.receiveOrder` MAY invoke it directly in its sink, using the raw outer and exact source; the result's `duplicate` supplies sink changed status. Entered storage MUST drain before receiver release. A durable completion followed by close/cancellation may reject the API even though the reply committed; cold recovery MUST retain that obligation and MUST NOT assume a thrown call means no write.

`read` returns `{intent_json,revision,recovery_only,funds_authorized:false}` to local code only. `pendingTake` / `currentReply` MUST require fresh sealed owner and current Native checks. They MUST reject a view whose revision was crossed by a durable reply between reading and preparation. Preparations remain data with no subsequent transport/funds permission. A future sender MUST independently re-read and atomically record its attempt before sending.

`open` is always cold history/recovery-only. It MUST NOT reactivate pending TAKE, current ACCEPT, signing, sending or reply mutation. `close` revokes this instance. Changed authenticated storage fences the former owner, including restoration of an older ciphertext. This is not persistent anti-rollback protection: a cold reader may display authentic older history. External backup import, checkpoint authority and resumed operations require separate implementation and review.

## Required verification and remaining work

Compiled WASM MUST cover all BUY/SELL × maker/taker Initiator configurations, exact frozen context, secret/hash/role checks, current vs historical deadlines, wrong keys/context/source, canonical signatures, duplicate preservation, conflicting replies and derived flags. Chrome MUST exercise actual encryption/strict CAS, competing creators, undefined existing key, current-view crossed commit, corruption/rollback/close/clock/cancellation, preserved durable-after-close history and cold refusal. Actual Rust relay reception MUST authenticate two re-encrypted copies and persist only the first inner reply through the product receiver.

Test fixture publishers are not product transport. Durable TAKE/ACCEPT attempts and ACK/unknown handling, maker/taker trade linkage, chain-proved inventory resolution, first secret exposure/full browser redemption, external encrypted recovery/checkpoints and normal HTTPS/WSS/disappearance acceptance remain separate Phase 7 requirements. None of these APIs declares a settled swap or public trade receipt.

## Durable negotiation transport extension

The local [durable negotiation transport](browser-negotiation-transport.md) contract additionally applies: encrypted plaintext may wrap the unchanged native document and append-only attempts; `read` returns a `transport` array alongside the document. Empty legacy histories remain readable; cold open remains recovery-only. The scoped publisher implements TAKE/ACCEPT attempts and ACK observations, without changing native signed history, inventory or funds permissions. Its current action gate and exact encrypted predecessor MUST be independently checked.

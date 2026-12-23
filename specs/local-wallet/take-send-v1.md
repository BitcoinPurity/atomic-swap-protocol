# Experimental protected PRIVATE TAKE sender v1

`publishTake(session_id, relay_urls, options)` uses original signed TAKE and private intent from the authenticated wallet. It requires separate SEND_TAKE approval with original TAKE/ORDER, target relays and a local expiry; refusal MUST open no socket and create no envelope/history. Bound, unsigned, expired or invalid source sessions are rejected. No ACCEPT, inventory, settlement or secret exposure grant is returned.

## Envelope and transport

After approval, Native seal_browser_order_message MUST seal the exact original TAKE once with fresh CSPRNG nonce/HPKE entropy/aux and the local identity key. The preimage is not part of TAKE; the private intent containing it never enters network or public output. That single PRIVATE event MUST be reused across the approved relay fanout. Original inner created_at/expires_at remain unchanged; retries never renew them.

`BrowserNegotiationPublisher.publishPrepared(action_id, outer_json, relay_url, options)` reuses its existing handshake, attempt/transmit/complete machinery, validating the prepared envelope against the current view without receiving a signing key. Existing publish keeps its original sealing behavior. A prepared envelope remains untrusted until Native validation; it must come from the local authorised sealer for this wallet path.

Each endpoint has an independent negotiation storage document containing the exact initial private intent and its attempts. Using separate endpoint documents allows the same PRIVATE nonce/event to be sent to more than one relay without merging source-local request history. Each endpoint uses a3second SDK budget; the overall UTC/monotonic real30second wallet approval budget starts before root-lock queuing and includes preparation/fanout. At most2–8 distinct public WSS or loopback WS URLs per operation are accepted.

Strict encrypted attempt persistence MUST complete before transmit. Immediately before transmit, root, original session ciphertext, original TAKE ciphertext and exact current transport source MUST be re-read; any change refuses PUBLISH. WELCOME must support mailbox; invalid control/request/event ACKs are rejected. Accepted/rejected ACK binds exact request and PRIVATE event. Unknown or interrupted attempts do not fabricate an ACK. Failure at later endpoints MUST preserve earlier stored accepted facts. No result means maker acceptance or trade completion.

## Persistence and retries

Storage slot: `take-transport/<wallet_id>/<session_id>/<SHA256(canonical_relay_url)>` in the existing sessions database. Envelope exact fields: format=`purity-local-wallet-take-transport-v1`, wallet_id, session_id, take_id, relay_hash, iv, ciphertext. AES-GCM AAD is JSON array `["Purity/LocalWalletTakeTransport/v1", root_hash, wallet_id, session_id, take_id, relay_hash]`. Private intent and attempts stay inside ciphertext. Strict CAS compares root-associated session, TAKE and preceding endpoint document. Maximum32 endpoint histories per TAKE and128 attempts per endpoint; a new history exceeding limits MUST fail before send, preserving old records.

A new invocation always requires fresh separate consent. Endpoints with an exact previously accepted ACK are skipped without rewriting those facts. Retry of unknown/rejected endpoints uses a fresh outer nonce/ciphertext for the same original inner event. No automatic retry occurs. The caller cannot infer no delivery from missing/unknown ACKs.

`getTakePublications` historically authenticates each endpoint document and original intent, validates every attempt/ACK at recorded times, and returns only public ciphertext metadata and statuses. It never signs or reveals private intent. It also works after order expiry; validity for a new send must be checked separately. This API is readonly history, not settlement evidence or an anti-rollback proof. Original TAKE export is not a transport-history recovery bundle.

## Static UI

The static page exposes separate private-send consent and history controls. It MUST name target maker/mailbox and relays, disclose that outer identity/mailbox/timing remain visible, and say ACK does not mean maker accepted. A historical original TAKE read MUST not falsely imply it was never sent; independent transport history must be consulted. User lock/settings/action abort may leave a retained attempted record and must direct the user to inspect history.

Maker inbox/decision/ACCEPT/REJECT, reservation and actual funds/recovery UI are subsequent required Phase8 work. Mainnet remains disabled.

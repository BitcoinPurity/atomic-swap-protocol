# Experimental browser order discovery v1

This reference regtest interface does not change wire v1 or authorize settlement. Phase8 remains incomplete.

## Native interfaces

`validate_browser_order_market(profiles_json, asset_limits_json)` MUST validate distinct Bitcoin Core/Bitcoin Purity regtest profiles, independently pinned asset/chain mappings, BTC1/BTC eight decimal profiles, canonical local limits and the exact shared NetworkContext hash before transport starts.

`project_browser_order(profiles_json, asset_limits_json, order_json, controls_json, now_utc)` MUST verify original signed ORDER and controls at their signed creation times, reject future creation times, wrong author/order/network and invalid inventory, then replay ascending revision/id through `OrderView`. Duplicate event IDs do not reset inventory. Revision gaps and predecessor mismatches MUST suppress selection. Same revision with different signed event IDs MUST suppress selection regardless of relay count. A CANCEL with missing history also suppresses selection. Current expiry is derived from UTC, independently of historical signature validation. The result includes order_id, revision, remaining/reserved/available amounts, status, selectable and `funds_authorized:false`. Controls are limited to4096, aggregate4MiB; ORDER to32768bytes. Invalid historical input MUST fail closed.

`validate_browser_order_frame(raw)` uses strict JSON parsing, rejecting duplicate keys and unknown fields. It accepts only SNAPSHOT_BEGIN/END/EVENT, live EVENT and ERROR; WELCOME continues to use the existing relay control decoder. Cursor/request/subscription semantics belong to the client state machine.

## Browser client

`BrowserOrderDiscovery(relays, profiles, limits, verifier, options)` validates before networking. `start`, `sources`, `orders`, `select` and `close` expose only read-only discovery and local selection. No wallet, keys, acceptance, inventory or chain funds capability is required or returned. No automatic connection occurs at construction. Relay endpoints MUST be2–8 distinct full public WSS URLs, or explicit loopback WS URLs, with no credentials/query/fragment.

Each connection MUST use HELLO/WELCOME then SUBSCRIBE to ORDER/ORDER_UPDATE/CANCEL. The relay atomically subscribes and returns a retained snapshot with a boundary; the client MUST NOT mark the source ready before matching SNAPSHOT_END. Snapshot cursors may arrive in event-ID order, rather than cursor order. All MUST belong to the same epoch and be at or below the boundary. Live cursors MUST exceed the boundary and increase; exact previously seen cursor/event duplicates are ignored. Historical live messages are accepted only as already-seen duplicates. Unknown subscription/request, epoch changes, malformed signatures, unsupported control, timeout or ERROR MUST close that source. Reconnection starts a fresh complete retained SUBSCRIBE snapshot; this v1 client does not resume a saved cursor or make a separate paginated FETCH request. Missing retained history remains unavailable until obtained through another source or later signed messages; it is never assumed complete.

The client merges by signed event ID, retaining separate source states. Network-context mismatches are ignored. Controls from an unrelated author MUST NOT poison another maker's order. Events are retained in bounded memory (1024 relevant events and4096 cursor records per source); exceeding a limit disables the source, never silently truncates it into a selectable view. No order-discovery history is persisted as maker inventory. `select` MUST re-project with current UTC and require at least one ready source that supplied the original ORDER. Online sources do not establish globally current state, inventory, balance, chain settlement or message completeness; maker revalidation/acceptance remains mandatory.

Retained ORDER/ORDER_UPDATE/CANCEL events MUST be authenticated at their signed `created_at`, with canonical unsigned timestamp validation and future creation rejection against the client's current UTC. An elapsed message transport TTL MUST NOT discard an authenticated cancellation tombstone or close an otherwise valid source. Current ORDER expiry and selectability remain the native projection's responsibility. This historical read rule does not relax relay publication admission, TAKE/ACCEPT deadlines or any funds-action gate.

## Static controls

The page MUST display separate source states, exact rational price and minimal-unit quantity, current revision and local status. Selection sends no TAKE. A changed revision, disabled order, expiry, all source loss, explicit stop, configuration change or page exit invalidates local selection. DOM rendering uses textContent for peer-supplied values. Expiry refresh does not replace a consensus clock or a funds-action gate. Public profile/asset JSON entry is still an expert reference setup; complete product negotiation and recovery remain Phase8 work.

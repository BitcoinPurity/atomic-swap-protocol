# Experimental owned Participant funding pre-sign gate v1

The owned `prepareFunding` Participant path MUST verify the authenticated original first-leg notice and current first-chain positive evidence before presenting `SIGN_FUNDING` approval or committing its signing intent. This supplements, and MUST NOT replace, the complete Native frozen-funding review and later SDK queue/broadcast checks.

## Evidence and thresholds

The original SDK journal MUST contain its authenticated private first notice, bound to trade/agreement, peer author and exact READY pair. The caller supplies the confirmed first-funding height. The owned adapter validates that original notice with Native at current UTC, then asks the original first-chain backend for `getConfirmedTransaction` and `scanConfirmedOutpoint` on the same verified snapshot and announced txid/vout. No raw candidate is transmitted by these reads.

The local gate requires the first contract profile, exact original outpoint, P2WSH script and signed amount; the Native verified transaction's output and the positive scan's output must agree. Coinbase, confirmed spend, different creation/block/tip/confirmations, wrong profile/output or stale/expired evidence MUST be rejected before signing approval. The consumed transaction/scan facts MUST come from the original Native-backed reader. Calling the pure comparison helper with arbitrary JSON is not a proof or authority.

Confirmation count MUST satisfy both local `min_first_confirmations` and the signed first-chain `risk.chains[].min_confirmations`. Accumulated work from the inclusion block through current tip MUST satisfy both local `min_first_chainwork_delta` and signed first-chain minimum. Local/signed limits are exact decimal integer strings; the verified transaction's accumulated work is a fixed 32-byte lowercase hex value compared as an unsigned integer. No floating point, equality shortcut or fixed six-confirmation assumption is introduced.

The exact verified first-chain tip hash/height is bound into the existing preparation/signing source guard. The guard reloads that tip around approval, strict intent persistence and signing. A tip change rejects the current preparation; before a signature/intent exists, the application may wait for another observation round and independently prepare again. After committed facts exist, those facts MUST remain and ordinary automatic re-sign MUST remain prohibited. This is not cross-chain/database atomicity: a subsequent change after signing still requires the original freeze/broadcast checks and explicit recovery.

The gate does not confer mempool/global UTXO authority; its observations remain configured confirmed-path proofs. The original Native review checks full agreed/local UTC/MTP, capabilities, input isolation, first contract, confirmation/work and refund headroom at freezing; SDK checks again before releasing signed raw. Secret exposure remains false.

## Continuous two-party sequencing

Both parties must remain in their original live writer/watch jobs. After Participant publishes its READY, its callback can receive the original first notice; a following observation round obtains the new confirmed first-chain tip. The Participant cannot reuse the previous pre-confirmation watch snapshot to freeze second funding. Closing/recreating its watcher triggers the existing recovery isolation and MUST NOT be used as a shortcut to ordinary second funding.

The first notice is only a signed frozen-candidate announcement. Second funding requires separate signing consent, strict signature persistence, complete Native freezing, independent raw-disclosure approval and original SDK QUEUE/BROADCAST approvals. The second notice likewise announces the exact second candidate; receipt does not imply confirmation, settlement or secret release.

Synthetic-chain two-wallet Chrome acceptance and two real local relays prove this adapter sequencing and schema/source checks. They do not prove real Core consensus/mempool/UTXO behavior, production chain security, actual UI, TLS/browser matrix, complete recovery/inventory/receipt or Phase8/9 approval. Mainnet remains disabled.

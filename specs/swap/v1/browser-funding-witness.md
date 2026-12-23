# Browser confirmed funding witness identity (experimental regtest)

REQ-006 / TASK-009. This local observer refinement changes no signed wire message, HTLC, frozen funding bytes, chain profile or mainnet permission.

The txid commits to non-witness funding bytes; wtxid commits to witness bytes as well ([BIP141](https://github.com/bitcoin/bips/blob/master/bip-0141.mediawiki)). Local funding signing/finalization MUST retain the v1 native P2WPKH, compressed-key, SIGHASH_ALL, low-S creation policy. A confirmed funding witness may legitimately differ from that local candidate, including a mathematically equivalent high-S ECDSA signature. Confirmation recognition MUST NOT equate witness stability with txid stability.

`observe_electrum_browser_funding` revalidates the frozen candidate, agreement, actor, profile, transaction and funding inputs. It binds the confirmed Electrum outpoint and location to the current tip, agreed amount and script. The outpoint MUST equal `(frozen.txid,0)` and MUST be non-coinbase.

The observer MUST independently verify each confirmed input's two-item native P2WPKH witness against the frozen funding's corresponding prevout, BIP143 SIGHASH_ALL digest and compressed public key. It MUST reject malformed/non-canonical DER, unsupported sighash, wrong key, invalid signature, missing witness or unsupported input shape. Normalizing S for mathematical verification MUST NOT modify the actual transaction, frozen candidate, outbox or observed wtxid. This is not a claim to validate every transaction/script in the chain.

Witness verification retains the existing native funding input bounds. The existing indexed script history quota remains applicable to script discovery.

The top-level observation `txid` / `wtxid` MUST continue to identify the original frozen candidate. A non-null `funding` object MUST additionally contain `confirmed_wtxid`, the lowercase 64-hex wtxid actually committed by its creation block. A null funding object MUST NOT invent a confirmed witness. Historical local v1 records without this field MAY be read for recovery compatibility; they MUST NOT acquire new funds/reveal/send authority. Current observations MUST always emit it. It is not added to the generic `ChainScriptMatch` discovery schema.

The indexed observation can recognize this valid confirmed funding for separately approved, fresh own-leg refund review. The review binds the original txid and outpoint, refund key, payout, amount, fee budget and current tip with `tip MTP > refund_locktime`. Changes to a confirmed witness leave the recovery, reorg, storage and approval gates intact. Pending funding dispatch still reconciles the frozen bytes under [funding](funding.md).

Confirmed HTLC spends bind both txid and wtxid to the exact Electrum-indexed transaction. Funding witness compatibility leaves this binding intact. Public-secret knowledge is governed by [public-preimage observation](public-preimage-observation.md).

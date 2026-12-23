# Protected wallet receipt UI v1

Status: regtest only; local UI subtask verified; Phase8–9 and mainnet unapproved.

The static frontend MUST expose explicit two-chain confirmation/chainwork/reorg/age/amount/UTC uncertainty and event lifetime inputs. Protocol values MUST be canonical bounded integer strings; confirmations/amount limits MUST be positive, evidence age 1..30 seconds and event lifetime 1..3600 seconds. No hidden default confirmation policy may authorize a receipt.

Receipt private signature, private transport, public signature, publication staging and public transport MUST use five separate original-wallet approvals. Each dialog MUST display the exact original signed template/event, source/proof, target relays where applicable and original nonrenewable deadline. Public dialogs MUST explain cross-chain/identity/price linkability and irreversible dissemination. No step may automatically execute the next.

The UI MUST submit operations only inside the original wallet watch callback. Input/settings editing, identity selection, wallet lock, stop or generation change MUST cancel queued requests/current approval and invalidate a displayed pair proof. Any returned result from an obsolete selection/version MUST NOT populate active identifiers. Original SDK/Native preflight, source, cryptographic and persistence gates remain authoritative.

Unknown signing/publication/transport MUST retain original records and block privileged UI actions until an explicit authenticated history read. This read may clear only a UI block proven to have no unfinished signing intent or completed signature missing its original SDK record; it MUST NOT clear recovery isolation or chain-risk pauses and MUST NOT automatically sign/send/retry. Cold watches may read history but MUST NOT reactivate identifiers as authority or enable receipt actions.

Authenticated signature/grant/attempt/outcome/claim and separate relay source records MUST be inspectable without private snapshot/keys/secret. Long record JSON SHOULD be collapsed by default. ACK is transport evidence only; current pair proof MUST keep all funds/inventory/recovery/publication permissions false. The proof is invalidated by UI context edits and does not assert future finality.

Receipt work SHOULD precede inventory terminal checkpoint because its cold recovery isolation does not grant receipt signing. Full protective recovery and independent price-index UI are separate unfinished flows.

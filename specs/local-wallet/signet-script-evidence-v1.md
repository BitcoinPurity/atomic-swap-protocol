# Experimental Signet evidence capture and offline replay

REQ-006 / REQ-009 / TASK-010. This format is used to store the historical chain certificate for a subsequent client, not for money approval or
Wallet Source Authentication. Portable recovery package execution [Wallet Capacity Cap limits](signet-watch-evidence-v1.md#portable-storage-of-bulk-evidence). This item did not materialize in writing these evidences into the wallet,
Complete connection incorporating backup or recovery source, MUST NOT completes capture success as backup.

Reader MUST retains the full checkpoint prefix of verified header certificates, including cache forrk/incremental update
Original prefix. Prove batch to be the standard JCS JSON string array, and re-load each batch to the original header certifier.
Header evidence retains a maximum of 24,000,000 ASCII characters, consistent with the original byte budget for each readout. If cumulative
Overlimit, MUST clearly marks full evidence not available, MUST NOT keeps the tail and calls it complete. Independent higher workload
Path selection MUST continues to follow the original rules and cannot choose weaker chains over supporting evidence budgets. The capture interface must be
Reject incomplete evidence not available. This tag does not mean that the wallet has saved any old prefix.

`captureHeaderEvidence(branded_snapshot,signal?,retain?)` with
`captureScriptEvidence(branded_snapshot,script_pubkey,start_height,signal?,retain?)`
MUST uses the current Branded Snapshot and all selected sources' Tip Pre/Post Review. Copy JSON, old snapshot,
Cancel, close, timeout, sampled UTC backwards or UTST rejects complete results. Scripts and unpoints are not allowed.
Distribution of chain data services. The UTC captured must be not earlier than the snapshot observation, and the MTP and fixed-age windows remain valid.
Only the original certified header batch and complete block can enter evidence. Local offline re-play must also pass.
Current interface does not have proof, does not sign and does not contain node URL/RPC.

Optional retain(canonical_evidence, signatureal) to keep local echoes. MUST only has the original evidence.
Call after replay, before final source tip review and wait for it to be completed, subject to the same cancellation/expiration range.
The callback was a certified historical fact of fixed routes, not current funding approvals. If the tip review fails, it will be a good idea to get rid of the tip.
Outer catch still UST rejects the current successful result, but retained historical evidence cannot be automatically deleted. That's good.
Save transactions/publicities that are later removed from current path. MUST NOT considers the post-reorganization reading failure as never observed
Public secrets. Client calls must be encrypted and uncompleted write-in compliance consistency check.
Revert failed/overtime cannot be swallowed or returned to the full current successful outcome.

Returns JCS Code JSON string, UTF - 8 Max. 64MiB, does not accept duplicate/additional fields or unregulated JSON aliases.
All time, height and amount of the norm decimal string. Hash/work follows 32 byte lowercase hex rule.
The exact structure of both formats is as follows, with seven Boolean fields in Automortic all of them being false:

```
Authority = {source_authenticated,funds_authorized,broadcast_authorized,
 secret_exposure_authorized,recovery_reactivated,inventory_release_authorized,receipt_authorized}
Tip = {network:"signet",chain,checkpoint_height,height,tip_hash,mtp,segment_work}
HeaderEvidence = {
 format:"purity-signet-header-evidence-v1",tip:Tip,
 observed_at_utc,max_tip_age_seconds,proof_batches:[canonical_batch_json,...],...Authority
}
ScriptEvidence = {
 format:"purity-signet-script-evidence-v1",header:HeaderEvidence,
 script_pubkey,start_height,blocks:[{height,block_hex},...],discovery,...Authority
}
```

HeaderEvidence has at least one batch, with a maximum of 20,000 batches. Native path overall height still valid 20,000
Verified block cap limits. The batch must contain the original header_hex/coinbase_hex/merkle_branch structure,
Validate PoW, difficulty/ ASERT, Signet resolution and continuity according to the original rules, not using Tip string instead of.
Every Tip field after full play is equal to the declaration. UTC must meet mtp < = observed < = mtp+age,
Page is positive. Observed+age and mtp+age u64 spills must be rejected. Fixed extires as mtp+age, not passed
Reread old evidence extended. It is not a time limit for signing approval, nor does it prove the external authenticity of the declaration of UTC.

ScriptEvidence MUST includes each continuous whole block from start_head to fixed tip, not by whether it exists
Match output to sift out the middle. Original scan MUST validates the identity and trade/wits promise, re-created
Discovery, complete with stored abstract. Discovery returns to the original read-only script found structure (with wtxid) and is now in a state of emergency.
Keep mempool_status/utxo_status for unknown and funds_authorized=false.

`inspectSignetHeaderEvidence(canonical_json,verifier)` and
`inspectSignetScriptEvidence(canonical_json,verifier)` MUST does not need a network, current Reader or
Current chain tip, replay UTC in log. MUST recreates a real Native Path/Scanner, no trust
Stored Tip, Scan Summary or Autocity. All successful/failed paths must release Native objects. Historical evidence
Replays after the original Reader closes, but cannot be translated into current chain evidence or access action privileges.

Read only the format of the inspection is the form of the "purity---signet-header-evidence-inspection- v1 and
purity-signet-script-evidence-inspection-v1. Head action returns tip, observed,
I'm sorry, but I don't think you can do this. Script inspection returns header inspection, script/ start_height,
Reborn Discovery and Autorence. Do not return full certified batch, original block or preimage.

The evidence base contains complete open blocks, which may contain publicly convertible preimage and other transaction data, and cannot be used to make a statement.
"inpection does not return preimage" wrongly considers the evidence body to be non-witness. Clients' durable storage/crossing devices
MUST encrypted as previously provided before backup, explicitly not leaving the area. No automatic upload to relay or official services.
Capture does not require or accept user private keys and does not disclose undisclosed swap secrets in advance.

The Wallet's Persistent Record of Atomics, Proof of Deweight, Full Backup/Recovery within the Wallet Capacity Capture, Missing Historical Marks and Source Authentication,
It's still necessary to follow up on it. No automatic inference of integrity when the old record lacks evidence. Inventory/receipts must also be complete
Double chain risk/separation, original agreement and ownership, stict intent/complete door prohibition. Phase8 – 9 Not completed, mainnet disabled.

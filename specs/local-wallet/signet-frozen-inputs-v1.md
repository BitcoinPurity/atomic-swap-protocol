# Signet freeze proposal source restored v1

REQ-006 / REQ-009 / TASK-010. Data used to retrieve original proposal without granting funding, signature or broadcasting authority.
Public Signet actual funds acceptance and acceptance remains delayed as requested by users.

## Internal Protracted Load

New `record/<wallet>/<SHA256(JCS([trade,leg]))>` specified payload is:

```text
{
  format: "purity-signet-wallet-frozen-record-v2",
  record: <original public SignetWalletFrozenFunding v1 digest>,
  input_source: {
    format: "purity-signet-wallet-frozen-inputs-v1",
    locators, input_policy,
    fee_sat, local_fee_cap, local_cpfp_reserve,
    first_funding_hint: null | {notice_event_id, creation_height}
  }
}
```

The public freeze summary remains original V1, chain/line protocol, database version, AES - GM key derivative and original v1 AAD unchanged.
Current achieved MUST compatibility V1 payload, not from missing data manufacturing sources. Old client cannot understand V2
MUST Failed to close. No v2 can be used as a v1 dictionary blindly. Unknown frozen load version MUST rejected.

Freezing of records, source snapshots and input appointments MUST submitted in the original strict transaction without any failure being partially written.
Service MUST Atomic inspection and wallet 4096 row/16 MiB restoration capacity budget. Don't sew history with the flashlights getting bigger.
This check does not mean that all subsequent historical writings are protected by this extension. 16 MiB export ceiling maintained.
Existing freeze record MUST retentions, etc., do not automatically upgrade v1 or overwrite v2 sources.

Localators use the same resolution as existing file formats: 1 – 32 Different atoutpoints, with each path having the highest 1024 for ancestors and 128 ancestral blocks,
Derelict u32 string and lowercase txid, unknown field rejected. Input_policy contains the original three fields, which are all norms u64.
min_input_depth must be positive u32. The fee parameter is regulation u64, which requires that the fee be consistent with the freeze template and not exceed local cap.
The CPCP reserve must not exceed the original Change. The final policy legitimacy is still being re-tested by the original Native Gate Ban.

The first leg tip was only recorded after the original risk review was successful. It only contains authenticated notifications ID and the height created at that time.
The first leg itself must not contain the hint, and the second leg must not infer height without a hint.
Scatter does not contain original, private key, chain certificate, signature approval, current risk privileges or network licensing.

## Read and secure borders

`getFrozenFundingInputs(tradeId,leg)` Allow activity/separation to resume wallet reading. No record or real v1
Source gap returns Null. V2 exists but is not sourced, illegal, future version or replacement during reading MUST refuses,
No downgrading to the Legacy gap. Returns deep frozen source, original template/wallet ID and three false permission fields.
Read before and after MUST check for consistency of original vaault and secret sources, do not request chain data, do not write records.

Bad auxiliary sources only prevent automatic proposal from being restored. If the core freeze summary and independent signed transaction remain valid, MUST NOT
So hide their signature history or the protective resilience of the original. AEAD or core version/summary failed and still has to be rejected.

## Frontend Extension

Activity wallets can reposition themselves in a visible manner, fee and input policy, clear this risk limit and pre-check selection.
The original template and first leg hint must match the current original. User MUST re-select this risk limit,
After the current positive isolation, confirmation/work, double-chain tip and independent freezing/signature approval.
Rebuild result MUST Accurately equals the original freeze template, and no other freeze transaction may occur as a result of modification fees or inputs.
Replace location file, trade or lock MUST discard this recovery selection and keep the original durable record.

Separated copy only, MUST NOT permission to obtain new signature or general funds from the restoration option.
This item is not automatically resigned, the signature results are unknown/prepared manually decided, and no appointments are released.
Not to prove external rollback or full chain history, and not to indicate that fully funded restoration with Phase8-9 completed.

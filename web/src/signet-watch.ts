import type { ChainScriptMatch } from "./chain-backend.js";
import type { SignetFundingMempoolHint } from "./signet-reader.js";
import { maxScriptRows } from "./signet-electrum.js";

type Chain = "bitcoin" | "purity";
type WatchMatch = Omit<ChainScriptMatch, "spend"> & Readonly<{wtxid?: string;
  spend: (NonNullable<ChainScriptMatch["spend"]> & Readonly<{wtxid?: string}>) | null}>;
export type SignetWatchFault = "read_failed" | "anchor_changed" | "chain_reorg" | "invalid_observation" | "history_limit" |
  "witness_mismatch" | "mempool_witness_mismatch";
export type SignetFundingMempoolEvidence = SignetFundingMempoolHint & Readonly<{wtxid: string; observed_at_utc: string}>;

export type SignetWatchObservation = Readonly<{
  tip_hash: string;
  tip_height: string;
  observed_at_utc: string;
  matches: readonly WatchMatch[];
}>;

type MatchHistory = Readonly<{
  txid: string;
  vout: string;
  creation_height: string;
  creation_block_hash: string;
  observed_tip_hash: string;
  first_spend: Readonly<{
    txid: string; block_hash: string; height: string; observed_tip_hash: string; observed_tip_height: string;
  }> | null;
}>;

type LegIdentity = Readonly<{wallet_id: string; trade_id: string; leg: "first" | "second"; chain: Chain}>;
export type SignetFundingReference =
  Readonly<{notice_event_id: string; local_wtxid?: never}> |
  Readonly<{local_wtxid: string; notice_event_id?: never}>;
type FundingWitness = Readonly<{wtxid: string; block_hash: string; height: string; tip_hash: string; tip_height: string}>;
export type SignetWatchedFunding = Readonly<{
  first_output: WatchMatch;
  first_tip_hash: string;
  first_tip_height: string;
  first_witness?: FundingWitness;
  first_witness_mismatch?: FundingWitness;
}> & SignetFundingReference;

export type SignetWatchLeg = LegIdentity & Readonly<{
  format: "purity-signet-watch-leg-v1";
  revision: string;
  latest: SignetWatchObservation | null;
  history: readonly MatchHistory[];
  funding?: SignetWatchedFunding;
  mempool?: Readonly<{first_seen: SignetFundingMempoolEvidence; first_mismatch?: SignetFundingMempoolEvidence}>;
  pause: Readonly<{reason: SignetWatchFault; detected_at_utc: string}> | null;
  outcome: "observed" | SignetWatchFault;
  checked_at_utc: string;
  funds_authorized: false;
  broadcast_authorized: false;
}>;

export type SignetWatchCycle = Readonly<{first: SignetWatchLeg; second: SignetWatchLeg}>;

export function freezeSignetWatchLeg(leg: SignetWatchLeg): SignetWatchLeg {
  if (leg.latest) {
    for (const output of leg.latest.matches) {
      if (output.spend) Object.freeze(output.spend);
      Object.freeze(output);
    }
    Object.freeze(leg.latest.matches);
    Object.freeze(leg.latest);
  }
  for (const entry of leg.history) {
    if (entry.first_spend) Object.freeze(entry.first_spend);
    Object.freeze(entry);
  }
  Object.freeze(leg.history);
  if (leg.funding) {
    if (leg.funding.first_output.spend) Object.freeze(leg.funding.first_output.spend);
    Object.freeze(leg.funding.first_output);
    if (leg.funding.first_witness) Object.freeze(leg.funding.first_witness);
    if (leg.funding.first_witness_mismatch) Object.freeze(leg.funding.first_witness_mismatch);
    Object.freeze(leg.funding);
  }
  if (leg.pause) Object.freeze(leg.pause);
  if (leg.mempool) {
    Object.freeze(leg.mempool.first_seen);
    if (leg.mempool.first_mismatch) Object.freeze(leg.mempool.first_mismatch);
    Object.freeze(leg.mempool);
  }
  return Object.freeze(leg);
}

export function advanceSignetWatchLeg(
  identity: LegIdentity, previous: SignetWatchLeg | null, observation: SignetWatchObservation | null,
  fault: SignetWatchFault | null, checked_at_utc: string,
  funding?: SignetWatchedFunding,
): SignetWatchLeg {
  if (previous && BigInt(checked_at_utc) < BigInt(previous.checked_at_utc))
    throw Error("Signet watch clock moved backwards");
  let latest = previous?.latest ?? null;
  let history = previous?.history ?? [];
  let bound = previous?.funding;
  if (observation) {
    const byPoint = new Map(observation.matches.map(output => [output.txid + ":" + output.vout, output]));
    for (const old of latest?.matches ?? []) {
      const current = byPoint.get(old.txid + ":" + old.vout);
      if (!current || current.creation_block_hash !== old.creation_block_hash ||
          (old.spend && (current.spend?.txid !== old.spend.txid || current.spend?.block_hash !== old.spend.block_hash)))
        fault = "chain_reorg";
    }
    const entries = new Map(history.map(entry => [entry.txid + ":" + entry.vout, entry]));
    for (const [point, output] of byPoint) {
      const existing = entries.get(point);
      const base = existing ?? {
        txid: output.txid, vout: output.vout, creation_height: output.creation_height,
        creation_block_hash: output.creation_block_hash, observed_tip_hash: observation.tip_hash, first_spend: null,
      };
      const {spend} = output;
      entries.set(point, spend && !base.first_spend ? {
        ...base, first_spend: {txid: spend.txid, block_hash: spend.block_hash, height: spend.height,
          observed_tip_hash: observation.tip_hash, observed_tip_height: observation.tip_height},
      } : base);
    }
    if (entries.size > maxScriptRows) fault = "history_limit";
    else {
      history = [...entries.values()];
      latest = observation;
      if (funding) {
        bound ??= funding;
        const output = funding.first_output;
        if (funding.local_wtxid && output.wtxid) {
          const evidence = {wtxid: output.wtxid, block_hash: output.creation_block_hash, height: output.creation_height,
            tip_hash: observation.tip_hash, tip_height: observation.tip_height};
          if (!bound.first_witness) bound = {...bound, first_witness: evidence};
          if (output.wtxid !== funding.local_wtxid) {
            fault = "witness_mismatch";
            if (!bound.first_witness_mismatch) bound = {...bound, first_witness_mismatch: evidence};
          }
        }
      }
    }
  }
  return freezeSignetWatchLeg({
    ...identity, format: "purity-signet-watch-leg-v1", revision: String(BigInt(previous?.revision ?? "0") + 1n),
    latest, history, ...(bound ? {funding: bound} : {}), ...(previous?.mempool ? {mempool: previous.mempool} : {}),
    pause: previous?.pause ?? (fault ? {reason: fault, detected_at_utc: checked_at_utc} : null),
    outcome: fault ?? "observed", checked_at_utc, funds_authorized: false, broadcast_authorized: false,
  });
}

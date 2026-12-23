import type {SignetIsolationLocator} from "./signet-reader.js";

export const maxSignetAncestryBlocks = 128;
export const maxSignetAncestrySpends = 1024;
export type SignetElectrumFundingPoint = Readonly<{source: "electrum"; outpoint_txid: string; outpoint_vout: string}>;
export type SignetFundingLocator = SignetIsolationLocator | SignetElectrumFundingPoint;

function fields(value: unknown, names: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join() !== names)
    throw Error("invalid Signet input locator fields");
}
export function fundingLocatorIndex(value: unknown): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,9})$/.test(value) || BigInt(value) > 0xffffffffn) throw Error("invalid Signet locator index");
  return value;
}
function txid(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw Error("invalid Signet locator txid");
  return value;
}
export function parseSignetFundingLocators(text: string): readonly SignetIsolationLocator[] {
  if (new TextEncoder().encode(text).length > 1_048_576) throw Error("Signet locator file too large");
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows) || !rows.length || rows.length > 32) throw Error("invalid Signet locator count");
  const parsed = rows.map(value => {
    fields(value, "ancestry,outpoint_txid,outpoint_vout,root_height,root_vout");
    const {ancestry} = value;
    if (!Array.isArray(ancestry) || ancestry.length > maxSignetAncestrySpends) throw Error("invalid Signet ancestry count");
    const steps = ancestry.map(step => {
      fields(step, "height,next_vout,txid");
      return Object.freeze({height: fundingLocatorIndex(step.height), txid: txid(step.txid), next_vout: fundingLocatorIndex(step.next_vout)});
    });
    if (new Set(steps.map(step => step.height)).size > maxSignetAncestryBlocks) throw Error("invalid Signet ancestry block count");
    return Object.freeze({root_height: fundingLocatorIndex(value.root_height), root_vout: fundingLocatorIndex(value.root_vout),
      outpoint_txid: txid(value.outpoint_txid), outpoint_vout: fundingLocatorIndex(value.outpoint_vout),
      ancestry: Object.freeze(steps),
    });
  });
  if (new Set(parsed.map(v => v.outpoint_txid + ":" + v.outpoint_vout)).size !== parsed.length)
    throw Error("duplicate Signet funding input");
  return Object.freeze(parsed);
}

export function parseSavedSignetFundingLocators(value: unknown): readonly SignetFundingLocator[] {
  if (!Array.isArray(value) || !value.length || value.length > 32) throw Error("invalid Signet locator count");
  if (!value.some(row => row?.source === "electrum")) return parseSignetFundingLocators(JSON.stringify(value));
  const points = value.map(row => {
    fields(row, "outpoint_txid,outpoint_vout,source");
    if (row.source !== "electrum") throw Error("invalid Signet funding source");
    return Object.freeze({source: "electrum" as const, outpoint_txid: txid(row.outpoint_txid), outpoint_vout: fundingLocatorIndex(row.outpoint_vout)});
  });
  if (new Set(points.map(point => `${point.outpoint_txid}:${point.outpoint_vout}`)).size !== points.length)
    throw Error("duplicate Signet funding input");
  return Object.freeze(points);
}

import {forkHeight} from "./public-network.js";
import type {SignetIsolationLocator} from "./signet-reader.js";

export type IsolationPoint = Readonly<{txid: string; vout: string}>;
export type PublicCoinHint = IsolationPoint & Readonly<{height: string; block_hash: string; amount_sat: string}>;
export type PublicAncestryHint = Readonly<{height: string; block_hash: string; coinbase: boolean; inputs: readonly IsolationPoint[]}>;
export type IsolationCoin = Omit<PublicCoinHint, "block_hash"> & Readonly<{locator: SignetIsolationLocator | null}>;
export type IsolationTransferRequest = Readonly<{
  inputs: readonly (IsolationPoint & Readonly<{amount: string}>)[]; fee_sat: string; minimum_output_sat: string; max_fee_sat?: string;
}>;
export type SignedIsolationTransfer = Readonly<{raw: string; txid: string; wtxid: string; vsize: string; fee_sat: string; amount_sat: string}>;

const maxInputs = 32;
const maxAncestry = 128;

export async function findIsolationLocator(
  point: IsolationPoint, height: string, oppositeHeight: string, minDepth: string, oppositeDepth: string,
  lookup: (point: IsolationPoint, childHeight?: string) => Promise<PublicAncestryHint | null>,
  verify: (path: SignetIsolationLocator) => Promise<boolean>,
): Promise<SignetIsolationLocator | null> {
  const queue = [{point, ancestry: [] as SignetIsolationLocator["ancestry"]}];
  const visited = new Set<string>();
  for (let index = 0; index < queue.length && visited.size < 96; index++) {
    const {point: current, ancestry} = queue[index];
    const key = current.txid + ":" + current.vout;
    if (visited.has(key)) continue;
    visited.add(key);
    const tx = await lookup(current, ancestry[0]?.height);
    if (!tx || Number(tx.height) <= forkHeight) continue;
    if (tx.coinbase) {
      const root = BigInt(tx.height);
      if (BigInt(height) - root + 1n < 100n || BigInt(height) - root + 1n < BigInt(minDepth) ||
          BigInt(oppositeHeight) - root + 1n < BigInt(oppositeDepth) ||
          ancestry.length > 0 && BigInt(ancestry[0].height) - root < 100n) continue;
      const locator = {root_height: tx.height, root_vout: current.vout, outpoint_txid: point.txid,
        outpoint_vout: point.vout, ancestry};
      if (await verify(locator)) return locator;
    } else if (ancestry.length < maxAncestry && queue.length < 256) {
      const steps = [{height: tx.height, txid: current.txid, next_vout: current.vout}, ...ancestry];
      for (const input of tx.inputs.slice(0, 256 - queue.length)) queue.push({point: input, ancestry: steps});
    }
  }
  return null;
}

export function extendIsolationLocator(anchor: SignetIsolationLocator, txid: string, height: string): SignetIsolationLocator {
  if (anchor.ancestry.length >= maxAncestry) throw Error("Signet isolation transfer exceeds ancestry limit");
  return {...anchor, outpoint_txid: txid, outpoint_vout: "0", ancestry: [...anchor.ancestry, {height, txid, next_vout: "0"}]};
}

type IsolationSelection =
  {kind: "funding"; locators: readonly SignetIsolationLocator[]} |
  {kind: "split"; inputs: readonly [IsolationCoin & {locator: SignetIsolationLocator}, ...IsolationCoin[]]; fee: bigint} |
  {kind: "no-anchor" | "insufficient"};

export function selectIsolationInputs(
  coins: readonly IsolationCoin[], minimum: bigint, rate: bigint, maxFee: bigint,
): IsolationSelection {
  const sorted = [...coins].sort((a, b) => {
    const difference = BigInt(b.amount_sat) - BigInt(a.amount_sat);
    if (difference !== 0n) return difference > 0n ? 1 : -1;
    return (a.txid + ":" + a.vout).localeCompare(b.txid + ":" + b.vout);
  });
  const isolated = sorted.filter((coin): coin is IsolationCoin & {locator: SignetIsolationLocator} => coin.locator !== null);
  const locators = [];
  let total = 0n;
  for (const coin of isolated.slice(0, maxInputs)) {
    total += BigInt(coin.amount_sat);
    locators.push(coin.locator);
    if (total >= minimum) return {kind: "funding", locators};
  }

  const anchor = isolated.find(coin => coin.locator.ancestry.length < maxAncestry);
  if (!anchor) return {kind: "no-anchor"};
  const inputs: [typeof anchor, ...IsolationCoin[]] = [anchor];
  total = BigInt(anchor.amount_sat);
  for (const coin of sorted.filter(coin => coin !== anchor).slice(0, maxInputs - 1)) {
    inputs.push(coin);
    total += BigInt(coin.amount_sat);
    // Maximum virtual size for one P2WPKH return output and these P2WPKH inputs.
    const fee = (42n + 69n * BigInt(inputs.length)) * rate;
    if (fee > maxFee) break;
    if (total >= minimum + fee) return {kind: "split", inputs, fee};
  }
  return {kind: "insufficient"};
}

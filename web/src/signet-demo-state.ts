import {mainnet} from "./public-network.js";

export type SignetDemo = {role: "maker" | "taker"; order: string | null};

let demoWallets = false, walletsOpened = false;

/** Demo trust applies only to wallets kept apart from the origin's ordinary wallets. */
export function useSignetDemoWallets(): void {
  if (mainnet) throw Error("The demo is unavailable on mainnet");
  if (walletsOpened && !demoWallets) throw Error("Signet demo mode must be chosen before any wallet is opened");
  demoWallets = true;
}

export function signetDemoWalletsActive(): boolean {
  return demoWallets;
}

export function signetWalletDatabase(): string {
  walletsOpened = true;
  if (mainnet) return "purity-mainnet-wallet-v1";
  return demoWallets ? "purity-signet-demo-wallet-v1" : "purity-signet-wallet-v1";
}

export function parseSignetDemo(url: URL): SignetDemo | null {
  const roles = url.searchParams.getAll("demo");
  if (roles.length !== 1 || roles[0] !== "maker" && roles[0] !== "taker") return null;
  return {role: roles[0], order: /^#order=([0-9a-f]{64})$/.exec(url.hash)?.[1] ?? null};
}

export const signetDemoOffer = {purity: "5000", bitcoin: "7500", amount: "0.00005", price: "150000000",
  fee: "500", feeCap: "1500", reserve: "1000", fundingConfirmations: {purity: "4", bitcoin: "1"},
  inputConfirmations: "2", settlementConfirmations: 2, work: "1", blocks: "6"} as const;

export const demoTakeLifetimeSeconds = 15 * 60;
export const demoFirstFundingSeconds = 120 * 60;

export function signetDemoReadyExpiry(take: {expires_at: string; payload: {constraints: {latest_first_funding_utc: string}}},
  first: string, second: string): string | null {
  return take.payload.constraints.latest_first_funding_utc === first &&
    BigInt(first) - BigInt(take.expires_at) === BigInt(demoFirstFundingSeconds - demoTakeLifetimeSeconds) &&
    BigInt(second) - BigInt(first) === 30n * 60n ? second : null;
}

export function matchesSignetDemoOrder(order: {payload?: Record<string, unknown>}): boolean {
  const payload = order.payload, price = payload?.price as {N?: unknown; D?: unknown} | undefined;
  return payload?.side === "SELL" && payload.initiator_party === "maker" && payload.amount === signetDemoOffer.purity &&
    payload.min_fill === signetDemoOffer.purity && price?.N === signetDemoOffer.price && price.D === "1";
}

export function signetDemoStage(state: {
  watch: boolean; readyPair: boolean; funding: readonly [number, number]; confirmations: readonly [number, number];
  redeemed: readonly [boolean, boolean]; settlement: boolean; expired: boolean; funded: boolean; fault: boolean;
}) {
  if (!state.watch) return "negotiate";
  if (state.fault || state.expired && state.funded && !state.redeemed.every(Boolean)) return "recovery";
  if (state.settlement) return "complete";
  if (state.redeemed.every(Boolean)) return "verify";
  if (state.expired) return "expired";
  if (!state.readyPair && !state.funded) return "ready";
  if (state.funding[0] < state.confirmations[0]) return "fund-purity";
  if (state.funding[1] < state.confirmations[1]) return "fund-bitcoin";
  return state.redeemed[1] ? "redeem-purity" : "redeem-bitcoin";
}

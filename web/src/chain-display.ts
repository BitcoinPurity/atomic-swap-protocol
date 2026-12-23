export const chainNames = {bitcoin: "Bitcoin Core", purity: "Bitcoin Purity"} as const;
export const signetChainNames = {bitcoin: chainNames.bitcoin + " Signet", purity: chainNames.purity + " Signet"} as const;

export function marketDisplayName(market: string): string {
  return market === "PUR/BTC" ? "BTC1/BTC (legacy context)" : market;
}

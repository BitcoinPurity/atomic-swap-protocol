export type PublicNetwork = "signet" | "mainnet";

const requested = new URLSearchParams(globalThis.location?.search ?? "").getAll("network");

/** Fixed when the page loads, so that no key, record or request can change networks later. */
export const publicNetwork: PublicNetwork = requested.length === 1 && requested[0] === "mainnet" ? "mainnet" : "signet";
export const mainnet = publicNetwork === "mainnet";
export const forkHeight = mainnet ? 961637 : 327022;

/** The local gateway selects the mainnet services, so mainnet names the gateway route instead of a host. */
export const PUBLIC_SIGNET_ELECTRUM = Object.freeze(mainnet ? {
  bitcoin: "gateway:mainnet-bitcoin",
  purity: "gateway:mainnet-purity",
} : {
  bitcoin: "ssl://node202.fra.mempool.space:60602",
  purity: "ssl://electrum.bitcoinpurity.org:60002",
});

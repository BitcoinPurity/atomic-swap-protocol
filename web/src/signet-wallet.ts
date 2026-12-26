import {mainnet, publicNetwork, type PublicNetwork} from "./public-network.js";
import type { NostrVerifier } from "./nostr-relay.js";
import type { BrowserSignetReader, BrowserSignetScriptDiscovery, SignetVerifier, SignetConfirmedSpendProof, SignetHistoryProof, SignetFundingIsolationReviewHandle } from "./signet-reader.js";

const chains = ["bitcoin", "purity"] as const;
type Chain = typeof chains[number];
type Pair<T> = Readonly<Record<Chain, T>>;
type WalletKey = Readonly<{
  activation_block_hash: string;
  pubkey: string;
  address: string;
  script_pubkey: string;
}>;

export type SignetWalletPublic = Pair<WalletKey> & Readonly<{
  format: "purity-signet-wallet-public-v1";
  network: PublicNetwork;
  funds_authorized: false;
  signing_authorized: false;
  broadcast_authorized: false;
}>;

export type SignetWalletObservation = Pair<BrowserSignetScriptDiscovery> & Readonly<{
  network: PublicNetwork;
  funds_authorized: false;
}>;

export type SignetSettlementReviewHandle = { [Symbol.dispose](): void; finish(now: string): string; free(): void };
export type SignetPublicReceiptSignerHandle = { [Symbol.dispose](): void; free(): void };
export type SignetReceiptSignerHandle = { [Symbol.dispose](): void; free(): void };
export type SignetInventorySignerHandle = { [Symbol.dispose](): void; free(): void };
export type SignetIsolatedSettlementHandle = SignetSettlementReviewHandle & {
  public_receipt_request?(context: string, peer: string, binding: string, nonce: string, life: string, now: string): string;
  sign_public_receipt?(request: string, now: string, aux: Uint8Array, signer: SignetPublicReceiptSignerHandle | null | undefined): string;
  receipt_proposal_request?(context: string, binding: string, nonce: string, lifetime: string, now: string): string;
  sign_receipt_proposal?(request: string, now: string, entropy: Uint8Array, signer: SignetReceiptSignerHandle | null | undefined): string;
  prepare_receipt_body?(context: string, now: string): string;
  verify_receipt_pair?(context: string, first: string, second: string, now: string): string;
  inventory_resolution_request?(context: string, ledger: string, binding: string, now: string): string;
  sign_inventory_resolution?(ledger: string, binding: string, body: string, now: string, aux: string, signer: SignetInventorySignerHandle | null | undefined): string;
  prepare_inventory_resolution?(ledger: string, record: string, binding: string, now: string): string;
};

export type SignetWalletVerifier = NostrVerifier & {
  seal_wallet_slot(key: Uint8Array, slot: string): string;
  open_wallet_slot(key: Uint8Array, name: string): string;
  BrowserSignetHeaderPath?: SignetVerifier["BrowserSignetHeaderPath"];
  inspect_electrum_script_history?: SignetVerifier["inspect_electrum_script_history"];
  mainnet_header_height?: SignetVerifier["mainnet_header_height"];
  add_mainnet_headers?: SignetVerifier["add_mainnet_headers"];
  mainnet_header_window?: SignetVerifier["mainnet_header_window"];
  BrowserSignetFundingIsolationReview?: SignetVerifier["BrowserSignetFundingIsolationReview"];
  BrowserSignetSettlementReview?: new (request: string, first: SignetConfirmedSpendProof, second: SignetConfirmedSpendProof,
    firstHistory: SignetHistoryProof, secondHistory: SignetHistoryProof, now: string) => SignetSettlementReviewHandle;
  BrowserSignetIsolatedSettlementReview?: new (settlement: SignetSettlementReviewHandle | null | undefined,
    funding: SignetFundingIsolationReviewHandle | null | undefined, now: string) => SignetIsolatedSettlementHandle;
  BrowserSignetPublicReceiptSigner?: new (context: string, wallet: string, nonce: string, seed: Uint8Array) => SignetPublicReceiptSignerHandle;
  seal_signet_public_receipt?(seed: Uint8Array, nonce: string, wallet: string, context: string, event: string, entropy: Uint8Array, now: string): string;
  inspect_signet_peer_public_receipt?(seed: Uint8Array, nonce: string, context: string, outer: string, now: string): string;
  validate_signet_receipt_pair_claim?(context: string, first: string, second: string, now: string): string;
  validate_signet_public_receipt_claim?(context: string, actor: string, event: string, now: string): string;
  BrowserSignetReceiptSigner?: new (context: string, wallet: string, nonce: string, seed: Uint8Array) => SignetReceiptSignerHandle;
  validate_signet_receipt_proposal_claim?(context: string, author: string, inner: string, now: string): string;
  inspect_signet_peer_receipt_proposal?(seed: Uint8Array, nonce: string, context: string, outer: string, now: string): string;
  BrowserSignetInventorySigner?: new (context: string, wallet: string, parent: string, fill: string, seed: Uint8Array) => SignetInventorySignerHandle;
  signet_unfunded_inventory_resolution_request?(context: string, ledger: string, binding: string, abort: string, now: string): string;
  sign_signet_unfunded_inventory_resolution?(ledger: string, binding: string, body: string, now: string, aux: string, signer: SignetInventorySignerHandle | null | undefined): string;
  prepare_signet_unfunded_inventory_resolution?(ledger: string, record: string, binding: string, now: string): string;
  derive_browser_signet_wallet_public(seed: Uint8Array): string;
  derive_signet_swap_public?(seed: Uint8Array, nonce: string): string;
  derive_signet_swap_contact?(seed: Uint8Array, nonce: string): string;
  prepare_signet_maker_order?(session: string, draft: string, nonce: string, now: string, network_context?: string): string;
  sign_signet_maker_order?(seed: Uint8Array, nonce: string, role: string, draft: string, entropy: string, now: string): string;
  verify_signet_maker_order?(seed: Uint8Array, nonce: string, role: string, draft: string, event: string, now: string): string;
  public_signet_market_profile?(): string;
  public_signet_market_profile_for_context?(network_context: string): string;
  signet_order_mailbox?(seed: Uint8Array, nonce: string, context: string, now: string): string;
  seal_signet_order_message?(seed: Uint8Array, nonce: string, context: string, inner: string, entropy: Uint8Array, now: string): string;
  open_signet_order_message?(seed: Uint8Array, nonce: string, context: string, outer: string, now: string): string;
  validate_browser_negotiation_attempt?(context: string, inner: string, outer: string, now: string): string;
  prepare_signet_take?(seed: Uint8Array, nonce: string, order: string, controls: string, draft: string, eventNonce: string, now: string): string;
  sign_signet_take?(seed: Uint8Array, nonce: string, order: string, controls: string, draft: string, entropy: string, now: string): string;
  prepare_signet_accept?(seed: Uint8Array, parent: string, nonce: string, ledger: string, take: string, draft: string, eventNonce: string, now: string): string;
  sign_signet_accept?(seed: Uint8Array, parent: string, nonce: string, ledger: string, take: string, draft: string, entropy: string, now: string): string;
  recover_signet_accept_signature?(seed: Uint8Array, parent: string, nonce: string, ledger: string, take: string, draft: string, prepared: string, event: string, adoptedAt: string): string;
  prepare_signet_order_control?(seed: Uint8Array, parent: string, ledger: string, draft: string, nonce: string, now: string): string;
  sign_signet_order_control?(seed: Uint8Array, parent: string, ledger: string, draft: string, entropy: string, now: string): string;
  recover_signet_control_signature?(seed: Uint8Array, parent: string, ledger: string, draft: string, prepared: string, event: string, adoptedAt: string): string;
  prepare_signet_reject?(seed: Uint8Array, parent: string, ledger: string, take: string, draft: string, nonce: string, now: string): string;
  sign_signet_reject?(seed: Uint8Array, parent: string, ledger: string, take: string, draft: string, entropy: string, now: string): string;
  recover_signet_reject_signature?(seed: Uint8Array, parent: string, ledger: string, take: string, draft: string, prepared: string, event: string, adoptedAt: string): string;
  prepare_browser_order_control?(ledger: string, event: string, now: string): string;
  create_browser_order_ledger?(order: string, limits: string, author: string, now: string): string;
  validate_browser_order_ledger?(ledger: string, now: string): string;
  prepare_browser_order_accept?(ledger: string, take: string, accept: string, now: string): string;
  prepare_signet_swap_control?(seed: Uint8Array, nonce: string, context: string, draft: string, eventNonce: string): string;
  sign_signet_swap_control?(seed: Uint8Array, nonce: string, context: string, draft: string, eventNonce: string, aux: Uint8Array): string;
  verify_signet_swap_control?(seed: Uint8Array, nonce: string, context: string, event: string, local: boolean): string;
  verify_signet_swap_control_ack?(seed: Uint8Array, nonce: string, context: string, abort: string, ack: string, local: boolean): string;
  seal_signet_swap_control?(seed: Uint8Array, nonce: string, context: string, event: string, entropy: Uint8Array): string;
  inspect_signet_peer_swap_control?(seed: Uint8Array, nonce: string, context: string, outer: string): string;
  verify_signet_swap_ownership?(seed: Uint8Array, nonce: string, context: string): string;
  sign_signet_local_ready?(seed: Uint8Array, nonce: string, context: string, watch: string, options: string, aux: Uint8Array): string;
  verify_signet_local_ready?(seed: Uint8Array, nonce: string, context: string, watch: string, ready: string): string;
  seal_signet_local_ready?(seed: Uint8Array, nonce: string, context: string, watch: string, ready: string, entropy: Uint8Array): string;
  open_signet_peer_ready?(seed: Uint8Array, nonce: string, context: string, watch: string, ready: string, outer: string): string;
  inspect_signet_peer_ready?(seed: Uint8Array, nonce: string, context: string, watch: string, ready: string, outer: string): string;
  inspect_signet_peer_funding_notice?(seed: Uint8Array, nonce: string, context: string, outer: string): string;
  validate_event?(raw: string, now: string): string;
  validate_relay_control?(raw: string): string;
  validate_private_mailbox_frame?(raw: string, now: string): string;
  build_signet_funding_template?(chain: string, context: string, request: string, pubkey: string): string;
  check_signet_funding_risk?(chain: string, context: string, request: string, pubkey: string, evidence: string): string;
  signet_auto_isolation_budget?(chain: string, context: string, request: string, risk?: string): string;
  sign_signet_isolation_transfer?(seed: Uint8Array, chain: string, request: string): string;
  verify_signet_isolation_transfer?(owner: string, request: string, raw: string): string;
  sign_signet_funding_template?(seed: Uint8Array, chain: string, context: string, request: string, unsigned: string): string;
  verify_signet_contract_binding?(chain: string, context: string, actor: string, binding: string, now: string): string;
  verify_signet_signed_funding?(chain: string, context: string, request: string, pubkey: string, signed: string): string;
  sign_signet_redeem?(seed: Uint8Array, nonce: string, context: string, request: string): string;
  assemble_signet_first_redeem?(seed: Uint8Array, nonce: string, context: string, request: string): string;
  assemble_signet_participant_redeem?(seed: Uint8Array, nonce: string, context: string, request: string,
    firstFunding: string, secondFunding: string, observedSpend: string): string;
  signet_funding_mempool_wtxid?(raw: string, txid: string): string;
  verify_swap_spend_signature?(context: string, request: string, unsigned: string, signature: string): string;
  prepare_signet_funding_cancel?(seed: Uint8Array, nonce: string, request: string): string;
  sign_signet_funding_cancel?(seed: Uint8Array, nonce: string, request: string, unsigned: string): string;
  verify_signet_funding_cancel?(request: string, pubkey: string, author: string, signed: string): string;
  sign_signet_refund?(seed: Uint8Array, nonce: string, context: string, request: string, signed: string, fees: string): string;
  verify_signet_refund_candidate?(chain: string, context: string, request: string, walletPubkey: string,
    funding: string, refund: string, fee: string): string;
  prepare_signet_funding_notice?(seed: Uint8Array, nonce: string, context: string, request: string, signed: string,
    lifetime: string, entropy: Uint8Array): string;
  verify_signet_local_funding_notice?(seed: Uint8Array, nonce: string, context: string, request: string, signed: string, unsigned: string, inner: string): string;
  seal_signet_local_funding_notice?(seed: Uint8Array, nonce: string, originalContext: string, request: string, entropy: Uint8Array): string;
  verify_signet_first_funding_notice?(context: string, request: string): string;
  validate_browser_funding_notice?(context: string, author: string, event: string, now: string): string;
};
type Reader = Pick<BrowserSignetReader, "getVerifiedSnapshot" | "discoverConfirmedScript"> &
  Partial<Pick<BrowserSignetReader, "getWatchSnapshot">>;

const addressPattern = mainnet ? /^bc1q[0-9a-z]{38}$/ : /^tb1q[0-9a-z]{38}$/;

function walletPublic(value: unknown): SignetWalletPublic {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join() !== "bitcoin,broadcast_authorized,format,funds_authorized,network,purity,signing_authorized")
    throw Error("invalid Signet wallet identity");
  const wallet = value as SignetWalletPublic;
  if (wallet.format !== "purity-signet-wallet-public-v1" || wallet.network !== publicNetwork ||
      wallet.funds_authorized !== false || wallet.signing_authorized !== false || wallet.broadcast_authorized !== false)
    throw Error("invalid Signet wallet identity");
  for (const chain of chains) {
    const key = wallet[chain];
    if (!key || typeof key !== "object" || Object.keys(key).sort().join() !== "activation_block_hash,address,pubkey,script_pubkey" ||
        typeof key.activation_block_hash !== "string" || !/^[0-9a-f]{64}$/.test(key.activation_block_hash) ||
        typeof key.pubkey !== "string" || !/^(02|03)[0-9a-f]{64}$/.test(key.pubkey) ||
        typeof key.address !== "string" || !addressPattern.test(key.address) ||
        typeof key.script_pubkey !== "string" || !/^0014[0-9a-f]{40}$/.test(key.script_pubkey))
      throw Error("invalid Signet wallet chain identity");
  }
  if (wallet.bitcoin.activation_block_hash === wallet.purity.activation_block_hash ||
      wallet.bitcoin.pubkey === wallet.purity.pubkey || wallet.bitcoin.script_pubkey === wallet.purity.script_pubkey)
    throw Error("duplicate Signet wallet identity");
  return Object.freeze({
    ...wallet, bitcoin: Object.freeze({...wallet.bitcoin}), purity: Object.freeze({...wallet.purity}),
  });
}

export function deriveSignetWalletPublic(seed: Uint8Array, wasm: SignetWalletVerifier): SignetWalletPublic {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw Error("invalid Signet wallet seed");
  const local = new Uint8Array(seed);
  try {
    return walletPublic(JSON.parse(wasm.derive_browser_signet_wallet_public(local)));
  } finally {
    local.fill(0);
  }
}

export async function observeSignetWallet(
  wallet: SignetWalletPublic, readers: Pair<Reader>, startHeights: Pair<string>, signal?: AbortSignal,
): Promise<SignetWalletObservation> {
  const keys = walletPublic(wallet);
  const starts = {bitcoin: startHeights.bitcoin, purity: startHeights.purity};
  for (const chain of chains) {
    if (typeof starts[chain] !== "string" || !/^[1-9][0-9]{0,9}$/.test(starts[chain]) ||
        Number(starts[chain]) > 0xffffffff)
      throw Error("invalid Signet wallet scan height");
  }

  const controller = new AbortController();
  const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  async function both<T>(phase: string, read: (chain: Chain) => Promise<T>): Promise<Pair<T>> {
    if (stop.aborted) throw Error("Signet wallet observation cancelled");
    const jobs = chains.map(async chain => {
      try {
        return await read(chain);
      } catch (error) {
        if (stop.aborted) throw error;
        const reasons: string[] = [];
        let cause: unknown = error;
        for (let depth = 0; depth < 4 && cause !== undefined; depth++) {
          reasons.push(cause instanceof Error ? cause.message : String(cause));
          cause = cause instanceof Error ? cause.cause : undefined;
        }
        const name = chain === "bitcoin" ? "Bitcoin Core" : "Bitcoin Purity";
        throw Error(`${name} Signet ${phase} failed (${reasons.join(" / ")})`, {cause: error});
      }
    });
    try {
      const [bitcoin, purity] = await Promise.all(jobs);
      if (stop.aborted) throw Error("Signet wallet observation cancelled");
      return {bitcoin, purity};
    } catch (error) {
      controller.abort();
      await Promise.allSettled(jobs);
      throw error;
    }
  }

  const snapshots = await both("chain tip read", async chain => {
    const reader = readers[chain];
    const snapshot = await (reader.getWatchSnapshot ? reader.getWatchSnapshot(starts[chain], stop) : reader.getVerifiedSnapshot(stop));
    if (snapshot.chain !== chain || snapshot.network !== publicNetwork || snapshot.funds_authorized !== false ||
        snapshot.activation_block_hash !== keys[chain].activation_block_hash)
      throw Error("Signet wallet chain identity mismatch");
    return snapshot;
  });
  const observations = await both("script history read", async chain => {
    const snapshot = snapshots[chain], script = keys[chain].script_pubkey;
    const found = await readers[chain].discoverConfirmedScript(snapshot, script, starts[chain], stop);
    if (found.chain !== chain || found.network !== publicNetwork ||
        found.tip_hash !== snapshot.tip_hash || found.tip_height !== snapshot.height ||
        found.script_pubkey !== script || found.start_height !== starts[chain] ||
        found.funds_authorized !== false || found.utxo_status !== "unknown" || found.mempool_status !== "unknown" ||
        !Array.isArray(found.matches) || found.matches.some(match => match.script_pubkey !== script))
      throw Error("Signet wallet observation binding mismatch");
    return found;
  });
  return Object.freeze({network: publicNetwork, ...observations, funds_authorized: false});
}

import { BrowserSwapJournal, type BrowserSwapSnapshot } from './journal.js';
import type { EmergencyRefundVerifier } from './emergency-refund.js';
export type NegotiatedSwapVerifier = EmergencyRefundVerifier & {
  prepare_browser_negotiated_swap(kind: string, source: string, action: string, material: string, now: string): string;
  validate_browser_negotiated_binding(snapshot: string): string;
};
export type SwapCreationOptions = { signal?: AbortSignal };
export async function createNegotiatedSwap(kind: 'maker' | 'taker', source: string, action: string, material: string,
  key: Uint8Array, wasm: NegotiatedSwapVerifier, owner: { now(): string; check(): void; refresh(): Promise<void> }, options: SwapCreationOptions): Promise<BrowserSwapJournal> {
  const check = () => {
    owner.check(); if (options.signal?.aborted) throw Error('negotiated swap creation cancelled');
    return wasm.prepare_browser_negotiated_swap(kind, source, action, material, owner.now());
  };
  const initial = JSON.parse(check()) as BrowserSwapSnapshot;
  return BrowserSwapJournal.create(initial.trade_id, key, initial, wasm, { check: () => { check(); }, before_commit: owner.refresh });
}

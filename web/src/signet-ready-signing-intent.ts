import {canonicalJson} from "./canonical.js";
import {transportUint} from "./signet-order-transport.js";
import {terminalRecoveryFlags} from "./signet-terminal-signature-recovery.js";
import type {SignetLocalReady, SignetSwapWatch} from "./signet-wallet-vault.js";
import type {SignetWalletVerifier} from "./signet-wallet.js";
import {signetDemoReadyExpiry} from "./signet-demo-state.js";
export const readySigningFormat = "purity-signet-wallet-ready-signing-intent-v1";
export const readySigningFlags = Object.freeze({...terminalRecoveryFlags, source_authenticated: false, history_completeness_proved: false} as const);
export type ReadySigningIntent = Readonly<typeof readySigningFlags & {
  format: typeof readySigningFormat; wallet_id: string; trade_id: string; context_json: string; watch_json: string;
  options_json: string; unsigned_json: string; source_digest: string; prepared_at_utc: string; approval_deadline_utc: string;
  completed_at_utc: string | null; status: "prepared" | "signed"; result: SignetLocalReady | null; completion_reserve: string;
}>;
export type ReadySigningIntentView = Readonly<typeof readySigningFlags & {
  format: "purity-signet-wallet-ready-signing-intent-view-v1"; wallet_id: string; trade_id: string;
  prepared_at_utc: string; approval_deadline_utc: string; completed_at_utc: string | null; status: "prepared" | "signed";
  event_id: string | null;
}>;
const invalid = () => Error("invalid Signet READY signing intent");
const hash = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v) && v !== "0".repeat(64);
export const readySigningReserve = (unsigned: string): number => new TextEncoder().encode(unsigned).length * 3 + 8192;
export function prepareReadySigningIntent(watch: SignetSwapWatch, context: string, options: string, source: string, deadline: string): ReadySigningIntent {
  const c = JSON.parse(context), o = JSON.parse(options), at = transportUint(c.now_utc), life = transportUint(o.lifetime_seconds), own = watch.ownership;
  if (canonicalJson(c) !== context || canonicalJson(o) !== options || Object.keys(o).sort().join() !== "lifetime_seconds,nonce" || !hash(o.nonce) || !hash(source) || !hash(watch.wallet_id) ||
      watch.format !== "purity-signet-swap-watch-v1" || watch.funds_authorized !== false || watch.signing_authorized !== false || watch.broadcast_authorized !== false ||
      life < 1n || life > 9000n || life > 3600n &&
        String(at + life) !== signetDemoReadyExpiry(c.take, own.first_funding_utc, own.second_funding_utc) ||
      at < transportUint(watch.registered_at_utc) || transportUint(deadline) <= at || transportUint(deadline) > at + 30n ||
      transportUint(deadline) > transportUint(own.first_funding_utc) || at >= transportUint(own.first_funding_utc)) throw invalid();
  const starts = (["first", "second"] as const).map(leg => ({chain_profile: own[leg].chain_profile, height: watch[leg].height, block_hash: watch[leg].block_hash})).sort((a,b)=>a.chain_profile<b.chain_profile?-1:a.chain_profile>b.chain_profile?1:0);
  const body = {protocol: "purity-swap", protocol_version: "1", message_type: "READY", network_context: c.order.network_context,
    author_pubkey: own.local_author_pubkey, created_at: c.now_utc, expires_at: String(at + life), nonce: o.nonce, extensions: [],
    payload: {trade_id: own.trade_id, agreement_id: own.agreement_id, sender_role: own.role, observation_start: starts,
      capabilities: starts.map(s=>({chain_profile:s.chain_profile,mempool:false,history:"block-hint",rbf:"Unknown"}))}};
  const unsigned_json = canonicalJson(body);
  return Object.freeze({format: readySigningFormat, wallet_id: watch.wallet_id, trade_id: own.trade_id, context_json: context,
    watch_json: canonicalJson({registered_at_utc: watch.registered_at_utc, first: watch.first, second: watch.second}), options_json: options,
    unsigned_json, source_digest: source, prepared_at_utc: c.now_utc, approval_deadline_utc: deadline, completed_at_utc: null,
    status: "prepared", result: null, completion_reserve: "0".repeat(readySigningReserve(unsigned_json)), ...readySigningFlags});
}
export function validateReadySigningIntent(seed: Uint8Array, nonce: string, watch: SignetSwapWatch, originalContext: string,
  row: ReadySigningIntent, wasm: SignetWalletVerifier, now: string): ReadySigningIntent {
  const base = JSON.parse(originalContext), scoped = JSON.parse(row.context_json);
  if (!wasm.verify_signet_swap_ownership || !wasm.verify_signet_local_ready ||
      canonicalJson({...base,now_utc:row.prepared_at_utc}) !== row.context_json || scoped.now_utc !== row.prepared_at_utc ||
      canonicalJson(JSON.parse(wasm.verify_signet_swap_ownership(seed,nonce,row.context_json))) !== canonicalJson(watch.ownership) ||
      transportUint(row.prepared_at_utc) > transportUint(now)) throw invalid();
  const expected = prepareReadySigningIntent(watch,row.context_json,row.options_json,row.source_digest,row.approval_deadline_utc);
  if (row.status === "prepared") {if (canonicalJson(row) !== canonicalJson(expected)) throw invalid();}
  else if (row.status === "signed") {
    const r = row.result;
    if (!r || row.completed_at_utc === null || transportUint(row.completed_at_utc) < transportUint(row.prepared_at_utc) ||
        transportUint(row.completed_at_utc) >= transportUint(row.approval_deadline_utc) || transportUint(row.completed_at_utc) > transportUint(now)) throw invalid();
    const e = JSON.parse(r.event_json), {event_id, signature: _, ...body} = e;
    if (canonicalJson(e) !== r.event_json || canonicalJson(body) !== row.unsigned_json ||
        wasm.verify_signet_local_ready(seed,nonce,row.context_json,row.watch_json,r.event_json) !== r.event_id || event_id !== r.event_id ||
        canonicalJson(r) !== canonicalJson({format:"purity-signet-local-ready-v1",wallet_id:watch.wallet_id,trade_id:watch.ownership.trade_id,event_id,event_json:r.event_json,funds_authorized:false,broadcast_authorized:false}) ||
        canonicalJson(row) !== canonicalJson({...expected,status:"signed",completed_at_utc:row.completed_at_utc,result:r,completion_reserve:""})) throw invalid();
  } else throw invalid();
  return Object.freeze(row);
}

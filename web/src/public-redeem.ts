import {canonicalJson} from './canonical.js';
import { BrowserChainBackend, type InitiatorRedeemRecord, type CheckedInitiatorRedeem, type ParticipantRedeemRecord, type CheckedParticipantRedeem, type BrowserChainSnapshot, type ParticipantRedeemReview, type FundingFeePolicy, type FundingBroadcastOutcome } from './chain-backend.js';
import type { EmergencyRefundVerifier } from './emergency-refund.js';
import type { BrowserSwapSnapshot } from './journal.js';
type RedeemRole = 'Participant' | 'Initiator';
type RedeemRecord<R extends RedeemRole> = R extends 'Initiator' ? InitiatorRedeemRecord : ParticipantRedeemRecord;
export type PublicRedeemCandidate<R extends RedeemRole> = {
    review: Record<string, unknown>;
    context: string;
    record: RedeemRecord<R>;
};
export type PublicRedeemOptions<R extends RedeemRole> = {
    backend: BrowserChainBackend;
    parameters_json: string;
    creation_height: string;
    fee_policy: FundingFeePolicy;
    approve: (request: Readonly<{
        operation: `STAGE_${Uppercase<R>}_REDEEM`;
        context: string;
        review: Readonly<Record<string, unknown>>;
    }>) => boolean | Promise<boolean>;
    signer: (request: Readonly<{
        context_json: string;
        spend_request_json: string;
        unsigned_tx_hex: string;
        signing_pubkey: string;
        sighash: string;
        secret_hash: string;
        approval_context: string;
    }>) => string | Promise<string>;
    clock?: () => string;
    signal?: AbortSignal;
};
export type PublicRedeemDispatchOptions<R extends RedeemRole> = {
    backend: BrowserChainBackend;
    fee_policy: FundingFeePolicy;
    max_fee_sat: string;
    approve: (request: Readonly<{
        operation: `BROADCAST_${Uppercase<R>}_REDEEM`;
        context: string;
        review: Readonly<Record<string, unknown>>;
    }>) => boolean | Promise<boolean>;
    clock?: () => string;
    signal?: AbortSignal;
};
export function publicRedeemRuntime<R extends RedeemRole>(role: R) {
    const initiator = role === 'Initiator', prefix = initiator ? 'initiator' : 'participant';
    type RedeemRecord = R extends 'Initiator' ? InitiatorRedeemRecord : ParticipantRedeemRecord;
    type RedeemCandidate = PublicRedeemCandidate<R>;
    type RedeemOptions = PublicRedeemOptions<R>;
    type RedeemDispatchOptions = PublicRedeemDispatchOptions<R>;
    type CheckedRedeem = CheckedInitiatorRedeem | CheckedParticipantRedeem;
    type HistoryField = `${Lowercase<R>}_redeem_${'attempts' | 'deliveries'}`;
    const stageOperation = `STAGE_${role.toUpperCase()}_REDEEM` as `STAGE_${Uppercase<R>}_REDEEM`;
    const dispatchOperation = `BROADCAST_${role.toUpperCase()}_REDEEM` as `BROADCAST_${Uppercase<R>}_REDEEM`;
    const bad = () => Error(`invalid ${prefix} redeem authority`);
    function obj(v: unknown): Record<string, unknown> {
        if (!v || typeof v !== 'object' || Array.isArray(v))
            throw bad();
        return v as Record<string, unknown>;
    }
    function fields(v: unknown, names: string[]): Record<string, unknown> {
        const o = obj(v);
        if (Object.keys(o).sort().join('\0') !== [...names].sort().join('\0'))
            throw bad();
        return o;
    }
    function uint(v: unknown): bigint {
        if (typeof v !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(v) || BigInt(v) > 0xffffffffffffffffn)
            throw bad();
        return BigInt(v);
    }

    function same(a: unknown, b: unknown): boolean { return canonicalJson(a) === canonicalJson(b); }
    function freeze<T>(v: T): T {
        if (v && typeof v === 'object') {
            for (const c of Object.values(v))
                freeze(c);
            Object.freeze(v);
        }
        return v;
    }
    async function digest(domain: string, v: unknown): Promise<string> {
        const enc = new TextEncoder(), tag = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(domain))), plain = enc.encode(canonicalJson(v)), input = new Uint8Array(64 + plain.length);
        input.set(tag);
        input.set(tag, 32);
        input.set(plain, 64);
        try {
            return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', input)), b => b.toString(16).padStart(2, '0')).join('');
        }
        finally {
            plain.fill(0);
            input.fill(0);
        }
    }
    function source(snapshot: BrowserSwapSnapshot, verifier: EmergencyRefundVerifier) {
        const m = snapshot.private_material, context = m.signed_context_json, actor = m.local_author_pubkey, frozen = obj(m.frozen_funding);
        if (typeof context !== 'string' || typeof actor !== 'string' || snapshot.state.role !== role || initiator && !snapshot.state.secret_exposure_possible || !snapshot.state.funding_released || !snapshot.state.ready_sent || !snapshot.state.peer_ready || !snapshot.state.watch_installed || !(initiator ? verifier.validate_browser_initiator_redeem : verifier.validate_browser_participant_redeem))
            throw bad();
        const valid = JSON.parse(verifier.validate_frozen_browser_funding(context, frozen.request_json as string, actor, frozen.frozen_at_utc as string));
        if (Object.entries(valid).some(([k, v]) => !same(frozen[k], v)) || frozen.trade_id !== snapshot.trade_id || frozen.agreement_id !== snapshot.agreement_id || frozen.leg !== (initiator ? 'first' : 'second'))
            throw bad();
        const control = verifier.BrowserSwapState.recover(context, actor, JSON.stringify(snapshot.runtime.control));
        try {
            const meta = obj(JSON.parse(control.snapshot())), state = obj(obj(snapshot.runtime.control).state);
            if (meta.trade_id !== snapshot.trade_id || meta.agreement_id !== snapshot.agreement_id || Object.entries(snapshot.state).some(([k, v]) => k !== 'recovery_only' && state[k] !== v))
                throw bad();
        }
        finally {
            control.free();
        }
        const ready = obj(JSON.parse(frozen.request_json as string)).funding, pair = [obj(ready).initiator_ready, obj(ready).participant_ready];
        if (!same(JSON.parse(snapshot.runtime.local_ready_json as string), pair.find(v => obj(v).author_pubkey === actor)) || !same(JSON.parse(snapshot.runtime.peer_ready_json as string), pair.find(v => obj(v).author_pubkey !== actor)))
            throw bad();
        const known: unknown[] = [];
        if (m.observed_mempool_preimage !== undefined) {
            if (snapshot.runtime.public_mempool_preimage_observed !== true)
                throw bad();
            known.push(m.observed_mempool_preimage);
        }
        if (m.observed_secret !== undefined) {
            if (snapshot.runtime.public_secret_observed !== true)
                throw bad();
            const secret = obj(m.observed_secret);
            const keys = Object.keys(m).filter(k => /^funding_spend_[1-9][0-9]*$/.test(k));
            if (keys.length > 256)
                throw bad();
            const record = keys.map(k => obj(m[k])).find(r => r.secret_hex === secret.secret_hex && r.secret_hash === secret.secret_hash && r.spending_txid === secret.source_txid && r.spending_wtxid === secret.source_wtxid);
            if (!record)
                throw bad();
            const observation = obj(record.funding_observation), spend = obj(obj(observation.funding).spend);
            if (!same(secret, { format: 'purity-browser-observed-secret-v1', trade_id: observation.trade_id, agreement_id: observation.agreement_id, secret_hash: record.secret_hash, secret_hex: record.secret_hex, source_txid: record.spending_txid, source_wtxid: record.spending_wtxid, source_block_hash: spend.block_hash, source_height: spend.height, observed_at_utc: observation.checked_at_utc }))
                throw bad();
            known.push(record);
        }
        if (!known.length || known.some(k => obj(k).secret_hex !== obj(known[0]).secret_hex))
            throw bad();
        let noticeRaw: string | undefined;
        if (initiator) {
            const notices: string[] = [];
            if (m.private_peer_funding_notice !== undefined)
                notices.push(obj(m.private_peer_funding_notice).inner_event_json as string);
            if (m.first_reveal_exposure !== undefined)
                notices.push(JSON.stringify(obj(JSON.parse(obj(obj(obj(m.first_reveal_exposure).record).signature_record).risk_request_json as string)).second_notice));
            if (!notices.length || notices.some(n => typeof n !== 'string' || !same(JSON.parse(n), JSON.parse(notices[0]))))
                throw bad();
            noticeRaw = notices[0];
            const notice = obj(JSON.parse(noticeRaw));
            if (!same(obj(notice.payload).ready_events, pair) || typeof verifier.validate_browser_funding_notice !== 'function')
                throw bad();
            const binding = obj(JSON.parse(verifier.validate_browser_funding_notice(context, actor, noticeRaw, notice.created_at as string)));
            if (binding.format !== 'purity-browser-funding-notice-v1' || binding.trade_id !== snapshot.trade_id || binding.agreement_id !== snapshot.agreement_id || binding.local_author_pubkey !== actor || binding.leg !== 'second' || binding.sender_pubkey === actor || binding.inner_event_id !== notice.event_id || !same(JSON.parse(binding.inner_event_json as string), notice) || binding.funds_authorized !== false || binding.secret_exposure_authorized !== false)
                throw bad();
        }
        const data = obj(JSON.parse(context)), limits = obj(data.asset_limits), target = obj(obj(obj(obj(data.accept).payload).settlement)[initiator ? 'second' : 'first']), nodeVersion = target.chain_profile === limits.quote_chain_profile ? '310100' : target.chain_profile === limits.base_chain_profile ? '290400' : undefined;
        if (nodeVersion === undefined)
            throw bad();
        return { context, actor, frozen, known, noticeRaw, nodeVersion, origin: m.recovery_origin ?? null };
    }
    function checkedRecord(s: ReturnType<typeof source>, verifier: EmergencyRefundVerifier, record: RedeemRecord) {
        for (const known of s.known) {
            try {
                const args = [s.context, s.frozen.request_json as string, s.actor, s.frozen.frozen_at_utc as string, JSON.stringify(known)] as const;
                const value = JSON.parse(initiator ? verifier.validate_browser_initiator_redeem!(...args, s.noticeRaw!, JSON.stringify(record)) : verifier.validate_browser_participant_redeem!(...args, JSON.stringify(record)));
                if (same(value, record))
                    return;
            }
            catch { }
        }
        throw bad();
    }
    function assessment(a: unknown, record: RedeemRecord, nodeVersion: string) {
        const v = fields(a, ['plan', 'node_hint', 'fee_hint', 'fee_policy', 'effective_sat_per_kvb', 'required_fee_sat', 'funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized']) as CheckedRedeem;
        if (v.funds_authorized !== false || v.broadcast_authorized !== false || v.secret_exposure_authorized !== false || !same(v.plan, record.plan))
            throw bad();
        const t = v.plan.target, indexed = obj(v.node_hint).source === 'electrum_outpoint_hint';
        const h = fields(v.node_hint, ['source', 'txid', 'vout', 'tip_hash', 'tip_height', 'tip_mtp', 'tip_chainwork', 'node_version', 'chain_utxo', 'funds_authorized', 'broadcast_authorized',
            ...(indexed ? [] : ['mempool_sequence', 'rbf', 'mempool_utxo', 'spend'])]);
        const u = { amount_sat: t.amount_sat, script_pubkey: t.script_pubkey, confirmations: t.confirmations, coinbase: false };
        if (h.txid !== t.funding_txid || h.vout !== t.funding_vout || h.tip_hash !== t.tip_hash || h.tip_height !== t.tip_height || h.tip_mtp !== t.mtp || h.tip_chainwork !== t.tip_chainwork || h.funds_authorized !== false || h.broadcast_authorized !== false || !same(h.chain_utxo, u))
            throw bad();
        if (indexed ? h.node_version !== null || v.plan.parameters.policy.require_replacement !== false
            : h.source !== 'core_outpoint_hint' || h.spend !== null || !same(h.mempool_utxo, u) || uint(h.mempool_sequence) === 0n || h.node_version !== nodeVersion || !['always', 'unknown'].includes(h.rbf as string) || v.plan.parameters.policy.require_replacement && h.rbf !== 'always')
            throw bad();
        const p = fields(v.fee_policy, ['target_blocks', 'min_sat_per_kvb', 'max_sat_per_kvb', 'require_estimate']);
        const f = fields(v.fee_hint, ['source', 'requested_blocks', 'tip_hash', 'tip_height', 'tip_mtp', 'tip_chainwork', 'estimate', 'funds_authorized', 'broadcast_authorized', 'secret_exposure_authorized',
            ...(indexed ? [] : ['mempool_min_sat_per_kvb', 'relay_min_sat_per_kvb'])]);
        let rate = uint(p.min_sat_per_kvb), cap = uint(p.max_sat_per_kvb);
        if (uint(p.target_blocks) === 0n || uint(p.target_blocks) > 1008n || rate === 0n || rate > cap || cap > 2100000000000000n || typeof p.require_estimate !== 'boolean' || f.source !== (indexed ? 'electrum_fee_quote' : 'core_fee_policy_hint') || f.requested_blocks !== p.target_blocks || f.tip_hash !== t.tip_hash || f.tip_height !== t.tip_height || f.tip_mtp !== t.mtp || f.tip_chainwork !== t.tip_chainwork || f.funds_authorized !== false || f.broadcast_authorized !== false || f.secret_exposure_authorized !== false)
            throw bad();
        if (f.estimate === null && p.require_estimate)
            throw bad();
        const rates = indexed ? [] : [f.mempool_min_sat_per_kvb, f.relay_min_sat_per_kvb];
        if (f.estimate !== null) {
            const est = fields(f.estimate, ['blocks', 'sat_per_kvb']);
            if (uint(est.blocks) === 0n || uint(est.blocks) > uint(p.target_blocks) || uint(est.sat_per_kvb) === 0n)
                throw bad();
            rates.push(est.sat_per_kvb);
        }
        for (const n of rates) {
            const amount = uint(n);
            if (amount > cap)
                throw bad();
            if (amount > rate)
                rate = amount;
        }
        const required = (rate * uint(v.plan.max_vsize) + 999n) / 1000n;
        if (v.effective_sat_per_kvb !== String(rate) || v.required_fee_sat !== String(required) || uint(record.fee_sat) < required)
            throw bad();
        return v;
    }
    function reviewBinding(r: Record<string, unknown>, snapshot: BrowserSwapSnapshot, revision: string, epoch: string) {
        if (r.trade_id !== snapshot.trade_id || r.agreement_id !== snapshot.agreement_id || r.local_author_pubkey !== snapshot.private_material.local_author_pubkey || uint(r.journal_revision) === 0n || uint(r.journal_revision) >= uint(revision) || uint(r.writer_epoch) === 0n || uint(r.writer_epoch) > uint(epoch) || ![r.state_digest, r.nonce].every(v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)))
            throw bad();
    }
    async function validateHistory(snapshot: BrowserSwapSnapshot, verifier: EmergencyRefundVerifier, revision: string, epoch: string) {
        const values = snapshot.private_material[`${prefix}_redeems`], attempts = snapshot.private_material[`${prefix}_redeem_attempts`], deliveries = snapshot.private_material[`${prefix}_redeem_deliveries`];
        if (values === undefined) {
            if (attempts !== undefined || deliveries !== undefined)
                throw bad();
            return;
        }
        if (!Array.isArray(values) || !values.length || values.length > 128)
            throw bad();
        const s = source(snapshot, verifier), contexts = new Map<string, RedeemCandidate>();
        let prior = 0n;
        for (const value of values) {
            const c = fields(value, ['review', 'context', 'record']) as RedeemCandidate, r = fields(c.review, ['kind', 'trade_id', 'agreement_id', 'local_author_pubkey', 'journal_revision', 'writer_epoch', 'origin', 'state_digest', 'nonce', 'assessment', 'reviewed_at_utc', 'expires_at_utc']);
            reviewBinding(r, snapshot, revision, epoch);
            checkedRecord(s, verifier, c.record);
            assessment(r.assessment, c.record, s.nodeVersion);
            if (r.kind !== `purity-browser-${prefix}-redeem-stage-v1` || uint(r.journal_revision) <= prior || r.reviewed_at_utc !== c.record.plan.prepared_at_utc || r.expires_at_utc !== c.record.plan.expires_at_utc || r.origin !== null && !same(r.origin, s.origin) || c.context !== await digest(`Purity/Browser${role}RedeemStage/v1`, r) || contexts.has(c.context))
                throw bad();
            prior = uint(r.journal_revision);
            contexts.set(c.context, c);
        }
        const pending = new Map<string, Record<string, unknown>>();
        prior = 0n;
        if (attempts !== undefined) {
            if (!Array.isArray(attempts) || !attempts.length || attempts.length > 128)
                throw bad();
            for (const value of attempts) {
                const a = fields(value, ['body', 'context']), r = fields(a.body, ['kind', 'trade_id', 'agreement_id', 'local_author_pubkey', 'journal_revision', 'writer_epoch', 'origin', 'state_digest', 'nonce', 'candidate_context', 'record', 'assessment', 'max_fee_sat', 'reviewed_at_utc', 'expires_at_utc']), c = contexts.get(r.candidate_context as string);
                if (!c)
                    throw bad();
                reviewBinding(r, snapshot, revision, epoch);
                const record = obj(r.record) as RedeemRecord;
                checkedRecord(s, verifier, record);
                assessment(r.assessment, record, s.nodeVersion);
                if (r.kind !== `purity-browser-${prefix}-redeem-dispatch-v1` || uint(r.journal_revision) <= prior || uint(r.journal_revision) <= uint(c.review.journal_revision) || record.signed_tx_hex !== c.record.signed_tx_hex || record.txid !== c.record.txid || record.wtxid !== c.record.wtxid || uint(record.fee_sat) > uint(r.max_fee_sat) || r.reviewed_at_utc !== record.plan.prepared_at_utc || r.expires_at_utc !== record.plan.expires_at_utc || r.origin !== null && !same(r.origin, s.origin) || a.context !== await digest(`Purity/Browser${role}RedeemDispatch/v1`, r) || pending.has(a.context as string))
                    throw bad();
                prior = uint(r.journal_revision);
                pending.set(a.context as string, r);
            }
        }
        if (deliveries !== undefined) {
            if (!Array.isArray(deliveries) || !deliveries.length || deliveries.length > pending.size)
                throw bad();
            const seen = new Set<string>();
            for (const v of deliveries) {
                const d = fields(v, ['attempt_context', 'observed_at_utc', 'result']), a = pending.get(d.attempt_context as string), result = obj(d.result);
                if (!a || seen.has(d.attempt_context as string) || uint(d.observed_at_utc) < uint(a.reviewed_at_utc) || result.txid !== obj(a.record).txid || !['accepted', 'rejected', 'unknown'].includes(result.state as string))
                    throw bad();
                fields(result, result.state === 'rejected' ? ['state', 'txid', 'code'] : ['state', 'txid']);
                if (result.state === 'rejected' && (typeof result.code !== 'number' || !Number.isSafeInteger(result.code)))
                    throw bad();
                seen.add(d.attempt_context as string);
            }
        }
    }
    function scope(backend: BrowserChainBackend, clock: (() => string) | undefined, signal: AbortSignal | undefined) {
        let last = uint((clock ?? (() => backend.currentUtc()))()), reader = uint(backend.currentUtc()), lower: bigint | undefined, expiry: bigint | undefined;
        const start = performance.now();
        const live = () => {
            const now = uint((clock ?? (() => backend.currentUtc()))()), n = uint(backend.currentUtc());
            if (signal?.aborted || now < last || n < reader || lower !== undefined && (now < lower || n < lower) || expiry !== undefined && (now > expiry || n > expiry) || performance.now() - start > 30000)
                throw bad();
            last = now;
            reader = n;
            return String(now);
        };
        return { live, bind: (r: RedeemRecord['plan']) => { lower = uint(r.prepared_at_utc); expiry = uint(r.expires_at_utc); live(); } };
    }
    async function callback<T>(run: () => T | Promise<T>, signal: AbortSignal | undefined, live: () => unknown): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined, abort: () => void = () => { };
        const cancelled = new Promise<never>((_, reject) => {
            abort = () => reject(bad());
            signal?.addEventListener('abort', abort, { once: true });
            timer = setTimeout(abort, 30000);
            if (signal?.aborted)
                abort();
        });
        try {
            live();
            const result = await Promise.race([Promise.resolve().then(() => { live(); return run(); }), cancelled]);
            live();
            return result;
        }
        finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }
    function optionsCheck(options: RedeemOptions | RedeemDispatchOptions, verifier: EmergencyRefundVerifier, staging: boolean) {
        const keys = ['backend', 'fee_policy', 'approve', 'clock', 'signal', ...(staging ? ['parameters_json', 'creation_height', 'signer'] : ['max_fee_sat'])];
        if (Object.keys(options).some(k => !keys.includes(k)) || !(options.backend instanceof BrowserChainBackend) || !options.backend.usesVerifier(verifier) || typeof options.approve !== 'function' || options.clock !== undefined && typeof options.clock !== 'function' || staging && typeof (options as RedeemOptions).signer !== 'function')
            throw bad();
    }
    async function review(snapshot: BrowserSwapSnapshot, revision: string, epoch: string, origin: unknown, kind: string, a: CheckedRedeem) { return { kind, trade_id: snapshot.trade_id, agreement_id: snapshot.agreement_id, local_author_pubkey: snapshot.private_material.local_author_pubkey, journal_revision: revision, writer_epoch: epoch, origin, state_digest: await digest('Purity/LocalRecoveryState/v1', snapshot), nonce: Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join(''), assessment: a, reviewed_at_utc: a.plan.prepared_at_utc, expires_at_utc: a.plan.expires_at_utc }; }
    async function prepare(snapshot: BrowserSwapSnapshot, revision: string, epoch: string, verifier: EmergencyRefundVerifier, options: RedeemOptions, check: () => Promise<void>) {
        optionsCheck(options, verifier, true);
        const s = source(snapshot, verifier);
        await validateHistory(snapshot, verifier, revision, epoch);
        const prior = snapshot.private_material[`${prefix}_redeems`];
        if (Array.isArray(prior) && prior.length >= 128)
            throw bad();
        const { backend, signal } = options, g = scope(backend, options.clock, signal);
        g.live();
        await check();
        const chain = await backend.getVerifiedSnapshot(signal, [], "electrum");
        g.live();
        let candidate!: RedeemCandidate;
        await withPlan(backend, chain, s, options.parameters_json, options.creation_height, options.fee_policy, async (handle, a, revalidate) => {
            g.bind(a.plan);
            const body = await review(snapshot, revision, epoch, s.origin, `purity-browser-${prefix}-redeem-stage-v1`, a), context = await digest(`Purity/Browser${role}RedeemStage/v1`, body);
            g.live();
            await check();
            if (await callback(() => options.approve(freeze(structuredClone({ operation: stageOperation, context, review: body }))), signal, g.live) !== true)
                throw bad();
            await revalidate();
            g.live();
            await check();
            const t = a.plan.template, signature = await callback(() => options.signer(freeze({ context_json: s.context, spend_request_json: a.plan.spend_request_json, unsigned_tx_hex: t.unsigned_tx_hex, signing_pubkey: t.signing_pubkey, sighash: t.sighash, secret_hash: t.secret_hash, approval_context: context })), signal, g.live);
            await revalidate();
            g.live();
            await check();
            if (typeof signature !== 'string')
                throw bad();
            const record = JSON.parse(handle.assemble(signature, backend.currentUtc())) as RedeemRecord;
            candidate = { review: body, context, record };
            checkedRecord(s, verifier, record);
            assessment(a, record, s.nodeVersion);
        }, signal);
        const revalidate = async () => {
            g.live();
            await check();
            const fresh = await backend.getVerifiedSnapshot(signal, [], "electrum");
            await withPlan(backend, fresh, s, options.parameters_json, options.creation_height, options.fee_policy, (_h, a) => {
                g.live();
                const old = obj(candidate.review.assessment) as CheckedRedeem;
                if (!same({ ...a.plan.target, observed_at_utc: old.plan.target.observed_at_utc }, old.plan.target) || !same(a.plan.template, old.plan.template) || !same(a.node_hint, old.node_hint) || !same(a.fee_hint, old.fee_hint))
                    throw bad();
            }, signal);
            g.live();
            await check();
        };
        return { candidate, check: g.live, revalidate };
    }
    async function dispatch(snapshot: BrowserSwapSnapshot, revision: string, epoch: string, verifier: EmergencyRefundVerifier, options: RedeemDispatchOptions, check: () => Promise<void>, save: (field: HistoryField, value: unknown, gate: () => void, revalidate: () => Promise<void>) => Promise<void>): Promise<FundingBroadcastOutcome> {
        optionsCheck(options, verifier, false);
        const s = source(snapshot, verifier);
        await validateHistory(snapshot, verifier, revision, epoch);
        const list = snapshot.private_material[`${prefix}_redeems`], attempts = snapshot.private_material[`${prefix}_redeem_attempts`];
        if (!Array.isArray(list) || !list.length || Array.isArray(attempts) && attempts.length >= 128)
            throw bad();
        const c = obj(list.at(-1)) as RedeemCandidate;
        const cap = uint(options.max_fee_sat);
        if (cap === 0n || uint(c.record.fee_sat) > cap)
            throw bad();
        const { backend, signal } = options, g = scope(backend, options.clock, signal);
        await check();
        const chain = await backend.getVerifiedSnapshot(signal, [], "electrum");
        g.live();
        if (Array.isArray(attempts) && attempts.some(value => {
            const body = obj(obj(value).body);
            return obj(body.record).txid === c.record.txid;
        }))
            throw Error('Electrum redemption already attempted; observe the original transaction');
        return withPlan(backend, chain, s, JSON.stringify(c.record.plan.parameters), c.record.plan.target.funding_height, options.fee_policy, async (handle, a, revalidate) => {
            g.bind(a.plan);
            const record = JSON.parse(handle.assemble(c.record.signature_hex, backend.currentUtc())) as RedeemRecord;
            if (record.signed_tx_hex !== c.record.signed_tx_hex || record.txid !== c.record.txid || record.wtxid !== c.record.wtxid)
                throw bad();
            const body = { ...await review(snapshot, revision, epoch, s.origin, `purity-browser-${prefix}-redeem-dispatch-v1`, a), candidate_context: c.context, record, max_fee_sat: String(cap) }, context = await digest(`Purity/Browser${role}RedeemDispatch/v1`, body);
            g.live();
            await check();
            const { record: _record, ...publicReview } = body;
            if (await callback(() => options.approve(freeze(structuredClone({ operation: dispatchOperation, context, review: publicReview }))), signal, g.live) !== true)
                throw bad();
            await revalidate();
            g.live();
            await check();
            const guarded = async () => { g.live(); await check(); await revalidate(); g.live(); await check(); };
            const result = await dispatchTarget(backend, chain, record, options.fee_policy, a.node_hint.node_version, a.plan.parameters.policy.require_replacement, async () => { await guarded(); await save(`${prefix}_redeem_attempts` as HistoryField, { body, context }, g.live, guarded); }, guarded, () => { g.live(); }, signal);
            g.live();
            await check();
            await save(`${prefix}_redeem_deliveries` as HistoryField, { attempt_context: context, observed_at_utc: g.live(), result }, g.live, async () => { g.live(); await check(); });
            return result;
        }, signal);
    }
    function withPlan<T>(backend: BrowserChainBackend, chain: BrowserChainSnapshot, s: ReturnType<typeof source>, parameters: string, height: string, fees: FundingFeePolicy, consume: (handle: ParticipantRedeemReview, assessment: CheckedRedeem, revalidate: () => Promise<void>) => T | Promise<T>, signal?: AbortSignal) {
        const args = [chain, s.context, s.frozen.request_json as string, s.actor, s.frozen.frozen_at_utc as string, JSON.stringify(s.known[0])] as const;
        return initiator ? backend.withCheckedInitiatorRedeem(...args, s.noticeRaw!, parameters, height, fees, consume, signal) : backend.withCheckedParticipantRedeem(...args, parameters, height, fees, consume, signal);
    }
    function dispatchTarget(backend: BrowserChainBackend, chain: BrowserChainSnapshot, record: RedeemRecord, fees: FundingFeePolicy, version: string | null, replacement: boolean, beforeUpload: () => Promise<void>, beforeBroadcast: () => Promise<void>, checkLocal: () => void, signal?: AbortSignal) {
        return initiator ? backend.dispatchInitiatorRedeem(chain, record as InitiatorRedeemRecord, fees, version, replacement, beforeUpload, beforeBroadcast, checkLocal, signal) : backend.dispatchParticipantRedeem(chain, record as ParticipantRedeemRecord, fees, version, replacement, beforeUpload, beforeBroadcast, checkLocal, signal);
    }
    return { prepare, dispatch, validateHistory };
}

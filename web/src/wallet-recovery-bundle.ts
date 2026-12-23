import { canonicalJson } from './canonical.js';
import { workspaceEnvelope, workspaceAad, workspaceBody, WORKSPACE_MAX_BYTES, WORKSPACE_MAX_ROWS, type WorkspaceRow, type WorkspacePins } from './wallet-recovery-workspace.js';
import { lineageEnvelope, lineageAad, lineageBody } from './wallet-recovery-lineage.js';
export const BUNDLE_MAX_BYTES = 268435456;
export const BUNDLE_MAX_RECORD_BYTES = 67108864;
export const BUNDLE_MAX_MANIFEST_BYTES = 8388608;
export const BUNDLE_MAX_PLAINTEXT_BYTES = 134217728;
type Meta = WorkspacePins & {
    source_workspace_id: string;
    archive_id: string;
    wallet_id: string;
};
export type BundleSnapshot = Meta & {
    source_workspaces: WorkspaceRow[];
    legacy_backups: WorkspaceRow[];
    migration_rows: WorkspaceRow[];
    recovery_rows: WorkspaceRow[];
    sdk_rows: WorkspaceRow[];
};
type Ref = {
    key: string;
    ref: string | null;
};
type Prior = {
    file_id: string;
    root_frame_id: string;
};
type Manifest = Meta & {
    format: 'purity-wallet-recovery-bundle-manifest-v3';
    source_workspaces: Ref[];
    legacy_backups: Ref[];
    migration_rows: Ref[];
    recovery_rows: Ref[];
    sdk_rows: Ref[];
    prior_bundles: Prior[];
    frame_ids: string[];
};
type Cipher = {
    format: 'purity-wallet-recovery-frame-v3';
    purpose: 'manifest' | 'record';
    iv: string;
    ciphertext: string;
};
type Legacy = {
    format: 'purity-wallet-recovery-legacy-frame-v3';
    kind: 'workspace' | 'lineage';
    file_id: string;
    packet: string;
};
type Frame = Cipher | Legacy;
type RecordValue = {
    format: 'purity-wallet-recovery-bundle-record-v3';
    key: string;
    value: unknown;
};
type Keys = {
    manifest: CryptoKey;
    record: CryptoKey;
    legacy: CryptoKey;
};
type State = {
    packet: string;
    meta: Meta;
    root: string;
    frames: Map<string, Frame>;
    records: Map<string, RecordValue>;
    manifests: Map<string, Manifest>;
};
const encoder = new TextEncoder(), bad = () => Error('Resume flat packaging invalid, source missing or capacity limit'), id = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v), tables = ['source_workspaces', 'legacy_backups', 'migration_rows', 'recovery_rows', 'sdk_rows'] as const;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v), exact = (v: unknown, fields: string[]): v is Record<string, unknown> => object(v) && Object.keys(v).sort().join() === fields.sort().join(), same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b), metaOf = (m: Meta): Meta => ({ source_workspace_id: m.source_workspace_id, archive_id: m.archive_id, wallet_id: m.wallet_id, bitcoin_profile: m.bitcoin_profile, purity_profile: m.purity_profile });
function meta(m: Meta, pins: WorkspacePins) { if (![m.source_workspace_id, m.archive_id, m.wallet_id, m.bitcoin_profile, m.purity_profile].every(id) || m.bitcoin_profile !== pins.bitcoin_profile || m.purity_profile !== pins.purity_profile)
    throw bad(); }
function owner(a: Meta, b: Meta) { return ['archive_id', 'wallet_id', 'bitcoin_profile', 'purity_profile'].every(k => a[k as keyof Meta] === b[k as keyof Meta]); }
const hexTable = Array.from({ length: 256 }, (_, n) => n.toString(16).padStart(2, '0'));
function hex(raw: Uint8Array) { const parts: string[] = []; for (let i = 0; i < raw.length; i += 8192) {
    let part = '';
    for (let n = i; n < Math.min(i + 8192, raw.length); n++)
        part += hexTable[raw[n]];
    parts.push(part);
} return parts.join(''); }
function bytes(raw: string) { const out = new Uint8Array(raw.length / 2); for (let i = 0; i < out.length; i++)
    out[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16); return out; }
const hash = async (v: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(v))));
const aad = (purpose: Cipher['purpose']) => encoder.encode(canonicalJson(['Purity/WalletRecoveryBundleFrame/v3', purpose]));
function parse(text: string, limit: number) { if (typeof text !== 'string' || text.length > limit || encoder.encode(text).length > limit)
    throw bad(); const value: unknown = JSON.parse(text); if (canonicalJson(value) !== text)
    throw bad(); return value; }
async function keys(raw: Uint8Array, check: () => void): Promise<Keys> { if (!(raw instanceof Uint8Array) || raw.length !== 32)
    throw bad(); const copy = new Uint8Array(raw); try {
    check();
    const base = await crypto.subtle.importKey('raw', copy, 'HKDF', false, ['deriveKey']), derive = async (purpose: Cipher['purpose']) => crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode('Purity/WalletRecoveryBundle/v3/' + purpose) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']), [manifest, record, legacy] = await Promise.all([derive('manifest'), derive('record'), crypto.subtle.importKey('raw', copy, 'AES-GCM', false, ['decrypt'])]);
    check();
    return { manifest, record, legacy };
}
finally {
    copy.fill(0);
} }
function cipher(v: unknown): Cipher { if (!exact(v, ['format', 'purpose', 'iv', 'ciphertext']) || v.format !== 'purity-wallet-recovery-frame-v3' || !['manifest', 'record'].includes(v.purpose as string) || typeof v.iv !== 'string' || !/^[0-9a-f]{24}$/.test(v.iv) || typeof v.ciphertext !== 'string' || v.ciphertext.length < 32 || v.ciphertext.length % 2 || v.ciphertext.length > ((v.purpose === 'manifest' ? BUNDLE_MAX_MANIFEST_BYTES : BUNDLE_MAX_RECORD_BYTES) + 16) * 2 || !/^[0-9a-f]+$/.test(v.ciphertext))
    throw bad(); return v as unknown as Cipher; }
async function decrypt(v: Cipher, k: Keys, check: () => void) { const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(v.iv), additionalData: aad(v.purpose), tagLength: 128 }, k[v.purpose], bytes(v.ciphertext))); try {
    check();
    return parse(new TextDecoder('utf-8', { fatal: true }).decode(raw), v.purpose === 'manifest' ? BUNDLE_MAX_MANIFEST_BYTES : BUNDLE_MAX_RECORD_BYTES);
}
finally {
    raw.fill(0);
} }
async function legacy(v: unknown, k: Keys, m: Meta, check: () => void): Promise<Legacy> { if (!exact(v, ['format', 'kind', 'file_id', 'packet']) || v.format !== 'purity-wallet-recovery-legacy-frame-v3' || !['workspace', 'lineage'].includes(v.kind as string) || !id(v.file_id) || typeof v.packet !== 'string')
    throw bad(); const e = parse(v.packet, (WORKSPACE_MAX_BYTES + 16) * 2 + 1024), env = v.kind === 'workspace' ? workspaceEnvelope(e, m) : lineageEnvelope(e, m); if (env.archive_id !== m.archive_id || env.wallet_id !== m.wallet_id || await hash(v.packet) !== v.file_id)
    throw bad(); check(); const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(env.iv), additionalData: v.kind === 'workspace' ? workspaceAad(env) : lineageAad(env as Parameters<typeof lineageAad>[0]), tagLength: 128 }, k.legacy, bytes(env.ciphertext))); try {
    check();
    const b = parse(new TextDecoder('utf-8', { fatal: true }).decode(raw), WORKSPACE_MAX_BYTES);
    if (v.kind === 'workspace') {
        if (!object(b) || !Array.isArray(b.sdk_rows))
            throw bad();
        workspaceBody(b, env, b.sdk_rows.map(r => { if (!object(r) || typeof r.key !== 'string')
            throw bad(); return r.key; }));
    }
    else
        lineageBody(b, env as Parameters<typeof lineageBody>[1]);
    check();
    return v as unknown as Legacy;
}
finally {
    raw.fill(0);
} }
function rowKey(table: typeof tables[number], key: string, m: Meta) { if (typeof key !== 'string' || !key || encoder.encode(key).length > 1024)
    throw bad(); if (table === 'source_workspaces' ? !id(key) : table === 'legacy_backups' ? !/^lineage\/[0-9a-f]{64}$/.test(key) : table === 'migration_rows' ? !key.startsWith('order-migration/') && !key.startsWith('session-migration/') : table === 'recovery_rows' ? !key.startsWith(m.archive_id + '/') && key.split('/')[1] !== m.archive_id : !/^[0-9a-f]{64}$/.test(key) && !key.startsWith('wallet-order:' + m.wallet_id + '/'))
    throw bad(); }
function rows(input: unknown, table: typeof tables[number], m: Meta): WorkspaceRow[] { if (!Array.isArray(input) || input.length > WORKSPACE_MAX_ROWS)
    throw bad(); let previous = ''; return input.map(row => { if (!exact(row, ['key', 'value']) || typeof row.key !== 'string' || row.key <= previous)
    throw bad(); rowKey(table, row.key, m); previous = row.key; canonicalJson(row.value); return row as WorkspaceRow; }); }
function references(input: unknown, table: typeof tables[number], m: Meta): Ref[] { if (!Array.isArray(input) || input.length > WORKSPACE_MAX_ROWS)
    throw bad(); let previous = ''; return input.map(row => { if (!exact(row, ['key', 'ref']) || typeof row.key !== 'string' || row.key <= previous || row.ref !== null && !id(row.ref) || row.ref === null && (table === 'source_workspaces' || table === 'legacy_backups'))
    throw bad(); rowKey(table, row.key, m); previous = row.key; return row as Ref; }); }
function manifest(raw: unknown, pins: WorkspacePins): Manifest { if (!exact(raw, ['format', 'source_workspace_id', 'archive_id', 'wallet_id', 'bitcoin_profile', 'purity_profile', ...tables, 'prior_bundles', 'frame_ids']) || raw.format !== 'purity-wallet-recovery-bundle-manifest-v3')
    throw bad(); const m = raw as unknown as Manifest; meta(m, pins); let count = 0; for (const table of tables)
    count += references(m[table], table, m).length; if (count > WORKSPACE_MAX_ROWS || !m.source_workspaces.some(r => r.key === m.source_workspace_id) || !Array.isArray(m.prior_bundles) || m.prior_bundles.length > 128 || !Array.isArray(m.frame_ids) || m.frame_ids.length >= WORKSPACE_MAX_ROWS)
    throw bad(); let before = ''; for (const p of m.prior_bundles) {
    if (!exact(p, ['file_id', 'root_frame_id']) || !id(p.file_id) || !id(p.root_frame_id) || p.file_id <= before)
        throw bad();
    before = p.file_id;
} before = ''; for (const f of m.frame_ids) {
    if (!id(f) || f <= before)
        throw bad();
    before = f;
} return m; }
function serialize(root: string, ids: Iterable<string>, frames: Map<string, Frame>) { return canonicalJson({ format: 'purity-wallet-recovery-bundle-v3', root_frame_id: root, frames: [...ids].sort().map(id => { const value = frames.get(id); if (!value)
        throw bad(); return { id, value }; }) }); }
function snapshot(m: Manifest, frames: Map<string, Frame>, records: Map<string, RecordValue>): BundleSnapshot & {
    prior_bundles: Prior[];
} { const output = { ...metaOf(m), prior_bundles: structuredClone(m.prior_bundles) } as BundleSnapshot & {
    prior_bundles: Prior[];
}; for (const table of tables)
    output[table] = m[table].map(r => { if (r.ref === null)
        return { key: r.key, value: null }; const f = frames.get(r.ref); if (!f)
        throw bad(); if (table === 'source_workspaces' || table === 'legacy_backups') {
        if (f.format !== 'purity-wallet-recovery-legacy-frame-v3' || f.kind !== (table === 'source_workspaces' ? 'workspace' : 'lineage') || f.file_id !== (table === 'source_workspaces' ? r.key : r.key.slice(8)))
            throw bad();
        return { key: r.key, value: table === 'source_workspaces' ? { format: 'purity-wallet-recovery-workspace-quarantine-v1', id: f.file_id, workspace: f.packet } : { format: 'purity-wallet-recovery-lineage-quarantine-v1', id: f.file_id, backup: f.packet } };
    } const value = records.get(r.ref); if (f.format !== 'purity-wallet-recovery-frame-v3' || f.purpose !== 'record' || !value || value.key !== r.key)
        throw bad(); return { key: r.key, value: structuredClone(value.value) }; }); return output; }
const keyHandles = new WeakMap<RecoveryBundleKey, Keys>();
export class RecoveryBundleKey {
    private constructor() {}
    static async import(raw: Uint8Array, options: {check?: () => void} = {}): Promise<RecoveryBundleKey> {
        const guard = options.check, check = () => { if (guard?.() !== undefined) throw bad(); };
        const material = await keys(raw, check);check();
        const handle = new RecoveryBundleKey();keyHandles.set(handle, material);return handle;
    }
    close() { keyHandles.delete(this); }
}
export class RecoveryBundle {
    readonly id: string;
    #state?: State;
    private constructor(id: string, state: State) { this.id = id; this.#state = state; }
    #active() { if (!this.#state)
        throw bad(); return this.#state; }
    close() { this.#state = undefined; }
    exportEncrypted() { return this.#active().packet; }
    #manifest(file?: string) { const s=this.#active(), root=file===undefined||file===this.id?s.root:s.manifests.get(s.root)!.prior_bundles.find(p=>p.file_id===file)?.root_frame_id;if(!root)throw bad();const value=s.manifests.get(root);if(!value)throw bad();return {s,root,value}; }
    readSnapshot(file?: string) { const {s,value}=this.#manifest(file);return snapshot(value,s.frames,s.records); }
    getFileInventory(file?: string) { const {root,value}=this.#manifest(file);return {...metaOf(value),root_frame_id:root,frame_ids:[...value.frame_ids,root].sort(),prior_bundles:structuredClone(value.prior_bundles)}; }
    getSummary() { const s = this.#active(), m = s.manifests.get(s.root)!; return Object.freeze({ format: 'purity-wallet-recovery-bundle-summary-v3', bundle_id: this.id, ...metaOf(m), frames: s.frames.size, prior_bundles: m.prior_bundles.length, container_authenticated: true, native_history_validated: false, records_validated: false, runtime_restored: false, source_latestness_verified: false, funds_authorized: false, signing_authorized: false, broadcast_authorized: false, secret_exposure_authorized: false, inventory_release_authorized: false, receipt_authorized: false, recovery_reactivated: false }); }
    readLegacyFile(file: string) { const s = this.#active(); for (const f of s.frames.values())
        if (f.format === 'purity-wallet-recovery-legacy-frame-v3' && f.file_id === file)
            return f.packet; throw bad(); }
    async reconstructPrior(file: string) { const s = this.#active(), p = s.manifests.get(s.root)!.prior_bundles.find(p => p.file_id === file); if (!p)
        throw bad(); const m = s.manifests.get(p.root_frame_id); if (!m)
        throw bad(); const packet = serialize(p.root_frame_id, [...m.frame_ids, p.root_frame_id], s.frames); if (await hash(packet) !== file || this.#active() !== s)
        throw bad(); return packet; }
    static async open(packet: string, keyBytes: Uint8Array | RecoveryBundleKey, pins: WorkspacePins, options: {
        check?: () => void;
    } = {}): Promise<RecoveryBundle> {
        if (!(keyBytes instanceof RecoveryBundleKey) && (!(keyBytes instanceof Uint8Array) || keyBytes.length !== 32))
            throw bad();
        const handle=keyBytes instanceof RecoveryBundleKey?keyBytes:undefined, guard = options.check, check = () => { if (handle&&!keyHandles.has(handle)||guard?.() !== undefined)
            throw bad(); }, expected = { ...pins }, copy = keyBytes instanceof RecoveryBundleKey?undefined:new Uint8Array(keyBytes);
        try {
            check();
            const p = parse(packet, BUNDLE_MAX_BYTES);
            if (!exact(p, ['format', 'root_frame_id', 'frames']) || p.format !== 'purity-wallet-recovery-bundle-v3' || !id(p.root_frame_id) || !Array.isArray(p.frames) || p.frames.length > WORKSPACE_MAX_ROWS || !p.frames.length)
                throw bad();
            const k = handle?keyHandles.get(handle)!:await keys(copy!, check), frames = new Map<string, Frame>(), records = new Map<string, RecordValue>(), manifests = new Map<string, Manifest>(), nonces = new Set<string>();
            let previous = '', plainBytes = 0;
            for (const row of p.frames) {
                check();
                if (!exact(row, ['id', 'value']) || !id(row.id) || row.id <= previous || await hash(canonicalJson(row.value)) !== row.id)
                    throw bad();
                previous = row.id;
                if (object(row.value) && row.value.format === 'purity-wallet-recovery-legacy-frame-v3') {
                    frames.set(row.id, row.value as unknown as Legacy);
                    continue;
                }
                const f = cipher(row.value), nonce = f.purpose + '/' + f.iv;
                if (nonces.has(nonce))
                    throw bad();
                nonces.add(nonce);
                const value = await decrypt(f, k, check);
                plainBytes += encoder.encode(canonicalJson(value)).length;
                if (plainBytes > BUNDLE_MAX_PLAINTEXT_BYTES)
                    throw bad();
                if (f.purpose === 'manifest')
                    manifests.set(row.id, manifest(value, expected));
                else {
                    if (!exact(value, ['format', 'key', 'value']) || value.format !== 'purity-wallet-recovery-bundle-record-v3' || typeof value.key !== 'string' || encoder.encode(value.key).length > 1024)
                        throw bad();
                    records.set(row.id, value as unknown as RecordValue);
                }
                frames.set(row.id, f);
            }
            const root = manifests.get(p.root_frame_id);
            if (!root || !same([...frames.keys()].filter(f => f !== p.root_frame_id), root.frame_ids))
                throw bad();
            for (const [id, f] of frames)
                if (f.format === 'purity-wallet-recovery-legacy-frame-v3')
                    frames.set(id, await legacy(f, k, root, check));
            const visited = new Map<string, Set<string>>(), visiting = new Set<string>();
            const walk = async (rootId: string): Promise<Set<string>> => {
                check();
                const known = visited.get(rootId);
                if (known)
                    return known;
                if (visiting.has(rootId) || visiting.size > 128)
                    throw bad();
                visiting.add(rootId);
                const m = manifests.get(rootId);
                if (!m || !owner(m, root) || m.frame_ids.includes(rootId))
                    throw bad();
                const snap = snapshot(m, frames, records), found = new Set<string>([rootId]);
                for (const table of tables)
                    for (const r of m[table])
                        if (r.ref !== null)
                            found.add(r.ref);
                for (const parent of m.prior_bundles) {
                    const old = manifests.get(parent.root_frame_id);
                    if (!old || old.frame_ids.length >= m.frame_ids.length)
                        throw bad();
                    const all = await walk(parent.root_frame_id);
                    for (const f of all)
                        found.add(f);
                    const oldPacket = serialize(parent.root_frame_id, all, frames);
                    if (oldPacket.length > BUNDLE_MAX_BYTES || await hash(oldPacket) !== parent.file_id)
                        throw bad();
                    for (const p of old.prior_bundles)
                        if (!m.prior_bundles.some(q => same(p, q)))
                            throw bad();
                    const oldSnap = snapshot(old, frames, records);
                    for (const table of tables)
                        for (const r of oldSnap[table]) {
                            const next = snap[table].find(q => q.key === r.key);
                            if (!next || (table === 'source_workspaces' || table === 'legacy_backups') && !same(next.value, r.value))
                                throw bad();
                        }
                }
                if (!same([...found].filter(f => f !== rootId).sort(), m.frame_ids))
                    throw bad();
                visiting.delete(rootId);
                visited.set(rootId, found);
                return found;
            };
            await walk(p.root_frame_id);
            if (visited.size !== manifests.size)
                throw bad();
            const fileId = await hash(packet);
            check();
            return new RecoveryBundle(fileId, { packet, meta: metaOf(root), root: p.root_frame_id, frames, records, manifests });
        }
        finally {
            copy?.fill(0);
        }
    }
    static async create(input: BundleSnapshot, keyBytes: Uint8Array | RecoveryBundleKey, options: {
        priors?: readonly RecoveryBundle[];
        check?: () => void;
    } = {}): Promise<RecoveryBundle> {
        if (!(keyBytes instanceof RecoveryBundleKey) && (!(keyBytes instanceof Uint8Array) || keyBytes.length !== 32))
            throw bad();
        const handle=keyBytes instanceof RecoveryBundleKey?keyBytes:undefined, copy = keyBytes instanceof RecoveryBundleKey?undefined:new Uint8Array(keyBytes);
        let result: RecoveryBundle | undefined;
        try {
            const guard = options.check, priors = [...(options.priors ?? [])], source = structuredClone(input), check = () => { if (handle&&!keyHandles.has(handle)||guard?.() !== undefined)
                throw bad(); for (const p of priors)
                p.#active(); };
            check();
            meta(source, source);
            if (!exact(source, ['source_workspace_id', 'archive_id', 'wallet_id', 'bitcoin_profile', 'purity_profile', ...tables]))
                throw bad();
            const k = handle?keyHandles.get(handle)!:await keys(copy!, check), frames = new Map<string, Frame>(), recordCache = new Map<string, string>(), nonceSet = new Set<string>(), priorMap = new Map<string, Prior>(), allRows = Object.fromEntries(tables.map(t => [t, new Map<string, unknown>()])) as Record<typeof tables[number], Map<string, unknown>>;
            for (const p of priors) {
                const s = p.#active();
                if (!owner(s.meta, source))
                    throw bad();
                for (const [id, f] of s.frames) {
                    const old = frames.get(id);
                    if (old && !same(old, f))
                        throw bad();
                    frames.set(id, structuredClone(f));
                    if (f.format === 'purity-wallet-recovery-frame-v3')
                        nonceSet.add(f.purpose + '/' + f.iv);
                }
                for (const desc of [...s.manifests.get(s.root)!.prior_bundles, { file_id: p.id, root_frame_id: s.root }]) {
                    const old = priorMap.get(desc.file_id);
                    if (old && !same(old, desc))
                        throw bad();
                    priorMap.set(desc.file_id, desc);
                }
                const old = p.readSnapshot();
                for (const table of tables)
                    for (const row of old[table]) {
                        const exists = allRows[table].get(row.key);
                        if ((table === 'source_workspaces' || table === 'legacy_backups') && allRows[table].has(row.key) && !same(exists, row.value))
                            throw bad();
                        allRows[table].set(row.key, table === 'source_workspaces' || table === 'legacy_backups' ? row.value : null);
                    }
            }
            for (const [id, f] of frames)
                if (f.format === 'purity-wallet-recovery-frame-v3' && f.purpose === 'record') {
                    const v = await decrypt(f, k, check);
                    recordCache.set(await hash(canonicalJson(v)), id);
                }
            let count = 0;
            for (const table of tables) {
                const entries = rows(source[table], table, source);
                count += entries.length;
                for (const row of entries) {
                    if ((table === 'source_workspaces' || table === 'legacy_backups') && allRows[table].has(row.key) && !same(allRows[table].get(row.key), row.value))
                        throw bad();
                    allRows[table].set(row.key, row.value);
                }
            }
            if (count > WORKSPACE_MAX_ROWS || !allRows.source_workspaces.has(source.source_workspace_id))
                throw bad();
            const add = async (value: Frame) => { const id = await hash(canonicalJson(value)); frames.set(id, value); if (frames.size >= WORKSPACE_MAX_ROWS)
                throw bad(); check(); return id; }, encrypt = async (purpose: Cipher['purpose'], value: unknown) => { const plain = encoder.encode(canonicalJson(value)); try {
                if (plain.length > (purpose === 'manifest' ? BUNDLE_MAX_MANIFEST_BYTES : BUNDLE_MAX_RECORD_BYTES))
                    throw bad();
                let iv: Uint8Array<ArrayBuffer> | undefined;
                for (let n = 0; n < 4; n++) {
                    const candidate = crypto.getRandomValues(new Uint8Array(12)), name = purpose + '/' + hex(candidate);
                    if (!nonceSet.has(name)) {
                        iv = candidate;
                        nonceSet.add(name);
                        break;
                    }
                }
                if (!iv)
                    throw bad();
                const ciphertext = hex(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(purpose), tagLength: 128 }, k[purpose], plain)));
                check();
                return add({ format: 'purity-wallet-recovery-frame-v3', purpose, iv: hex(iv), ciphertext });
            }
            finally {
                plain.fill(0);
            } };
            const m = { format: 'purity-wallet-recovery-bundle-manifest-v3', ...metaOf(source), prior_bundles: [...priorMap.values()].sort((a, b) => a.file_id < b.file_id ? -1 : 1) } as Manifest;
            for (const table of tables) {
                m[table] = [];
                for (const [key, value] of [...allRows[table]].sort(([a], [b]) => a < b ? -1 : 1)) {
                    check();
                    if (value === null) {
                        if (table === 'source_workspaces' || table === 'legacy_backups')
                            throw bad();
                        m[table].push({ key, ref: null });
                        continue;
                    }
                    let ref: string;
                    if (table === 'source_workspaces' || table === 'legacy_backups') {
                        const workspace = table === 'source_workspaces', file = workspace ? key : key.slice(8);
                        if (!exact(value, workspace ? ['format', 'id', 'workspace'] : ['format', 'id', 'backup']) || value.id !== file || value.format !== (workspace ? 'purity-wallet-recovery-workspace-quarantine-v1' : 'purity-wallet-recovery-lineage-quarantine-v1'))
                            throw bad();
                        const f: Legacy = { format: 'purity-wallet-recovery-legacy-frame-v3', kind: workspace ? 'workspace' : 'lineage', file_id: file, packet: value[workspace ? 'workspace' : 'backup'] as string };
                        await legacy(f, k, source, check);
                        ref = await add(f);
                    }
                    else {
                        const payload: RecordValue = { format: 'purity-wallet-recovery-bundle-record-v3', key, value }, digest = await hash(canonicalJson(payload)), known = recordCache.get(digest);
                        ref = known ?? await encrypt('record', payload);
                        recordCache.set(digest, ref);
                    }
                    m[table].push({ key, ref });
                }
            }
            m.frame_ids = [...frames.keys()].sort();
            manifest(m, source);
            const root = await encrypt('manifest', m), packet = serialize(root, frames.keys(), frames);
            if (packet.length > BUNDLE_MAX_BYTES || encoder.encode(packet).length > BUNDLE_MAX_BYTES)
                throw bad();
            check();
            result = await RecoveryBundle.open(packet, handle??copy!, source, { check });
            check();
            return result;
        }
        catch (e) {
            result?.close();
            throw e;
        }
        finally {
            copy?.fill(0);
        }
    }
}

import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
export async function bundleFromLineage(page, data) { const result = await page.evaluate(async (data) => { const { RecoveryBundle } = await import('/dist/wallet-recovery-bundle.js'), { lineageAad } = await import('/dist/wallet-recovery-lineage.js'), { canonicalJson } = await import('/dist/canonical.js'), bytes = s => Uint8Array.from(s.match(/../g), x => parseInt(x, 16)), rawKey = bytes(data.backup_hex ?? '57'.repeat(32)), key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']), e = JSON.parse(data.lineage), raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(e.iv), additionalData: lineageAad(e) }, key, bytes(e.ciphertext))); let h; try {
    const b = JSON.parse(new TextDecoder().decode(raw)), file = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data.lineage)))].map(n => n.toString(16).padStart(2, '0')).join(''), s = { source_workspace_id: e.source_workspace_id, archive_id: e.archive_id, wallet_id: e.wallet_id, bitcoin_profile: e.bitcoin_profile, purity_profile: e.purity_profile, source_workspaces: b.source_workspaces, legacy_backups: [...b.prior_backups, { key: 'lineage/' + file, value: { format: 'purity-wallet-recovery-lineage-quarantine-v1', id: file, backup: data.lineage } }].sort((a, b) => a.key < b.key ? -1 : 1), migration_rows: b.migration_rows, recovery_rows: b.recovery_rows, sdk_rows: b.sdk_rows };
    h = await RecoveryBundle.create(s, rawKey);
    return { bundle: h.exportEncrypted(), bundle_id: h.id, original_sdk: canonicalJson(b.sdk_rows) };
}
finally {
    h?.close();
    raw.fill(0);
    rawKey.fill(0);
} }, data); return { ...data, ...result }; }
export async function openBundleTarget(page, data) { const { openTakerTarget } = await import('./workspace-taker.mjs'); await openTakerTarget(page, data); await page.evaluate(async () => { const t = takerRecovery, bytes = s => Uint8Array.from(s.match(/../g), x => parseInt(x, 16)), backup = () => bytes(t.data.backup_hex ?? '57'.repeat(32)), unlock = () => bytes(t.data.unlock ?? '48'.repeat(32)), h = await t.m.BrowserWalletRecoveryLineage.import(t.data.settings, backup(), unlock(), t.data.bundle, t.w); window.bundleRecovery = { ...t, l: h, backup, unlock, route: [t.data.source, t.data.id], options: t.data.now ? t.options : { approve: () => true } }; }); }
export async function loadRecoveryBundleFile(page, packet) { const dir = await mkdtemp(join(tmpdir(), 'purity-bundle-')), file = join(dir, 'backup.json'); try {
    await writeFile(file, packet, { mode: 0o600 });
    await page.locator('#backup-restore-file').setInputFiles(file);
    const actual = await page.evaluate(async () => { const packet = await document.getElementById('backup-restore-file').files[0].text(); takerRecovery.data.bundle = packet; return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(packet)))].map(n => n.toString(16).padStart(2, '0')).join(''); });
    if (actual !== createHash('sha256').update(packet).digest('hex'))
        throw Error('backup file transport changed bytes');
}
finally {
    await rm(dir, { recursive: true, force: true });
} }

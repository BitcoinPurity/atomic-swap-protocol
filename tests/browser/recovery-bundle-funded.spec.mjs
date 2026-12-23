import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import { loadRecoveryBundleFile } from '../helpers/recovery-bundle.mjs';
import { test, expect } from '@playwright/test';
import { walletWatchServers } from '../helpers/wallet-watch-server.mjs';
import { fundedBootstrapLineage, openBootstrapTarget } from '../helpers/taker-bootstrap.mjs';
import { openTakerTarget } from '../helpers/workspace-taker.mjs';
for (const side of ['SELL', 'BUY'])
    for (const party of ['maker', 'taker'])
        test(`funded ${side}/${party} large backup exports v3 and preserves full state through two fresh devices`, async ({ page, context, browser }) => { test.setTimeout(900000); const service = await walletWatchServers(); let target, primary; try {
            const data = await fundedBootstrapLineage(page, context, service, side, party);
            target = await browser.newContext();
            const p = await target.newPage();
            await openBootstrapTarget(p, data);
            const first = await p.evaluate(async () => { const t = bootstrap, created = await t.l.migrateTakerSession(...t.route, { approve: () => true }), saved = await created.swap.withWriter(async (w) => (await w.read()).snapshot), { canonicalJson } = await import('/dist/canonical.js'), normal = structuredClone(saved); normal.state.recovery_only = true; delete normal.private_material.recovery_origin; delete normal.private_material.recovery_registrations; const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(normal))))].map(n => n.toString(16).padStart(2, '0')).join(''), packet = await t.l.exportBundle(); const summary = { exact: digest === t.data.digest, status: created.report.status, known: !!(saved.private_material.observed_secret || saved.private_material.observed_mempool_preimage), exposure: saved.state.secret_exposure_possible, funded: saved.state.funding_released, source: t.l.id, bytes: packet.length, legacy_bytes: t.data.lineage.length }; t.l.close(); t.h.close(); return { summary, packet }; });
            expect(first.summary).toMatchObject({ exact: true, status: 'completed', known: data.known, exposure: data.exposure, funded: true });
            expect(first.summary.legacy_bytes).toBeGreaterThan(67108864);
            await target.close();
            target = undefined;
            await context.close();
            let packet = first.packet, source = first.summary.source, previousSize = first.summary.bytes;
            const checks = [];
            for (let generation = 0; generation < 2; generation++) {
                target = await browser.newContext();
                const dest = await target.newPage();
                const { lineage, ordinary_workspace, ...small } = data;
                await openTakerTarget(dest, small);
                await loadRecoveryBundleFile(dest, packet);
                const r = await dest.evaluate(async ({ source, generation }) => { const t = takerRecovery, k = () => Uint8Array.from(t.data.backup_hex.match(/../g), x => parseInt(x, 16)), u = () => Uint8Array.from(t.data.unlock.match(/../g), x => parseInt(x, 16)), h = await t.m.BrowserWalletRecoveryLineage.import(t.data.settings, k(), u(), t.data.bundle, t.w), fetcher = fetch; let network = 0; globalThis.fetch = () => { network++; throw Error('recovery must stay offline'); }; try {
                    const view = await h.reviewTakerSession(source, t.data.id), created = await h.migrateTakerSession(source, t.data.id, { approve: () => true }), saved = await created.swap.withWriter(async (w) => (await w.read()).snapshot), normal = structuredClone(saved);
                    normal.state.recovery_only = true;
                    delete normal.private_material.recovery_origin;
                    delete normal.private_material.recovery_registrations;
                    const { canonicalJson } = await import('/dist/canonical.js'), digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(normal))))].map(n => n.toString(16).padStart(2, '0')).join(''), before = JSON.stringify(await created.swap.getRecoveryCheckpoint()), cold = await h.openMigratedTakerSession(source, t.data.id), coldSame = before === JSON.stringify(await cold.swap.getRecoveryCheckpoint()), next = await h.exportBundle(), stored = await t.read('purity-wallet-recovery-workspaces-v1', 'workspaces'), roots = stored.filter(r => r.value?.format === 'purity-wallet-recovery-bundle-quarantine-v3');
                    return { packet: next, source: h.id, summary: { generation, depth: view.lineage_depth, exact: digest === t.data.digest, known: !!(saved.private_material.observed_secret || saved.private_material.observed_mempool_preimage), exposure: saved.state.secret_exposure_possible, funded: saved.state.funding_released, status: created.report.status, coldSame, network, bytes: next.length, flatRoots: roots.length, noNestedPackets: roots.every(r => !('backup' in r.value)), funds: created.report.funds_authorized } };
                }
                finally {
                    globalThis.fetch = fetcher;
                    h.close();
                    t.h.close();
                } }, { source, generation });
                expect(r.summary).toMatchObject({ generation, depth: generation + 1, exact: true, known: data.known, exposure: data.exposure, funded: true, status: 'completed', coldSame: true, network: 0, noNestedPackets: true, funds: false });
                expect(r.summary.bytes - previousSize).toBeLessThan(16777216);
                expect(r.summary.flatRoots).toBe(generation + 1);
                checks.push(r.summary);
                packet = r.packet;
                source = r.source;
                previousSize = r.summary.bytes;
                await target.close();
                target = undefined;
            }
            await test.info().attach('public-funded-generations', { body: JSON.stringify({ side, initiator_party: party, first: first.summary, generations: checks }), contentType: 'application/json' });
        }
        catch (error) {
            primary = error;
            throw error;
        }
        finally {
            try {
                await target?.close();
            }
            catch (error) {
                if (!primary)
                    throw error;
                await test.info().attach('cleanup-error', { body: String(error), contentType: 'text/plain' });
            }
            try {
                await service.close();
            }
            catch (error) {
                if (!primary)
                    throw error;
                await test.info().attach('service-cleanup-error', { body: String(error), contentType: 'text/plain' });
            }
        } });
test('real 160MiB File input preserves bytes without one oversized automation argument', async ({ page }) => { test.setTimeout(120000); await loadTradingPage(page); await page.evaluate(() => window.takerRecovery = { data: {} }); await loadRecoveryBundleFile(page, 'x'.repeat(167772160)); expect(await page.evaluate(() => takerRecovery.data.bundle.length)).toBe(167772160); });

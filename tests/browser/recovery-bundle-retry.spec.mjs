import { test, expect } from '@playwright/test';
import { workspaceTakerSource } from '../helpers/workspace-taker.mjs';
import { unmigratedLineageSource } from '../helpers/taker-bootstrap.mjs';
import { bundleFromLineage, openBundleTarget } from '../helpers/recovery-bundle.mjs';
test('v3 durable prepared SDK failure requires explicit retry and an exact nonce predecessor', async ({ page, browser }) => { test.setTimeout(180000); const data = await bundleFromLineage(page, await unmigratedLineageSource(page, await workspaceTakerSource(page))), context = await browser.newContext(); try {
    const p = await context.newPage();
    await openBundleTarget(p, data);
    const r = await p.evaluate(async () => { const t = bundleRecovery, put = IDBObjectStore.prototype.put; let failed = false; IDBObjectStore.prototype.put = function (...args) { if (this.transaction.db.name === 'purity-swap-browser-v1')
        throw Error('SDK unavailable'); return put.apply(this, args); }; try {
        await t.l.migrateTakerSession(...t.route, t.options);
    }
    catch {
        failed = true;
    }
    finally {
        IDBObjectStore.prototype.put = put;
    } const absent = (await t.read('purity-swap-browser-v1', 'journals')).length === 0; let implicit = false, calls = 0; try {
        await t.l.migrateTakerSession(...t.route, { ...t.options, approve: () => { calls++; return true; } });
    }
    catch {
        implicit = true;
    } const requests = [], retry = await t.l.retryTakerSession(...t.route, { ...t.options, approve: q => { requests.push(q); return true; } }); t.l.close(); t.h.close(); return { failed, absent, implicit, calls, status: retry.report.status, attempts: retry.report.attempts.map(a => a.status), previous: requests[0].previous_attempt_nonce === retry.report.attempts[0].nonce, requests: requests.length }; });
    expect(r).toEqual({ failed: true, absent: true, implicit: true, calls: 0, status: 'completed', attempts: ['prepared', 'completed'], previous: true, requests: 1 });
}
finally {
    await context.close();
} });
test('v3 completion failure keeps cold prepared state and requires independently approved exact reconciliation', async ({ page, browser }) => { test.setTimeout(180000); const data = await bundleFromLineage(page, await unmigratedLineageSource(page, await workspaceTakerSource(page))), context = await browser.newContext(); try {
    const p = await context.newPage();
    await openBundleTarget(p, data);
    const r = await p.evaluate(async () => { const t = bundleRecovery, put = IDBObjectStore.prototype.put; let n = 0, failed = false; IDBObjectStore.prototype.put = function (value, key) { if (this.transaction.db.name === 'purity-wallet-recovery-workspaces-v1' && String(key).startsWith('session-migration/') && ++n === 2)
        throw Error('completion unavailable'); return put.call(this, value, key); }; try {
        await t.l.migrateTakerSession(...t.route, t.options);
    }
    catch {
        failed = true;
    }
    finally {
        IDBObjectStore.prototype.put = put;
    } const cold = await t.l.openMigratedTakerSession(...t.route, { clock: t.options.clock }), before = JSON.stringify(await t.read('purity-swap-browser-v1', 'journals')), declined = await t.l.reconcileTakerSession(...t.route, { ...t.options, approve: () => false }); let changed = false; try {
        await t.l.reconcileTakerSession(...t.route, { ...t.options, approve: async () => { await cold.swap.withWriter(async () => { }); return true; } });
    }
    catch {
        changed = true;
    } const after = JSON.stringify(await t.read('purity-swap-browser-v1', 'journals')), result = await t.l.reconcileTakerSession(...t.route, t.options); t.l.close(); t.h.close(); return { failed, cold: cold.report.status, declined: declined === null, changed, epochChanged: before !== after, status: result.report.status, same: after === JSON.stringify(await t.read('purity-swap-browser-v1', 'journals')) }; });
    expect(r).toEqual({ failed: true, cold: 'prepared', declined: true, changed: true, epochChanged: true, status: 'completed', same: true });
}
finally {
    await context.close();
} });
test('both new full exporters capture queued cancellation and close without returning or changing source data', async ({ page, browser }) => { test.setTimeout(180000); const data = await bundleFromLineage(page, await unmigratedLineageSource(page, await workspaceTakerSource(page))), context = await browser.newContext(); try {
    const p = await context.newPage();
    await openBundleTarget(p, data);
    const r = await p.evaluate(async () => { const t = bundleRecovery, before = JSON.stringify(await t.read('purity-wallet-recovery-workspaces-v1', 'workspaces')), out = []; for (const [h, kind] of [[t.h, 'Workspace'], [t.l, 'Lineage']]) {
        let enter, release;
        const ready = new Promise(r => enter = r), held = navigator.locks.request('Purity/WalletRecovery' + kind + '/' + h.id, async () => { enter(); await new Promise(r => release = r); });
        await ready;
        const stop = new AbortController(), options = { signal: stop.signal }, call = () => kind === 'Workspace' ? h.exportBundle(t.w, options) : h.exportBundle(options), pending = call().then(() => false, () => true);
        options.signal = new AbortController().signal;
        stop.abort();
        const cancelled = await pending, closing = call().then(() => false, () => true);
        h.close();
        const closed = await closing;
        release();
        await held;
        out.push({ cancelled, closed });
    } return { out, unchanged: before === JSON.stringify(await t.read('purity-wallet-recovery-workspaces-v1', 'workspaces')), sdk: (await t.read('purity-swap-browser-v1', 'journals')).length }; });
    expect(r).toEqual({ out: [{ cancelled: true, closed: true }, { cancelled: true, closed: true }], unchanged: true, sdk: 0 });
}
finally {
    await context.close();
} });
test('v3 existing SDK rejects before approval and a changed frame during approval preserves the target and intent boundary', async ({ page, browser }) => { test.setTimeout(180000); const data = await bundleFromLineage(page, await unmigratedLineageSource(page, await workspaceTakerSource(page))), context = await browser.newContext(); try {
    const p = await context.newPage();
    await openBundleTarget(p, data);
    const r = await p.evaluate(async () => { const t = bundleRecovery, view = await t.l.reviewTakerSession(...t.route, t.options), rows = () => t.read('purity-wallet-recovery-workspaces-v1', 'workspaces'), before = JSON.stringify(await rows()); await t.write('purity-swap-browser-v1', 'journals', view.namespace, { opaque: true }); let existing = false, calls = 0; try {
        await t.l.migrateTakerSession(...t.route, { ...t.options, approve: () => { calls++; return true; } });
    }
    catch {
        existing = true;
    } const noIntent = before === JSON.stringify(await rows()); await t.write('purity-swap-browser-v1', 'journals', view.namespace, null, 'delete'); const frame = (await rows()).find(r => r.key.startsWith('bundle-frame/')); let changed = false; try {
        await t.l.migrateTakerSession(...t.route, { ...t.options, approve: async () => { await t.write('purity-wallet-recovery-workspaces-v1', 'workspaces', frame.key, { ...frame.value, value: { changed: true } }); return true; } });
    }
    catch {
        changed = true;
    } const sdk = (await t.read('purity-swap-browser-v1', 'journals')).length, marker = (await rows()).some(r => r.key.startsWith('session-migration/' + t.l.id + '/')); await t.write('purity-wallet-recovery-workspaces-v1', 'workspaces', frame.key, frame.value); const result = await t.l.migrateTakerSession(...t.route, t.options); t.l.close(); t.h.close(); return { existing, calls, noIntent, changed, sdk, marker, clean: result.report.status === 'completed' && result.report.attempts.length === 1 }; });
    expect(r).toEqual({ existing: true, calls: 0, noIntent: true, changed: true, sdk: 0, marker: false, clean: true });
}
finally {
    await context.close();
} });

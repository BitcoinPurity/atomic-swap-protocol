import type { BrowserWalletRecoveryLineage } from './local-wallet.js';
import type { WalletWatchConfigs } from './wallet-ready.js';
import { refundDraft, refundFeePolicy } from './wallet-refund-form.js';
import { signingUint } from './wallet-signing.js';
import { approveRecoveryAction } from './wallet-recovery-ui.js';
import {assertInstalledProtectionIdentity as assertInstalledRefundIdentity,type InstalledIdentity as Identity} from './wallet-installed-identity.js';
export {assertInstalledRefundIdentity};
type Candidate = {
    context: string;
    txid: string;
    wtxid: string;
    fee_sat: string;
    leg: string;
};
export function mountInstalledRefundUI(host: {
    source: () => BrowserWalletRecoveryLineage | undefined;
    sessions: () => {
        id: string;
        label: string;
    }[];
    busy: () => boolean;
    configs: () => WalletWatchConfigs;
    run: (action: (signal: AbortSignal, check: () => void) => Promise<void>) => Promise<void>;
    cancel: () => void;
    progress: () => void;
}) {
    const field = (name: string) => document.getElementById('backup-refund-' + name) as HTMLInputElement, button = (name: string) => document.getElementById('backup-refund-' + name) as HTMLButtonElement, output = (name: string) => document.getElementById('backup-refund-' + name)!, sessions = field('session') as unknown as HTMLSelectElement, choices = field('candidate') as unknown as HTMLSelectElement;
    let identity: Identity | undefined, candidate: Candidate | undefined;
    const captions: Record<string, [
        string,
        string
    ]> = { STAGE_EMERGENCY_REFUND: ['Prepare to install the wallet for refund.', 'I’m just preparing my own refunds of frozen funds.; Not yet signed or sent. '], SIGN_RECOVERY_REFUND: ['Sign the original refund for installation of the wallet', 'Sign only this original refund template for me; Private key left on the machine without disclosure of transactions or secrets. '], DISCLOSE_RECOVERY_REFUND: ['Disclosure of original refunds for installation wallets', 'Allows the submission of the original refund to selected Electrum service after independent approval of broadcast. '], BROADCAST_EMERGENCY_REFUND: ['Original refund for broadcast installation wallet', 'Independently approve the original refund.; Service acceptance does not amount to chain recognition or release of inventory. '] };
    function refresh() { const source = host.source(), items = source ? host.sessions() : [], ids = [...new Set(items.map(s => s.id))]; if (Array.from(sessions.options).slice(1).map(o => o.value).join() !== ids.join()) {
        sessions.replaceChildren(new Option('Visible selection of the original session', ''));
        for (const id of ids)
            sessions.add(new Option(items.find(s => s.id === id)!.label, id));
    } const selected = !!source && ids.includes(sessions.value), busy = host.busy(); sessions.disabled = busy || !source; button('history').disabled = busy || !selected; button('stage').disabled = busy || !selected || !identity; choices.disabled = busy || !candidate; button('send').disabled = busy || !candidate || choices.value !== candidate.context || !identity; }
    function clearCandidate() { candidate = undefined; choices.replaceChildren(new Option('Approving history to make an explicit choice of my own refund', '')); output('result').textContent = ''; }
    function clear() { identity = undefined; clearCandidate(); sessions.value = ''; output('records').textContent = ''; output('status').textContent = 'No original refund selected for installation of wallet; No Send Permissions. '; }
    function showHistory(value: Readonly<Record<string, unknown>>, source: BrowserWalletRecoveryLineage, id: string) { const expected = identity ?? { source_id: source.id, installation_id: value.installation_id as string, wallet_id: value.wallet_id as string, session_id: id }; assertInstalledRefundIdentity(value, expected); if (value.recovery_only !== true || value.recovery_reactivated !== false)
        throw Error('Isolation doesn’t match.'); identity = Object.freeze({ ...expected }); clearCandidate(); output('records').textContent = JSON.stringify(value); const sdk = value.sdk as {
        candidates: Candidate[];
    }, signatures = value.signatures as {
        status: string;
        sdk_found: boolean;
        candidate_context: string;
        txid: string;
    }[], latest = sdk.candidates.at(-1); if (latest && signatures.some(s => s.status !== 'intent' && s.sdk_found && s.candidate_context === latest.context && s.txid === latest.txid)) {
        candidate = Object.freeze({ ...latest });
        choices.add(new Option('In person. ' + latest.leg + ' Leg refund. ' + latest.txid + ' :: Costs ' + latest.fee_sat, latest.context));
    } }
    function perform(action: (source: BrowserWalletRecoveryLineage, id: string, signal: AbortSignal, check: () => void) => Promise<void>) { const source = host.source(), id = sessions.value; if (!source || !id)
        return; void host.run(async (signal, check) => { try {
        await action(source, id, signal, check);
        check();
    }
    catch (error) {
        if (!signal.aborted) {
            identity = undefined;
            clearCandidate();
            output('status').textContent = 'Refund not completed; Retention of original intent, signed originals and transactions that may have been disclosed. Authenticate history without automatically re-signing, sending or releasing stocks. ';
        }
        throw error;
    } }); }
    async function approve(request: Readonly<Record<string, unknown>>, expected: Identity, operation: string, signal: AbortSignal, check: () => void) { check(); assertInstalledRefundIdentity(request, expected); if (request.operation !== operation)
        throw Error('Refund approvals do not match.'); const [title, note] = captions[operation]; return approveRecoveryAction(request, signal, { title, note }); }
    button('history').onclick = () => { clearCandidate(); perform(async (source, id, signal, check) => { output('status').textContent = 'Authentication of installation source and refund history; Do not sign or send. '; const value = await source.readInstalledRefundHistory(id, { signal }); check(); if (!value)
        throw Error('No Refund History'); showHistory(value, source, id); output('status').textContent = 'Refund history authenticated; Candidates are not automatically selected, regular wallets remain locked. '; }); };
    button('stage').onclick = () => { const expected = identity; if (!expected)
        return; clearCandidate(); perform(async (source, id, signal, check) => { const parameters = refundDraft({ fee_sat: field('fee_sat').value, local_fee_cap: field('local_fee_cap').value, local_min_net_amount: field('local_min_net_amount').value }), configs = host.configs(); output('status').textContent = 'Checking original funds and refund terms.; Preparation and signature require separate approval. '; host.progress(); const result = await source.stageInstalledRefund(id, configs, { parameters, signal, approve_stage: (q, s) => approve(q, expected, 'STAGE_EMERGENCY_REFUND', s, check), approve_sign: (q, s) => approve(q, expected, 'SIGN_RECOVERY_REFUND', s, check) }); check(); if (!result) {
        output('status').textContent = 'Declined this refund preparation or signing; the original records are kept. Re-authenticate the history first. ';
        identity = undefined;
        return;
    } assertInstalledRefundIdentity(result, expected); const history = await source.readInstalledRefundHistory(id, { signal }); check(); if (!history)
        throw Error('No Refund History'); showHistory(history, source, id); output('result').textContent = JSON.stringify(result); output('status').textContent = 'Original refund candidate saved; Not disclosed or broadcast. Please select clearly and independently for sending. '; }); };
    button('send').onclick = () => { const chosen = candidate, expected = identity; if (!chosen || !expected || choices.value !== chosen.context)
        return; clearCandidate(); perform(async (source, id, signal, check) => { const fee_policy = refundFeePolicy({ target_blocks: field('target_blocks').value, min_sat_per_kvb: field('min_sat_per_kvb').value, max_sat_per_kvb: field('max_sat_per_kvb').value, require_estimate: field('require_estimate').checked }), max_fee_sat = field('max_fee_sat').value; signingUint(max_fee_sat); const configs = host.configs(); output('status').textContent = 'Checking the selected refunds; Disclosures are approved separately from broadcast, and transactions may have been disseminated after disclosure. '; host.progress(); const result = await source.sendInstalledRefund(id, configs, { fee_policy, max_fee_sat, signal, approve_disclose: (q, s) => { if (q.candidate_context !== chosen.context || q.txid !== chosen.txid || q.wtxid !== chosen.wtxid || q.fee_sat !== chosen.fee_sat)
            throw Error('Selected refund parameters changed'); return approve(q, expected, 'DISCLOSE_RECOVERY_REFUND', s, check); }, approve_broadcast: (q, s) => { const review = q.review as Record<string, unknown>; if (review?.candidate_context !== chosen.context || review.txid !== chosen.txid)
            throw Error('Refunds for selected broadcasts have changed.'); return approve(q, expected, 'BROADCAST_EMERGENCY_REFUND', s, check); } }); check(); identity = undefined; output('result').textContent = result ? JSON.stringify(result) : ''; if (result)
        assertInstalledRefundIdentity(result, expected); output('status').textContent = !result ? 'Declined this disclosure or broadcast; the original records are kept. Re-authenticate the history first. ' : ((result as Record<string, unknown>).result as {
        state: string;
    }).state === 'accepted' ? 'Service reported receipt; It doesn’t yet represent the final confirmation or refund on the chain. Please certify the historical check results. ' : ((result as Record<string, unknown>).result as {
        state: string;
    }).state === 'unknown' ? 'The results are unknown.; Transactions may have been disclosed or broadcast. Keep the original, authenticate history first and not retry automatically. ' : 'Services not reported for receipt; Keep the original, authenticate the history check and not automatically retry. '; }); };
    sessions.onchange = () => { host.cancel(); identity = undefined; clearCandidate(); output('records').textContent = ''; output('status').textContent = 'Session Selected; Authenticate installation source and refund history first. '; refresh(); };
    choices.onchange = () => { host.cancel(); output('result').textContent = ''; output('status').textContent = choices.value ? 'I’ve made an obvious choice of my original refund.; Sending is still subject to independent approval. ' : 'No refunds to be sent were selected. '; refresh(); };
    for (const name of ['fee_sat', 'local_fee_cap', 'local_min_net_amount', 'target_blocks', 'min_sat_per_kvb', 'max_sat_per_kvb', 'max_fee_sat', 'require_estimate'])
        field(name).addEventListener('input', () => { host.cancel(); identity = undefined; clearCandidate(); output('status').textContent = 'Cost parameters changed; To-do and candidate withdrawal, first re-accredit history. '; refresh(); });
    for (const asset of ['bitcoin', 'purity'])
        document.getElementById('balance-' + asset + '-profile')!.addEventListener('input', () => { host.cancel(); identity = undefined; clearCandidate(); output('records').textContent = ''; output('status').textContent = 'Chain configuration changed; Re-accreditation of origin and history. '; refresh(); });
    clear();
    refresh();
    return { clear, refresh };
}

import {test, expect} from '@playwright/test';
import {archivedPublicSpendSources} from '../helpers/archive-observation.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {walletWatchServers} from '../helpers/wallet-watch-server.mjs';
import {fundedWorkspaceOrderSource} from '../helpers/workspace-funded-order.mjs';

async function restoreMaker(browser, baseURL, data, source) {
  const context = await browser.newContext({baseURL, storageState:{cookies:[],origins:[]}});
  try {
    const page = await context.newPage();
    await page.route('**/dist/trading.js', route => route.abort());
    await loadTradingPage(page, baseURL);
    return await page.evaluate(async ({data, source}) => {
      const w = await import('/wasm/purity_wasm.js');
      await w.default();
      const {BrowserWalletRecoveryWorkspace:Workspace, BrowserWalletRecoveryLineage:Lineage} =
        await import('/dist/local-wallet.js');
      const {RecoveryBundle} = await import('/dist/wallet-recovery-bundle.js');
      const {canonicalJson} = await import('/dist/canonical.js');
      const backup = new Uint8Array(32).fill(84);
      const key = Uint8Array.from(data.unlock.match(/../g), x => parseInt(x,16));
      const fresh = (await indexedDB.databases()).length === 0 && !localStorage.length && !sessionStorage.length;
      const fetcher = fetch, socket = WebSocket, transaction = IDBDatabase.prototype.transaction;
      let network = 0, signs = 0, writes = 0, approvals = 0, handle, bundle;
      const deny = () => { network++; throw Error('isolated maker recovery cannot access the network'); };
      globalThis.fetch = deny;
      globalThis.WebSocket = new Proxy(socket, {construct:deny});
      const verifier = {...w};
      for (const name of ['sign_wallet_swap_funding','sign_wallet_swap_spend','sign_wallet_funding_fee'])
        verifier[name] = () => { signs++; throw Error('isolated maker recovery cannot sign a spend'); };
      try {
        if (!fresh) throw Error('maker recovery requires a blank profile');
        const workspace = !source.path.length;
        const Store = workspace ? Workspace : Lineage;
        handle = await Store.import(data.settings, backup, key, source.packet, verifier);
        const file = handle.id;
        const origin = workspace ? file : source.path.at(-1);
        const route = workspace ? [data.parent, data.order, verifier] : [origin, data.parent, data.order];
        const directory = workspace ? await handle.listOrderGroups(verifier) : await handle.listOrderGroups();
        const candidate = directory.groups.find(g => g.parent_session_id === data.parent && g.order_id === data.order);
        const directoryExact = candidate?.status === 'candidate' && candidate.source_file_id === origin &&
          canonicalJson(candidate.session_ids) === canonicalJson([data.sessionId]);
        const reviewed = workspace ? null : await handle.reviewOrderGroup(...route);
        const pathExact = workspace || canonicalJson(reviewed.validated_migration_ids) === canonicalJson(source.path);
        const migrated = await handle.migrateOrderGroup(...route, {approve:request => {
          if (request.workspace_id !== file || request.wallet_id !== data.walletId ||
              request.parent_session_id !== data.parent || request.order_id !== data.order ||
              canonicalJson(request.session_ids) !== canonicalJson([data.sessionId]))
            throw Error('approval belongs to a different source or order group');
          approvals++;
          return true;
        }});
        const {group} = migrated;
        if (group.swaps.length !== 1) throw Error('unexpected maker group membership');
        const swap = group.swaps[0].swap;
        const saved = await swap.withWriter(async writer => (await writer.read()).snapshot);
        const normal = structuredClone(saved);
        normal.state.recovery_only = true;
        delete normal.private_material.recovery_origin;
        delete normal.private_material.recovery_registrations;
        const digest = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))]
          .map(byte => byte.toString(16).padStart(2,'0')).join('');
        const stateExact = await digest(canonicalJson(normal)) === data.normalized_digest;
        const order = await group.order.read();
        const ledgerDigest = await digest(order.ledger_json);
        const checkpoint = await swap.getRecoveryCheckpoint();
        const successor = workspace ? await handle.exportLineage(verifier) :
          source.predecessor ? null : await handle.exportBundle();
        if (source.predecessor) bundle = await RecoveryBundle.open(source.packet, backup, data.settings);
        const predecessorExact = !bundle || bundle.readLegacyFile(origin) === source.predecessor;
        handle.close();
        IDBDatabase.prototype.transaction = function(stores, mode, ...args) {
          if (mode !== undefined && mode !== 'readonly') { writes++; throw Error('cold maker recovery attempted a write'); }
          return transaction.call(this,stores,mode,...args);
        };
        handle = await Store.open(file, data.settings, backup, key, verifier);
        const cold = await handle.openMigratedOrderGroup(...route);
        const coldSame = canonicalJson(await cold.group.swaps[0].swap.getRecoveryCheckpoint()) === canonicalJson(checkpoint) &&
          canonicalJson(await cold.group.order.read()) === canonicalJson(order);
        const flags = ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized',
          'inventory_release_authorized','receipt_authorized','recovery_reactivated'];
        const noAuthority = [migrated.report,cold.report,group,cold.group].every(row => flags.every(flag => row[flag] === false));
        return {file, successor, proof:{
          fresh, directoryExact, pathExact, stateExact, ledgerDigest, predecessorExact, coldSame, noAuthority,
          orderSource:migrated.report.order_source,
          funded:saved.state.funding_released, role:saved.state.role, exposure:saved.state.secret_exposure_possible,
          known:!!(saved.private_material.observed_secret||saved.private_material.observed_mempool_preimage),
          isolated:saved.state.recovery_only && order.recovery_only,
          complete:migrated.report.status === 'completed' && cold.report.status === 'completed',
          packetExact:await handle.exportEncrypted() === source.packet, network, signs, writes, approvals,
        }};
      } finally {
        handle?.close();
        bundle?.close();
        backup.fill(0);
        key.fill(0);
        globalThis.fetch = fetcher;
        globalThis.WebSocket = socket;
        IDBDatabase.prototype.transaction = transaction;
      }
    }, {data, source});
  } finally {
    await context.close();
  }
}

for (const side of ['SELL','BUY']) for (const initiator of ['maker','taker']) {
  test(`funded maker ${side}/${initiator} restores ledger and projection through v1 and v3 in blank profiles`, async ({page,context,browser,baseURL}, testInfo) => {
    test.setTimeout(420000);
    const service = await walletWatchServers();
    let original, originalLedgerDigest;
    try {
      await archivedPublicSpendSources(page, context, service, side, initiator, fixture => { original = fixture; });
      const actor = original.parties.maker;
      const sources = [];
      await original.hold(async () => {
        originalLedgerDigest = await original.pages.maker.evaluate(async ({actor, parent}) => {
          const verifier = await import('/wasm/purity_wasm.js');
          await verifier.default();
          const {BrowserLocalWallet} = await import('/dist/local-wallet.js');
          const settings = JSON.parse(localStorage.getItem('purity-trading-public-v1'));
          const key = Uint8Array.from(actor.unlock.match(/../g), x => parseInt(x,16));
          let wallet;
          try {
            wallet = await BrowserLocalWallet.open(actor.id, settings, key, verifier);
            const {ledger_json} = await wallet.getMakerState(parent);
            const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ledger_json));
            return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,'0')).join('');
          } finally {
            wallet?.close();
            key.fill(0);
          }
        }, {actor, parent:actor.session.maker_origin.parent_session_id});
        for (const projected of [false,true]) sources.push(await fundedWorkspaceOrderSource(original.pages.maker,actor,projected));
      });
      const proofs = [];
      for (const [index, input] of sources.entries()) {
        const data = {...input, walletId:actor.id, sessionId:actor.session.session_id};
        const workspace = await restoreMaker(browser,baseURL,data,{packet:data.packet,path:[]});
        expect(JSON.parse(workspace.successor).format).toBe('purity-wallet-recovery-lineage-v1');
        const legacy = await restoreMaker(browser,baseURL,data,{packet:workspace.successor,path:[workspace.file]});
        expect(JSON.parse(legacy.successor).format).toBe('purity-wallet-recovery-bundle-v3');
        const successor = await restoreMaker(browser,baseURL,data,{
          packet:legacy.successor,path:[workspace.file,legacy.file],predecessor:workspace.successor,
        });
        const expected = {
          fresh:true, directoryExact:true, pathExact:true, stateExact:true, ledgerDigest:originalLedgerDigest,
          predecessorExact:true, coldSame:true, noAuthority:true, funded:true, role:data.role, exposure:data.exposed,
          known:data.secretKnown, isolated:true, complete:true, packetExact:true, network:0, signs:0, writes:0, approvals:1,
        };
        const originalOrderSource = index === 0 ? 'wallet-ledger' : 'sdk-projection';
        expect(workspace.proof).toEqual({...expected,orderSource:originalOrderSource});
        expect(legacy.proof).toEqual({...expected,orderSource:'sdk-projection'});
        expect(successor.proof).toEqual({...expected,orderSource:'sdk-projection'});
        proofs.push({originalOrderSource, workspace:workspace.proof, legacy:legacy.proof, successor:successor.proof});
      }
      await testInfo.attach('funded-maker-v1-and-v3-cold',{
        body:JSON.stringify({side,initiator,proofs}), contentType:'application/json',
      });
    } finally {
      await original?.otherContext?.close();
      await context.close();
      await service.close();
    }
  });
}

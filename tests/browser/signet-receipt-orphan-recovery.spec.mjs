import {test, expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {installReceiptTransport} from '../helpers/signet-receipt-transport.mjs';
import {installPublicTransfer} from '../helpers/signet-public-transfer.mjs';
import {installPublication, publicationRelay} from '../helpers/signet-publication-relay.mjs';

test.setTimeout(90000);

const cases = [
  {label:'proposal', record:'receipt-proposal', transport:'proposal', install:installReceiptTransport},
  {label:'public envelope', record:'public-private', transport:'private', install:installPublicTransfer},
  {label:'public signature after private transfer', record:'public-receipt', transport:'private', install:installPublicTransfer},
  {label:'public signature after publication', record:'public-receipt', transport:'publication', install:installPublication},
];

for (const {label, record, transport, install} of cases) {
  test(`Signet ${label} cannot be recreated with retained orphan transport`, async ({page, browser}) => {
    await install(page);
    const relay = await publicationRelay({mailbox:true});
    try {
      const source = await page.evaluate(async ({record,transport,relay}) => {
        const h = window.settlementHarness;
        const isProposal = transport === 'proposal';
        const operation = isProposal ? h.receiptRow.operation_nonce : h.publicRow.operation_nonce;
        const deliver = {
          proposal: () => h.wallet.sendSwapReceiptProposal(h.trade,operation,[relay],() => true),
          private: () => h.wallet.sendSwapPublicReceiptPrivate(h.trade,operation,[relay],() => true),
          publication: () => h.publishReceipt([relay]),
        }[transport];
        const read = {
          proposal: () => h.wallet.getSwapReceiptDeliveries(h.trade),
          private: () => h.wallet.getSwapPublicReceiptPrivateDeliveries(h.trade),
          publication: () => h.wallet.getSwapPublicReceiptPublications(h.trade),
        }[transport];
        const sourceSlot = `${record}/${h.wallet.id}/${h.trade}/${operation}`;
        try {
          const delivery = await deliver();
          const originalHistory = await read();
          const original = (await h.inputAccess.rows()).find(([slot]) => slot === sourceSlot)[1];
          const db = await new Promise((resolve,reject) => {
            const request = indexedDB.open('purity-signet-wallet-v1');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          try {
            await new Promise((resolve,reject) => {
              const tx = db.transaction('funding','readwrite',{durability:'strict'});
              tx.objectStore('funding').delete(sourceSlot);
              tx.oncomplete = resolve;
              tx.onabort = () => reject(tx.error);
            });
          } finally { db.close(); }
          const backupKey = new Uint8Array(32).fill(53);
          const orphan = await h.wallet.exportRecoveryBackup(backupKey);
          const id = h.wallet.id;
          h.wallet.close();
          h.wallet = await h.W.open(id,h.unlock,isProposal ? h.proposalProvider : h.transferProvider);
          const before = await h.inputAccess.digest();
          const signer = isProposal ? h.proposal : h.publicReceipt;
          const signaturesBefore = signer.signs;
          const signersBefore = signer.owners.length;
          const sealsBefore = h.transfer?.seals ?? 0;
          const rejectedHistory = await read().then(() => false, () => true);
          let approvals = 0;
          const approve = () => { approvals++; return true; };
          const recreate = {
            'receipt-proposal': () => h.wallet.signSwapReceiptProposal(h.trade,h.readers,h.policy,h.isolationPolicy,'1',approve),
            'public-private': () => h.wallet.prepareSwapPublicReceiptPrivate(h.trade,operation),
            'public-receipt': () => h.wallet.signSwapPublicReceipt(h.trade,h.publicReceipt.peer,h.readers,h.policy,h.isolationPolicy,'1',approve,approve),
          }[record];
          const recreated = await recreate().then(() => true, () => false);
          const unchanged = before === await h.inputAccess.digest();
          await h.inputAccess.writeRow(sourceSlot,original);
          const restoredHistory = await read();
          const valid = await h.wallet.exportRecoveryBackup(backupKey);
          return {orphan,valid,now:Date.now(),trade:h.trade,delivery,originalHistory,restoredHistory,rejectedHistory,recreated,unchanged,approvals,
            newSignatures:signer.signs-signaturesBefore,newSigners:signer.owners.length-signersBefore,newEnvelopes:(h.transfer?.seals ?? 0)-sealsBefore};
        } finally { h.wallet.close(); h.inputAccess.close(); }
      },{record,transport,relay:relay.url});
      const publication = transport === 'publication';
      const attempts = publication ? source.originalHistory.attempts : source.originalHistory;
      const statuses = publication ? ['accepted','accepted'] : ['accepted'];
      expect(source.delivery.accepted).toBe(statuses.length);
      expect(attempts.map(row => row.status)).toEqual(statuses);
      if (publication) expect(source.originalHistory.publications).toHaveLength(1);
      expect(source).toMatchObject({restoredHistory:source.originalHistory,rejectedHistory:true,recreated:false,unchanged:true,approvals:0,newSignatures:0,newSigners:0,newEnvelopes:0});
      for (const orphan of [true,false]) {
        const context = await browser.newContext();
        try {
          const target = await context.newPage();
          await loadTradingPage(target);
          await target.clock.setFixedTime(new Date(source.now));
          const result = await target.evaluate(async ({packet,trade,transport}) => {
            const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
            await wasm.default();
            const wallet = await Wallet.restoreRecoveryBackup(packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(54),wasm);
            try {
              const read = {
                proposal: () => wallet.getSwapReceiptDeliveries(trade),
                private: () => wallet.getSwapPublicReceiptPrivateDeliveries(trade),
                publication: () => wallet.getSwapPublicReceiptPublications(trade),
              }[transport];
              const history = await read().then(value => ({value}), () => ({rejected:true}));
              return {readonly:wallet.recoveryOnly,history};
            } finally { wallet.close(); }
          },{packet:orphan ? source.orphan : source.valid,trade:source.trade,transport});
          expect(result).toEqual({readonly:true,history:orphan ? {rejected:true} : {value:source.originalHistory}});
        } finally { await context.close(); }
      }
    } finally { await relay.close(); }
  });
}

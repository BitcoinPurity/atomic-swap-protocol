import {expect,test} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {captureBrowserDownload} from '../helpers/browser-download.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

const field = (page,name) => page.locator('#signet-wallet-' + name);
const walletStatus = page => page.getByRole('status',{name:'Signet Wallet Status',exact:true});

async function openPanel(page) {
  await loadTradingPage(page);
  await page.locator('#signet-wallet-panel > summary').press('Enter');
}

async function makeBackup(page,recovery) {
  return page.evaluate(async recovery => {
    const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
    await wasm.default();
    const wallet = await Wallet.create(new Uint8Array(32).fill(70),wasm);
    const key = new Uint8Array(32).fill(71);
    try {
      return recovery ? await wallet.exportRecoveryBackup(key) : await wallet.exportBackup(key);
    } finally { wallet.close(); }
  },recovery);
}

async function chooseFile(page,packet,recovery,key = '47') {
  await field(page,'key').fill('48'.repeat(32));
  await field(page,'backup-key').fill(key.repeat(32));
  await field(page,recovery ? 'recovery-file' : 'file').setInputFiles({
    name:'wallet.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(packet)),
  });
  await field(page,'retained').check();
}

test('Signet keyboard create, lock and reopen focus the result and unlock field',async ({page}) => {
  await openPanel(page);
  const status = walletStatus(page), unlock = field(page,'key');
  await unlock.fill('48'.repeat(32));
  await field(page,'retained').check();
  await field(page,'create').press('Enter');
  await expect(status).toContainText('Signet wallet unlocked');
  await expect(status).toBeFocused();
  await field(page,'lock').press('Enter');
  await expect(unlock).toBeFocused();
  await unlock.fill('48'.repeat(32));
  await field(page,'open').press('Enter');
  await expect(status).toContainText('Signet wallet unlocked');
  await expect(status).toBeFocused();
});

for (const recovery of [false,true]) {
  test(`Signet keyboard ${recovery ? 'journal' : 'seed'} restore focuses failure and successful recovery`,async ({page,browser},info) => {
    await loadTradingPage(page);
    const packet = await makeBackup(page,recovery), width = recovery ? 320 : 1280;
    const context = await browser.newContext({viewport:{width,height:850}});
    try {
      const target = await context.newPage();
      await openPanel(target);
      const status = walletStatus(target), unlock = field(target,'key'), restore = field(target,recovery ? 'restore-recovery' : 'restore');
      await chooseFile(target,packet,recovery,'49');
      await restore.press('Enter');
      await expect(status).toContainText(recovery ? 'Could not recover Signet swap records' : 'Could not restore Signet wallet');
      await expect(unlock).toBeFocused();
      await expect(unlock).toHaveValue('');
      await expect(field(target,'backup-key')).toHaveValue('');
      await chooseFile(target,packet,recovery);
      await restore.press('Enter');
      await expect(status).toContainText(recovery ? 'Signet transaction log restored' : 'Signet wallet recovered and unlocked');
      await expect(status).toBeFocused();
      await expect(status).toHaveAttribute('aria-live','polite');
      await expect(status).toHaveCSS('outline-style','solid');
      await status.scrollIntoViewIfNeeded();
      const box = await status.boundingBox();
      expect(box.x).toBeGreaterThan(6);
      expect(box.x + box.width + 6).toBeLessThanOrEqual(width);
      await target.screenshot({path:info.outputPath('status.png'),
        clip:{x:box.x-6,y:box.y-6,width:box.width+12,height:box.height+12}});
    } finally { await context.close(); }
  });
}

for (const cancel of [false,true]) {
  test(`Signet pending file recovery ${cancel ? 'keeps lock focus after cancellation' : 'preserves focus moved by the user'}`,async ({page}) => {
    await openPanel(page);
    const status = walletStatus(page), unlock = field(page,'key');
    await chooseFile(page,{format:'invalid-fixture'},true);
    await page.evaluate(() => {
      const read = File.prototype.text;
      File.prototype.text = function () {
        if (this.name !== 'wallet.json') return read.call(this);
        return new Promise(resolve => { window.finishWalletFile = () => resolve('{"format":"invalid-fixture"}'); });
      };
    });
    await field(page,'restore-recovery').press('Enter');
    await expect.poll(() => page.evaluate(() => typeof window.finishWalletFile)).toBe('function');
    const summary = page.locator('#signet-wallet-panel > summary');
    if (cancel) await field(page,'lock').press('Enter');
    else await summary.focus();
    await page.evaluate(() => window.finishWalletFile());
    await expect(status).toContainText(cancel ? 'Signet Wallet Locked' : 'Could not recover Signet swap records');
    await expect(cancel ? unlock : summary).toBeFocused();
    await expect(unlock).toBeEnabled();
  });
}

async function prepareBackupExport(page) {
  await openPanel(page);
  await field(page,'key').fill('48'.repeat(32));
  await field(page,'retained').check();
  await field(page,'create').press('Enter');
  await expect(walletStatus(page)).toContainText('Signet wallet unlocked');
  await field(page,'backup-key').fill('47'.repeat(32));
  await field(page,'retained').check();
}

for (const recovery of [false,true]) {
  test(`Signet backup export ${recovery ? 'journal' : 'seed'} keyboard download focuses its result`,async ({page}) => {
    await prepareBackupExport(page);
    const trigger = field(page,recovery ? 'export-recovery' : 'export'), status = walletStatus(page);
    const downloaded = await captureBrowserDownload(page,() => trigger.press('Enter'));
    const packet = JSON.parse(await readFile(downloaded.path,'utf8'));
    expect(packet.format).toBe(recovery ? 'purity-signet-wallet-recovery-v1' : 'purity-signet-wallet-backup-v1');
    expect(downloaded.suggestedFilename).toBe(`purity-signet-${recovery ? 'recovery' : 'wallet'}-${packet.id}.json`);
    await expect(status).toContainText('Confirm that the file was saved');
    await expect(status).toBeFocused();
    await expect(status).toHaveCSS('outline-style','solid');
    await expect(field(page,'backup-key')).toHaveValue('');
    await expect(trigger).toBeDisabled();
  });
}

test('Signet backup export failure returns focus to the cleared backup key',async ({page}) => {
  await prepareBackupExport(page);
  await page.evaluate(async () => {
    const {BrowserSignetWallet} = await import('/dist/signet-wallet-vault.js');
    BrowserSignetWallet.prototype.exportRecoveryBackup = async () => { throw Error('fixture storage failure'); };
  });
  await field(page,'export-recovery').press('Enter');
  await expect(walletStatus(page)).toContainText('Cannot Generate Signet Transaction Recovery Package');
  await expect(field(page,'backup-key')).toHaveValue('');
  await expect(field(page,'backup-key')).toBeFocused();
  await expect(field(page,'lock')).toBeEnabled();
});

for (const cancel of [false,true]) {
  test(`Signet backup export pending ${cancel ? 'lock keeps unlock focus and prevents download' : 'completion preserves moved focus'}`,async ({page}) => {
    await prepareBackupExport(page);
    await page.evaluate(async () => {
      const {BrowserSignetWallet} = await import('/dist/signet-wallet-vault.js');
      const exportRecovery = BrowserSignetWallet.prototype.exportRecoveryBackup;
      BrowserSignetWallet.prototype.exportRecoveryBackup = async function (key) {
        const packet = await exportRecovery.call(this,key);
        await new Promise(resolve => { window.finishBackupExport = resolve; });
        return packet;
      };
      const click = HTMLAnchorElement.prototype.click;
      window.backupDownloadRequests = 0;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download.startsWith('purity-signet-')) {
          window.backupDownloadRequests++;
          return;
        }
        click.call(this);
      };
    });
    await field(page,'export-recovery').press('Enter');
    await expect.poll(() => page.evaluate(() => typeof window.finishBackupExport)).toBe('function');
    const summary = page.locator('#signet-wallet-panel > summary');
    if (cancel) await field(page,'lock').press('Enter');
    else await summary.focus();
    await page.evaluate(() => window.finishBackupExport());
    await expect(walletStatus(page)).toContainText(cancel ? 'Signet Wallet Locked' : 'Confirm that the file was saved');
    await expect(cancel ? field(page,'key') : summary).toBeFocused();
    await expect(field(page,'backup-key')).toBeEnabled();
    expect(await page.evaluate(() => window.backupDownloadRequests)).toBe(cancel ? 0 : 1);
  });
}

import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {captureBrowserDownload} from '../helpers/browser-download.mjs';
import {test,expect} from '@playwright/test';
async function configure(page){await loadTradingPage(page);await page.getByLabel('Relay URLs (one per line)').fill('wss://relay-a.example/ws\nwss://relay-b.example/ws');await page.getByLabel('Bitcoin Core chain data URL').fill('https://chain-a.example/api');await page.getByLabel('Bitcoin Purity chain data URL').fill('https://chain-b.example/api');await page.getByLabel('Bitcoin Core chain profile').fill('11'.repeat(32));await page.getByLabel('Bitcoin Purity chain profile').fill('22'.repeat(32));await page.getByRole('button',{name:'Save public settings'}).click();}
test('wallet create, encrypted download, lock and cold unlock are actual user actions without external requests',async({page})=>{
 const requests=[];page.on('request',r=>requests.push(r.url()));await configure(page);
 const status=page.getByRole('status',{name:'Wallet Status',exact:true}),key=page.getByLabel('Wallet unlock key');
 await expect(status).toHaveAttribute('aria-live','off');
 const announcement=status.locator('#wallet-announcement');
 await expect(announcement).toHaveAttribute('aria-live','polite');
 await expect(announcement).toHaveAttribute('aria-atomic','true');
 await expect(status).toContainText('Wallet locked');
 await page.getByRole('button',{name:'Randomly generate unlock key'}).click();expect(await page.getByLabel('Wallet unlock key').evaluate(el=>/^[0-9a-f]{64}$/.test(el.value))).toBe(true);
 await key.fill('47'.repeat(32));await expect(page.getByRole('button',{name:'Create Local Wallet'})).toBeDisabled();await page.getByLabel('I have stored the unlock key separately').check();await page.getByRole('button',{name:'Create Local Wallet'}).press('Enter');await expect(status).toContainText('Wallet unlocked');
 const bitcoin=await page.locator('#wallet-bitcoin-address').textContent(),purity=await page.locator('#wallet-purity-address').textContent();expect(bitcoin).toMatch(/^bcrt1q/);expect(purity).toMatch(/^bcrt1q/);expect(bitcoin).not.toBe(purity);
 const download=captureBrowserDownload(page,()=>page.getByRole('button',{name:'Export encryption wallet backup'}).press('Enter'));expect((await download).suggestedFilename).toMatch(/^purity-wallet-[0-9a-f]{64}\.json$/);
 await expect.soft(status).toContainText('Browser requested to download encrypted wallet backup');
 expect.soft(await status.ariaSnapshot()).toContain('Confirm that the file was saved');
 await page.getByRole('button',{name:'Lock wallet'}).press('Enter');await expect(key).toHaveValue('');await expect(page.locator('#wallet-bitcoin-address')).toBeEmpty();await expect(status).toContainText('Wallet locked');
 await expect.soft(key).toBeFocused();
 await page.reload();await expect(status).toContainText('Wallet locked');await key.fill('47'.repeat(32));await page.getByRole('button',{name:'Unlock selected wallet'}).press('Enter');await expect(status).toContainText('Wallet unlocked');expect(await status.ariaSnapshot()).toContain('No balance or authorized transactions have been checked');await expect(page.locator('#wallet-bitcoin-address')).toHaveText(bitcoin);await expect(page.locator('#wallet-purity-address')).toHaveText(purity);
 expect(requests.every(url=>new URL(url).hostname==='127.0.0.1')).toBe(true);
});
test('failed user unlock and profile changes leave the wallet locked and preserve its root',async({page})=>{
 await configure(page);await page.getByLabel('Wallet unlock key').fill('47'.repeat(32));await page.getByLabel('I have stored the unlock key separately').check();await page.getByRole('button',{name:'Create Local Wallet'}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet unlocked');const address=await page.locator('#wallet-bitcoin-address').textContent();
 await page.getByRole('button',{name:'Lock wallet'}).click();await page.getByLabel('Wallet unlock key').fill('48'.repeat(32));await page.getByRole('button',{name:'Unlock selected wallet'}).press('Enter');const status=page.getByRole('status',{name:'Wallet Status',exact:true});await expect(status).toContainText('Unable to unlock');expect(await status.ariaSnapshot()).toContain('Unable to unlock');await expect(page.locator('#wallet-bitcoin-address')).toBeEmpty();
 await page.getByLabel('Wallet unlock key').fill('47'.repeat(32));await page.getByRole('button',{name:'Unlock selected wallet'}).click();await expect(page.locator('#wallet-bitcoin-address')).toHaveText(address);
 await page.getByLabel('Bitcoin Core chain profile').fill('33'.repeat(32));await page.getByRole('button',{name:'Save public settings'}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet locked');await page.getByLabel('Wallet unlock key').fill('47'.repeat(32));await page.getByRole('button',{name:'Unlock selected wallet'}).click();await expect(page.locator('#wallet-status')).toContainText('Unable to unlock');await expect(page.locator('#wallet-bitcoin-address')).toBeEmpty();
});

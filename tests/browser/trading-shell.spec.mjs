import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {test,expect} from '@playwright/test';
test('static trading setup is keyboard reachable, keeps public settings after reload and sends nothing',async({page,browserName},testInfo)=>{
 const requests=[];page.on('request',r=>requests.push(r.url()));
 await page.goto('/');await page.getByRole('link',{name:'Trading and recovery'}).click();
 await expect(page.getByRole('heading',{name:'BTC1 / BTC trading and recovery',exact:true})).toBeVisible();
 await expect(page.getByLabel('Number of orders (BTC1)', {exact:true})).toBeVisible();
 await expect(page.getByLabel('Price limit (sat/BTC1)', {exact:true})).toBeVisible();
 await expect(page.getByText('local testing (regtest) only')).toBeVisible();
 await expect(page.getByRole('status',{name:'Public settings status'})).toContainText('Save after filling in public settings');
 await expect(page.getByText('Keep this page in the foreground and retain the encrypted recovery file. Closing the page or putting the system to sleep stops monitoring.')).toBeVisible();
 const flow=page.getByRole('region',{name:'Transaction process'});
 await expect(flow).toContainText('This page is for local regtest only and can be exchanged with individual operational independent approvals. ');
 await expect(flow).toContainText('Mainnet is disabled; Full recovery and cross-browser acceptance is not yet complete. ');
 await expect(page.locator('main')).not.toContainText('We can’t start a financial exchange here yet.');
 await expect(page.locator('main')).not.toContainText('The exit is still in.');
 await page.getByLabel('Relay URLs (one per line)').fill('wss://relay-a.example/ws\nwss://relay-b.example/ws');
 await page.getByLabel('Bitcoin Core chain data URL').fill('https://chain-a.example/api');
 await page.getByLabel('Bitcoin Purity chain data URL').fill('https://chain-b.example/api');
 await page.getByLabel('Bitcoin Core chain profile').fill('11'.repeat(32));
 await page.getByLabel('Bitcoin Purity chain profile').fill('22'.repeat(32));
 await page.getByLabel('Bitcoin Purity chain profile').press(browserName==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab');
 await expect(page.getByRole('button',{name:'Save public settings'})).toBeFocused();
 await page.keyboard.press('Enter');
 const settingsStatus=page.getByRole('status',{name:'Public settings status'});
 const settingsAnnouncement=settingsStatus.locator('#setup-announcement');
 await expect(settingsAnnouncement).toHaveAttribute('aria-live','polite');
 await expect(settingsAnnouncement).toHaveAttribute('aria-atomic','true');
 await expect(settingsStatus).toContainText('Public settings saved');
 const backupAnnouncement=page.locator('#backup-restore-status #backup-restore-announcement');
 await expect(backupAnnouncement).toHaveAttribute('aria-live','polite');
 await expect(backupAnnouncement).toHaveAttribute('aria-atomic','true');
 await page.reload();await expect(page.getByLabel('Bitcoin Core chain profile')).toHaveValue('11'.repeat(32));await expect(page.getByLabel('Relay URLs (one per line)')).toHaveValue('wss://relay-a.example/ws\nwss://relay-b.example/ws');
 await page.setViewportSize({width:375,height:812});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 const statuses={
  'swap-journal-status':'Transaction log status',
  'wallet-control-recovery-status':'I’m back in control of my transactions.',
  'wallet-ready-transport-status':'READY Delivery and reception status',
  'wallet-watch-status':'Double-chain observation status',
  'wallet-ready-status':'READY Signature status',
  'terminal-status':'Exit Control Status',
  'funding-status':'Funding readiness and signature status',
  'funding-transport-status':'Status of financial disclosure and dispatch',
  'funding-fee-status':'Financial cost adjustment status',
  'receipt-status':'Receipt Operation Status',
  'inventory-status':'Status of stockpile awards',
  'funding-notice-status':'Status of financial notification',
  'first-redeem-status':'First exchange status',
  'participant-redeem-status':'Continuing conversion status',
  'refund-status':'Refund status.',
  'discovery-status':'Order discovery status',
  'discovery-selected':'Local order selection status',
  'take-status':'TAKE Signature and dispatch status',
  'reply-status':'TAKE Response and binding status',
  'maker-inbox-status':'Maker TAKE inbox status',
  'control-status':'Order Control Status',
  'reject-status':'REJECT Signature and dispatch status',
  'accept-status':'ACCEPT Signature and dispatch status',
 };
 for(const [id,name] of Object.entries(statuses)){
  const status=page.locator('#'+id);
  await expect(status).toHaveRole('status');
  await expect(status).toHaveAttribute('aria-live','polite');
  await expect.soft(status).toHaveAccessibleName(name,{timeout:200});
 }
 const tab=browserName==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab';
 for(const [label,field,fieldName] of [
  ['Risk limits for the current target chain (indicated)','backup-redeem-min_confirmations','Minimum confirmed'],
  ['Time frame for consultations and two-chain risk/cost constraints','take-expires_seconds','TAKE Valid period (sec)'],
 ]){
  const summary=page.locator('summary').filter({hasText:label}),input=page.locator('#'+field);
  await expect(input).toBeHidden();
  await summary.focus();
  await expect.soft(summary).toHaveCSS('outline-width','3px',{timeout:200});
  await summary.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath(field+'-focus.png'),scale:'css'});
  await page.keyboard.press('Enter');
  await expect(input).toHaveAccessibleName(fieldName);
  await page.keyboard.press(tab);
  await expect(input).toBeFocused();
  await page.keyboard.press('Shift+'+tab);
  await expect(summary).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input).toBeHidden();
 }
 expect(requests.every(u=>new URL(u).hostname==='127.0.0.1')).toBe(true);
});
test('invalid public endpoints and corrupt stored settings refuse setup without accepting credentials',async({page})=>{
 await loadTradingPage(page);await page.evaluate(()=>localStorage.setItem('purity-trading-public-v1','{"private_key":"fixture"}'));await page.reload();
 await expect(page.getByRole('status',{name:'Public settings status'})).toContainText('Saved settings are invalid');
 await page.getByLabel('Relay URLs (one per line)').fill('wss://relay-a.example/ws\nwss://relay-b.example/ws');
 await page.getByLabel('Bitcoin Core chain data URL').fill('http://chain-a.example/api');await page.getByLabel('Bitcoin Purity chain data URL').fill('https://chain-b.example/api');
 await page.getByLabel('Bitcoin Core chain profile').fill('11'.repeat(32));await page.getByLabel('Bitcoin Purity chain profile').fill('22'.repeat(32));
 await page.getByRole('button',{name:'Save public settings'}).click();await expect(page.getByRole('status',{name:'Public settings status'})).toContainText('Remote access must be used TLS');
 expect(await page.evaluate(()=>localStorage.getItem('purity-trading-public-v1'))).toBe('{"private_key":"fixture"}');
});

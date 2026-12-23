import {test, expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

const panels = {
  market:'Signet Market Operation Status',
  ready:'Signet READY Operational status',
  funding:'Signet Funding Operation Status',
  terminal:'Signet terminated operation status',
  cancel:'Signet Cancel Operation',
  receipt:'Signet Receipt Operation Status',
};
const details = [
  ['market', [['record','Signet Consultation Original'], ['delivery','Signet Bargaining History']]],
  ['market', [['action-record','Signet Order Control and Refuse Original'], ['action-delivery','Signet Order Control and Decrypt Delivery History']]],
  ['ready', [['record','Signet Base READY Original'], ['peer','Signet Side READY Original'],
    ['delivery','Signet READY Launch history'], ['observations','Signet READY Double-chain observation history']]],
  ['funding', [['record','Signet Financed Original Authentication'], ['notice','Signet original financial notification'],
    ['notice-delivery','Signet Financial Notification Launch History'], ['disclosures','Signet Funding Disclosure History'], ['broadcasts','Signet Funding Broadcast History']]],
  ['terminal', [['record','Signet terminates authentication original'], ['delivery','Signet terminates the step-by-step delivery of records']]],
  ['cancel', [['record','Signet Unapply Original'], ['history','Signet cancels the distribution history'], ['observations','Signet Cancel Observation History']]],
  ['receipt', [['record','Signet Receipt Authentication Original History']]],
];
const standalone = [
  ['funding', 'reconciliation', 'Signet Funding Status Check'],
  ['receipt', 'current', 'Signet Current Receipt Reconciliation'],
];

test('Signet trading panel statuses have distinct accessible names and polite announcements', async ({page}) => {
  await loadTradingPage(page);
  await page.locator('#signet-wallet-panel > summary').press('Enter');
  for (const [panel, name] of Object.entries(panels)) {
    const status = page.locator('#signet-'+panel+'-status');
    await expect(status).toHaveRole('status');
    await expect(status).toHaveAttribute('aria-live','polite');
    await expect.soft(status).toHaveAccessibleName(name,{timeout:400});
    await expect.soft(page.getByRole('status',{name,exact:true})).toHaveCount(1,{timeout:400});
  }
  await expect(page.locator('#signet-wallet-status')).toContainText('Locked');
});

for (const width of [375,1280]) {
  test(`Signet history regions can be read and exited by keyboard at ${width}px`, async ({page,browserName}, info) => {
    await page.setViewportSize({width,height:900});
    await loadTradingPage(page);
    await page.locator('#signet-wallet-panel > summary').press('Enter');
    const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
    const sample = Array.from({length:64}, (_,i) => 'Local History Plugin '+(i+1)+' '+ 'ab'.repeat(40)).join('\n');
    const prepare = async (panel, id) => {
      const region = page.locator('#signet-'+panel+'-'+id);
      await region.evaluate((node,value) => {node.textContent = value;},sample);
      return region;
    };
    const scroll = async (region, name) => {
      await expect(region).toHaveRole('region');
      await expect(region).toHaveAccessibleName(name);
      await expect(page.getByRole('region',{name,exact:true})).toHaveCount(1);
      await expect(region).toHaveAttribute('tabindex','0');
      await expect(region).toBeFocused();
      await expect.soft(region).toHaveCSS('outline-width','3px',{timeout:400});
      const limit = await region.evaluate(node => node.scrollHeight-node.clientHeight);
      expect(limit).toBeGreaterThan(0);
      const top = () => region.evaluate(node => node.scrollTop);
      await page.keyboard.press('End');
      await expect.poll(top).toBe(limit);
      await page.keyboard.press('PageUp');
      await expect.poll(top).toBeLessThan(limit);
      await page.keyboard.press('Home');
      await expect.poll(top).toBe(0);
      await page.keyboard.press('ArrowDown');
      await expect.poll(top).toBeGreaterThan(0);
      await page.keyboard.press('ArrowUp');
      await expect.poll(top).toBe(0);
      await page.keyboard.press('PageDown');
      await expect.poll(top).toBeGreaterThan(0);
      await page.keyboard.press('Home');
      await expect.poll(top).toBe(0);
      expect(await region.textContent()).toBe(sample);
    };
    for (const [panel, entries] of details) {
      const regions = [];
      for (const [id] of entries) regions.push(await prepare(panel,id));
      const summary = regions[0].locator('..').locator(':scope > summary');
      await summary.focus();
      await expect.soft(summary).toHaveCSS('outline-width','3px',{timeout:400});
      await page.keyboard.press('Enter');
      const capture = ['market','ready','funding'].includes(panel) && entries[0][0] === 'record';
      for (const [index,region] of regions.entries()) {
        await page.keyboard.press(tab);
        await scroll(region,entries[index][1]);
        if (capture && index === 0) {
          await page.screenshot({path:info.outputPath(panel+'-record-'+width+'.png'),scale:'css'});
        }
      }
      await regions[0].focus();
      await page.keyboard.press('Shift+'+tab);
      await expect(summary).toBeFocused();
      if (capture) {
        await page.screenshot({path:info.outputPath(panel+'-history-'+width+'.png'),scale:'css'});
      }
      await page.keyboard.press('Enter');
      await expect(regions[0]).toBeHidden();
    }
    for (const [panel,id,name] of standalone) {
      const region = await prepare(panel,id);
      await region.focus();
      await scroll(region,name);
      await page.keyboard.press(tab);
      await expect(region).not.toBeFocused();
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.locator('#signet-wallet-status')).toContainText('Locked');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

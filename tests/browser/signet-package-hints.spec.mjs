import {readFileSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
for(const [kind,name] of [['refund','validateSignetRefundPackageHint'],['funding','validateSignetFundingPackageHint'],['funding_cancel','validateSignetFundingCancelPackageHint']])test('Signet '+kind+' package browser validation retains exact observation scope',async({page})=>{
 await page.route('**/tests/helpers/signet-package-hints.mjs',route=>route.fulfill({contentType:'text/javascript',body:readFileSync(new URL('../helpers/signet-package-hints.mjs',import.meta.url),'utf8')}));
 await loadTradingPage(page);
 const r=await page.evaluate(async({kind,name})=>{const [v,{exerciseSignetPackageHints}]=await Promise.all([import('/dist/signet-reader.js'),import('/tests/helpers/signet-package-hints.mjs')]);return exerciseSignetPackageHints(v[name],kind);},{kind,name});
 expect(r.checked).toEqual(r.expected);expect(r.rejected).toBe(22);expect(r.frozen).toBe(true);expect(r.negative.replacement_fee_floor_sat).toBe('1300');expect(r.unknown.rbf).toBe('unknown');
});

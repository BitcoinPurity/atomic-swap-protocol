import {test,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {observeCoreReceiptActions} from '../helpers/wallet-core-receipt-ui.mjs';
import {waitCoreInventoryDialog} from '../helpers/wallet-core-inventory-ui.mjs';

test.beforeEach(async({page})=>{
 await page.goto('/');await observeCoreReceiptActions(page);
 await page.evaluate(()=>{let resolve,dialogResolve;const promise=new Promise(r=>resolve=r),dialogPromise=new Promise(r=>dialogResolve=r);window.coreReceiptAwait={name:'resolveInventory',promise,resolve,dialogPromise,dialogResolve};});
});

test('Core inventory dialog wait starts its original assertion after a late real approval callback',async({page})=>{
 await page.evaluate(()=>{setTimeout(()=>{const dialog=document.createElement('dialog');dialog.textContent='Signature of ownership of inventory';document.body.append(dialog);dialog.showModal();},6000);});
 await waitCoreInventoryDialog(page,'Signature of ownership of inventory');await expect(page.getByRole('dialog')).toHaveText('Signature of ownership of inventory');
});

test('Core inventory dialog wait reports an operation failure without spending the dialog assertion timeout',async({page})=>{
 await page.evaluate(()=>{coreReceiptErrors.push({name:'resolveInventory',message:'controlled operation failure'});coreReceiptAwait.resolve();});
 const at=performance.now();await assert.rejects(()=>waitCoreInventoryDialog(page,'Signature of ownership of inventory'),/dialog/);expect(performance.now()-at).toBeLessThan(1000);await expect(page.getByRole('dialog')).toHaveCount(0);
});

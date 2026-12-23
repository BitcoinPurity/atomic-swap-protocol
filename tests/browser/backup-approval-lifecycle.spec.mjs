import {test,expect} from '@playwright/test';
import * as backupUI from '../helpers/wallet-backup-ui.mjs';
const {approveBackupUI}=backupUI;

async function setup(page,mode){
 await page.setContent('<button id="backup-restore-migrate">Recover</button><p id="backup-restore-status">Ready</p><dialog aria-labelledby="approval-title"><h2 id="approval-title">Isolation of selected orders</h2><button id="approve">Approve Isolation of selected orders</button></dialog>');
 await page.evaluate(mode=>{
  const action=document.getElementById('backup-restore-migrate'),status=document.getElementById('backup-restore-status'),dialog=document.querySelector('dialog');window.approvals=0;
  action.addEventListener('click',()=>{action.disabled=true;status.textContent='Verifying';if(mode==='failed'){setTimeout(()=>{status.textContent='Incomplete';action.disabled=false;},25);return;}if(mode==='completion-only'){setTimeout(()=>{status.textContent='Complete';action.disabled=false;},6000);return;}const show=()=>dialog.showModal();if(mode==='immediate'||mode==='completion-delayed')show();else setTimeout(show,6000);});
  document.getElementById('approve').addEventListener('click',()=>{window.approvals++;dialog.close();const complete=()=>{status.textContent='Complete';action.disabled=false;};if(mode==='completion-delayed')setTimeout(complete,6000);else complete();});
 },mode);
}

test('backup approval follows the actual request after a six-second preflight',async({page})=>{
 test.setTimeout(15000);await setup(page,'delayed');await page.locator('#backup-restore-migrate').click();await approveBackupUI(page,'Isolation of selected orders','migrate');await expect(page.locator('#backup-restore-status')).toHaveText('Complete');expect(await page.evaluate(()=>window.approvals)).toBe(1);
});

test('backup approval rejects an operation that ends without requesting approval',async({page})=>{
 test.setTimeout(15000);await setup(page,'failed');await page.locator('#backup-restore-migrate').click();await expect(approveBackupUI(page,'Isolation of selected orders','migrate')).rejects.toThrow(/toBeVisible/);await expect(page.locator('#backup-restore-status')).toHaveText('Incomplete');expect(await page.evaluate(()=>window.approvals)).toBe(0);
});

test('backup approval preserves a request already open before observation',async({page})=>{
 test.setTimeout(15000);await setup(page,'immediate');await page.locator('#backup-restore-migrate').click();await approveBackupUI(page,'Isolation of selected orders','migrate');expect(await page.evaluate(()=>window.approvals)).toBe(1);
});

test('backup approval waits for six-second work after approval before the original status assertion',async({page})=>{
 test.setTimeout(15000);await setup(page,'completion-delayed');await page.locator('#backup-restore-migrate').click();await approveBackupUI(page,'Isolation of selected orders','migrate');await expect(page.locator('#backup-restore-status')).toHaveText('Complete');expect(await page.evaluate(()=>window.approvals)).toBe(1);
});

test('backup approval preserves independent inspection before its actual approval click',async({page})=>{
 test.setTimeout(15000);await setup(page,'immediate');await page.locator('#backup-restore-migrate').click();let reviews=0;await approveBackupUI(page,'Isolation of selected orders','migrate',async dialog=>{reviews++;await expect(dialog).toBeVisible();expect(await page.evaluate(()=>window.approvals)).toBe(0);});expect(reviews).toBe(1);expect(await page.evaluate(()=>window.approvals)).toBe(1);
});

test('backup approval cannot click after independent inspection rejects',async({page})=>{
 test.setTimeout(15000);await setup(page,'immediate');await page.locator('#backup-restore-migrate').click();await expect(approveBackupUI(page,'Isolation of selected orders','migrate',()=>{throw Error('independent review refused');})).rejects.toThrow('independent review refused');expect(await page.evaluate(()=>window.approvals)).toBe(0);
});

test('backup cold operation waits for completion without inventing an approval request',async({page})=>{
 test.setTimeout(15000);await setup(page,'completion-only');await page.locator('#backup-restore-migrate').click();await backupUI.waitBackupUIOperation(page,'migrate');await expect(page.locator('#backup-restore-status')).toHaveText('Complete');expect(await page.evaluate(()=>window.approvals)).toBe(0);
});

import base from '../../playwright.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const cwd=fileURLToPath(new URL('../../',import.meta.url));
const {origin:baseURL}=JSON.parse(readFileSync(process.env.PURITY_WALLET_BALANCE_FIXTURE,'utf8'));
const port=Number(new URL(baseURL).port);
if(baseURL!==`http://127.0.0.1:${port}`||!Number.isInteger(port)||port<1024)throw Error('Invalid wallet fixture origin');
export default defineConfig({...base,testDir:'.',testMatch:'browser_wallet_balance.spec.mjs',timeout:120000,
 use:{...base.use,baseURL},webServer:{...base.webServer[0],cwd,url:baseURL,
  command:'python3 tools/browser_static_server.py '+port+' --directory web'}});

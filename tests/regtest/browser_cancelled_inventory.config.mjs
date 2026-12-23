import base from '../../playwright.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const path=process.env.PURITY_LIVE_CANCELLED_INVENTORY_FIXTURE,tls=path?JSON.parse(readFileSync(path,'utf8')).tls:null;
const cwd=fileURLToPath(new URL('../../',import.meta.url));
export default defineConfig({...base,use:{...base.use,...(tls?{baseURL:tls.frontend,ignoreHTTPSErrors:false}:{})},testDir:'.',testMatch:'browser_cancelled_inventory.spec.mjs',timeout:300000,webServer:base.webServer.map(s=>({...s,cwd}))});

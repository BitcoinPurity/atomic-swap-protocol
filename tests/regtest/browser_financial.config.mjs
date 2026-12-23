import base from '../../playwright.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const cwd=fileURLToPath(new URL('../../',import.meta.url));
const path=process.env.PURITY_LIVE_BROWSER_SWAP_FIXTURE,tls=path?JSON.parse(readFileSync(path,'utf8')).browser_swap_case?.tls:null;
export default defineConfig({...base,use:{...base.use,...(tls?{baseURL:tls.frontend,ignoreHTTPSErrors:false}:{})},testDir:'.',testMatch:'browser_financial.spec.mjs',timeout:300000,webServer:base.webServer.map(server=>({...server,cwd}))});

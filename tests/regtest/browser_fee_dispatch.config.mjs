import base from '../../playwright.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const path=process.env.PURITY_LIVE_FEE_DISPATCH_FIXTURE,tls=path?JSON.parse(readFileSync(path,'utf8')).tls:null;
const cwd=fileURLToPath(new URL('../../',import.meta.url));
export default defineConfig({...base,use:{...base.use,...(tls?{baseURL:tls.frontend,ignoreHTTPSErrors:false}:{})},testDir:'.',testMatch:'browser_fee_dispatch.spec.mjs',timeout:180000,webServer:base.webServer.slice(0,process.env.PURITY_LIVE_NEGOTIATION==='1'?3:1).map(server=>({...server,cwd}))});

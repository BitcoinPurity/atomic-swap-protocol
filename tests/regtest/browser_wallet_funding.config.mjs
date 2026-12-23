import base from '../../playwright.matrix.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const fixture=process.env.PURITY_WALLET_FUNDING_FIXTURE?JSON.parse(readFileSync(process.env.PURITY_WALLET_FUNDING_FIXTURE,'utf8')):null,tls=fixture?.tls;
const cwd=fileURLToPath(new URL('../../',import.meta.url));
export default defineConfig({...base,...(tls?{use:{...base.use,baseURL:tls.frontend,ignoreHTTPSErrors:false}}:{}),testDir:'.',testMatch:'browser_wallet_funding.spec.mjs',timeout:360000,webServer:base.webServer.map(s=>({...s,cwd}))});

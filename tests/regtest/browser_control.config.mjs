import base from '../../playwright.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
const path=process.env.PURITY_LIVE_BROWSER_CONTROL_FIXTURE,tls=path?JSON.parse(readFileSync(path,'utf8')).tls:null;
const cwd=fileURLToPath(new URL('../../',import.meta.url));
export default defineConfig({...base,use:{...base.use,...(tls?{baseURL:tls.frontend,ignoreHTTPSErrors:false}:{})},testDir:'.',testMatch:process.env.PURITY_LIVE_READY_EXIT==='1'?'browser_ready_exit.spec.mjs':'browser_control.spec.mjs',timeout:300000,webServer:base.webServer.map(server=>({...server,cwd}))});

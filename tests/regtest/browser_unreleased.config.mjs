import base from '../../playwright.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../../',import.meta.url));
export default defineConfig({...base,testDir:'.',testMatch:'browser_unreleased.spec.mjs',timeout:300000,webServer:base.webServer.map(s=>({...s,cwd,reuseExistingServer:true}))});

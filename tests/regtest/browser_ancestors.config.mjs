import base from '../../playwright.config.mjs';
import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../../',import.meta.url));
export default defineConfig({...base,testDir:'.',testMatch:'browser_ancestors.spec.mjs',webServer:base.webServer.slice(0,1).map(server=>({...server,cwd}))});

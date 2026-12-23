import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'tests/browser-refund',workers:1,timeout:180000,
  use:{baseURL:'http://127.0.0.1:18080',headless:true,launchOptions:process.env.PURITY_CHROMIUM_EXECUTABLE?{executablePath:process.env.PURITY_CHROMIUM_EXECUTABLE}:{}},
  webServer:{command:'python3 -m http.server 18080 --bind 127.0.0.1 --directory web',url:'http://127.0.0.1:18080',reuseExistingServer:false}});

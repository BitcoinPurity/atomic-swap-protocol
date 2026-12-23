import {defineConfig,test,webkit,firefox} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import base from './playwright.config.mjs';
import {isAbsolute} from 'node:path';
import {firefoxApplicationLaunchOptions} from './tools/firefox-application-launcher.mjs';
import {configureFirefoxBidiCapture} from './tests/helpers/firefox-bidi-capture-retention.mjs';

const {launchOptions, ...sharedUse} = base.use;
const firefoxExecutable=process.env.PURITY_FIREFOX_EXECUTABLE;
if(firefoxExecutable!==undefined&&!isAbsolute(firefoxExecutable))throw new Error('Expected absolute Firefox executable');
const firefoxDownloads=process.env.PURITY_FIREFOX_DOWNLOADS_PATH;
if(firefoxDownloads!==undefined&&!isAbsolute(firefoxDownloads))throw new Error('Expected absolute Firefox download directory');
const firefoxDirectLaunch=executable=>process.platform==='darwin'?{executablePath:fileURLToPath(new URL('./tools/firefox-home-launcher.sh',import.meta.url)),args:['--purity-firefox-executable='+executable]}:{executablePath:executable};
const firefoxApplicationOptions=firefoxApplicationLaunchOptions({mode:process.env.PURITY_FIREFOX_LAUNCH_MODE,executable:firefoxExecutable});
export const firefoxCaptureControl=configureFirefoxBidiCapture({mode:process.env.PURITY_FIREFOX_BIDI_CAPTURE,firefoxExecutable,currentTestId:()=>test.info().testId,metadataDirectory:process.env.PURITY_FIREFOX_BIDI_CAPTURE_METADATA});

export default defineConfig({
  ...base,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: sharedUse,
  projects: [
    {name: 'chromium', use: {browserName: 'chromium', launchOptions}},
    {name: 'firefox', use: {browserName: 'firefox', ...(firefoxExecutable?{channel:'moz-firefox',launchOptions:{...(firefoxApplicationOptions??firefoxDirectLaunch(firefoxExecutable)),...(firefoxDownloads?{downloadsPath:firefoxDownloads,firefoxUserPrefs:{'browser.download.folderList':2,'browser.download.dir':firefoxDownloads,'browser.download.useDownloadDir':true,'browser.helperApps.neverAsk.saveToDisk':'application/json,application/octet-stream','browser.download.alwaysOpenPanel':false}}:{})}}:process.platform==='darwin'?{launchOptions:firefoxDirectLaunch(firefox.executablePath())}:{})}},
    {name: 'webkit', use: {browserName: 'webkit', ...(process.platform==='darwin'?{launchOptions:{executablePath:fileURLToPath(new URL('./tools/webkit-process-launcher.sh',import.meta.url)),args:['--purity-webkit-executable='+webkit.executablePath()]}}:{})}},
  ],
});

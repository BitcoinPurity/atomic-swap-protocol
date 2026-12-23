import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {firefox} from 'playwright';
const cwd=fileURLToPath(new URL('../..',import.meta.url));
const homeLauncher=fileURLToPath(new URL('../../tools/firefox-home-launcher.sh',import.meta.url));
const launch=executable=>process.platform==='darwin'?{executablePath:homeLauncher,args:['--purity-firefox-executable='+executable]}:{executablePath:executable};
function config(extra){
  const env={...process.env};delete env.PURITY_FIREFOX_EXECUTABLE;delete env.PURITY_FIREFOX_DOWNLOADS_PATH;
  delete env.PURITY_FIREFOX_BIDI_CAPTURE;delete env.PURITY_FIREFOX_BIDI_CAPTURE_METADATA;
  const result=spawnSync(process.execPath,['--input-type=module','-e',"import c from './playwright.matrix.config.mjs';console.log(JSON.stringify(c.projects.find(p=>p.name==='firefox').use));"],{cwd,env:{...env,...extra},encoding:'utf8'});
  return result;
}
test('explicit official Firefox downloads directory is passed with matching private download preferences',()=>{
  const result=config({PURITY_FIREFOX_EXECUTABLE:'/owned/firefox',PURITY_FIREFOX_DOWNLOADS_PATH:'/owned/downloads'});
  assert.equal(result.status,0,result.stderr);const use=JSON.parse(result.stdout);
  assert.equal(use.channel,'moz-firefox');const {downloadsPath,firefoxUserPrefs,...launched}=use.launchOptions;assert.deepEqual(launched,launch('/owned/firefox'));assert.equal(use.launchOptions.downloadsPath,'/owned/downloads');
  assert.deepEqual(use.launchOptions.firefoxUserPrefs,{'browser.download.folderList':2,'browser.download.dir':'/owned/downloads','browser.download.useDownloadDir':true,'browser.helperApps.neverAsk.saveToDisk':'application/json,application/octet-stream','browser.download.alwaysOpenPanel':false});
});
test('relative Firefox downloads path fails configuration loading',()=>{
  const result=config({PURITY_FIREFOX_EXECUTABLE:'/owned/firefox',PURITY_FIREFOX_DOWNLOADS_PATH:'relative'});assert.notEqual(result.status,0);assert.match(result.stderr,/absolute Firefox download/i);
});
test('default patched Firefox configuration retains the native download path',()=>{
  const result=config({});assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{browserName:'firefox',...(process.platform==='darwin'?{launchOptions:launch(firefox.executablePath())}:{})});
});

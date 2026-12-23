import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {webkit,firefox as firefoxType} from 'playwright';
const homeLauncher=fileURLToPath(new URL('../../tools/firefox-home-launcher.sh',import.meta.url));
process.env.PURITY_CHROMIUM_EXECUTABLE='/test/chromium-only';
delete process.env.PURITY_FIREFOX_EXECUTABLE;
delete process.env.PURITY_FIREFOX_BIDI_CAPTURE;
delete process.env.PURITY_FIREFOX_BIDI_CAPTURE_METADATA;
const {default:config}=await import('../regtest/browser_wallet_funding.config.mjs');
test('real Core config offers independent browser engines with Chromium-only executable override',()=>{
 assert.deepEqual(config.projects.map(p=>p.name),['chromium','firefox','webkit']);assert.equal(config.use.launchOptions,undefined);
 for(const project of config.projects){assert.equal(project.use.browserName,project.name);if(project.name==='webkit'&&process.platform==='darwin'){assert.equal(project.use.launchOptions.executablePath,fileURLToPath(new URL('../../tools/webkit-process-launcher.sh',import.meta.url)));assert.deepEqual(project.use.launchOptions.args,['--purity-webkit-executable='+webkit.executablePath()]);assert.equal(project.use.launchOptions.env,undefined);}else if(project.name==='firefox'&&process.platform==='darwin'){assert.equal(project.use.launchOptions.executablePath,homeLauncher);assert.deepEqual(project.use.launchOptions.args,['--purity-firefox-executable='+firefoxType.executablePath()]);assert.equal(project.use.launchOptions.env,undefined);}else assert.equal(project.use.launchOptions?.executablePath,project.name==='chromium'?'/test/chromium-only':undefined);}
});
test('real Core matrix preserves serial execution, zero retries, budgets and loopback services',()=>{
 assert.equal(config.workers,1);assert.equal(config.fullyParallel,false);assert.equal(config.retries,0);assert.equal(config.timeout,360000);assert.equal(config.use.baseURL,'http://127.0.0.1:18080');assert.equal(config.testMatch,'browser_wallet_funding.spec.mjs');assert.equal(config.webServer.length,3);for(const server of config.webServer){if(server.url)assert.equal(new URL(server.url).hostname,'127.0.0.1');else assert.match(server.command,/ --hostname 127\.0\.0\.1 /);assert.equal(server.reuseExistingServer,false);}
});

test('an explicit stock Firefox uses BiDi only for Firefox and keeps original Core budgets',()=>{
 const path='/unit/stock-firefox/Firefox.app/Contents/MacOS/firefox',result=spawnSync(process.execPath,['--input-type=module','-e',"const {default:c}=await import('./tests/regtest/browser_wallet_funding.config.mjs');console.log(JSON.stringify({projects:c.projects,timeout:c.timeout,workers:c.workers,retries:c.retries,use:c.use}));"],{cwd:fileURLToPath(new URL('../../',import.meta.url)),env:{...process.env,PURITY_FIREFOX_EXECUTABLE:path,PURITY_CHROMIUM_EXECUTABLE:'/unit/chrome'},encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);const c=JSON.parse(result.stdout),firefox=c.projects.find(p=>p.name==='firefox');assert.equal(firefox.use.channel,'moz-firefox');assert.deepEqual(firefox.use.launchOptions,process.platform==='darwin'?{executablePath:homeLauncher,args:['--purity-firefox-executable='+path]}:{executablePath:path});assert.equal(c.projects.find(p=>p.name==='chromium').use.launchOptions.executablePath,'/unit/chrome');assert.equal(c.projects.find(p=>p.name==='webkit').use.channel,undefined);assert.equal(c.use.channel,undefined);assert.equal(c.use.bypassCSP,undefined);assert.equal(c.use.ignoreHTTPSErrors,undefined);assert.equal(c.timeout,360000);assert.equal(c.workers,1);assert.equal(c.retries,0);
});
test('an explicitly empty or relative Firefox executable cannot silently use the bundled browser',()=>{
 for(const path of ['', 'relative/firefox']){const result=spawnSync(process.execPath,['--input-type=module','-e',"await import('./playwright.matrix.config.mjs');"],{cwd:fileURLToPath(new URL('../../',import.meta.url)),env:{...process.env,PURITY_FIREFOX_EXECUTABLE:path},encoding:'utf8'});assert.notEqual(result.status,0,'explicit invalid Firefox path must fail');assert.match(result.stderr,/absolute Firefox executable/);}
});

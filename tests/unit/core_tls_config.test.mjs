import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import base from '../../playwright.matrix.config.mjs';
let sequence=0;
async function configuration(fixture){
 const directory=mkdtempSync(join(tmpdir(),'purity-owned-core-tls-config-')),path=join(directory,'fixture.json'),before=process.env.PURITY_WALLET_FUNDING_FIXTURE;
 writeFileSync(path,JSON.stringify(fixture),{mode:0o600});process.env.PURITY_WALLET_FUNDING_FIXTURE=path;
 try{return (await import('../regtest/browser_wallet_funding.config.mjs?unit='+sequence++)).default;}
 finally{if(before===undefined)delete process.env.PURITY_WALLET_FUNDING_FIXTURE;else process.env.PURITY_WALLET_FUNDING_FIXTURE=before;rmSync(directory,{recursive:true});}
}
test('legacy HTTP config retains the exact original transports, projects and budgets',async()=>{
 const config=await configuration({browser:'firefox'});assert.deepEqual(config.use,base.use);assert.deepEqual(config.projects,base.projects);assert.equal(config.timeout,360000);assert.equal(config.workers,1);assert.equal(config.retries,0);
 for(const [i,server] of config.webServer.entries()){const {cwd,...original}=server;assert.equal(typeof cwd,'string');assert.deepEqual(original,base.webServer[i]);}
});
test('TLS config pins secure frontend while keeping normal certificate checks',async()=>{
 const frontend='https://127.0.0.1:18443',config=await configuration({browser:'chromium',tls:{frontend}});assert.equal(config.use.baseURL,frontend);assert.equal(config.use.ignoreHTTPSErrors,false);assert.deepEqual(config.projects,base.projects);assert.equal(config.timeout,360000);assert.equal(config.workers,1);assert.equal(config.retries,0);
 for(const [i,server] of config.webServer.entries()){const {cwd,...expected}=base.webServer[i];const {cwd:actualCwd,...actual}=server;assert.equal(typeof actualCwd,'string');assert.deepEqual(actual,expected);}
 for(const project of config.projects)assert(!JSON.stringify(project).includes('ignore-certificate-errors'));
});
test('loading TLS config cannot mutate later HTTP config or shared matrix objects',async()=>{
 const before=structuredClone({use:base.use,projects:base.projects,webServer:base.webServer});await configuration({tls:{frontend:'https://127.0.0.1:18443'}});const normal=await configuration({});assert.deepEqual({use:base.use,projects:base.projects,webServer:base.webServer},before);assert.deepEqual(normal.use,before.use);assert.equal(normal.use.ignoreHTTPSErrors,undefined);for(const [i,server] of normal.webServer.entries())assert.deepEqual(server.env,before.webServer[i].env);
});

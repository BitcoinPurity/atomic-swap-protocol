import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,mkdtempSync,writeFileSync,rmSync,mkdirSync,chmodSync,symlinkSync,statSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const library=new URL('../../tools/firefox-application-launcher.mjs',import.meta.url);
const launcher=fileURLToPath(new URL('../../tools/firefox-process-launcher.sh',import.meta.url));
const homeLauncher=fileURLToPath(new URL('../../tools/firefox-home-launcher.sh',import.meta.url));
const executable='/owned/Firefox with spaces.app/Contents/MacOS/firefox';
const args=['--remote-debugging-port=0','--headless','--profile','/private/profile with spaces','--example=two words','--purity-firefox-executable='+executable];
function matrix(extra={}){
 const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('PURITY_'))delete env[k];
 const code="import c from './playwright.matrix.config.mjs';const u=c.projects.find(p=>p.name==='firefox').use;console.log(JSON.stringify(u));";
 return spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:root,env:{...env,PURITY_FIREFOX_EXECUTABLE:executable,...extra},encoding:'utf8'});
}
test('Firefox direct launch keeps the explicit executable behind the private home launcher when application mode is absent',()=>{
 const r=matrix();assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),{browserName:'firefox',channel:'moz-firefox',launchOptions:process.platform==='darwin'?{executablePath:homeLauncher,args:['--purity-firefox-executable='+executable]}:{executablePath:executable}});
});
test('explicit Firefox application mode chooses the owned launcher and pinned interpreter',()=>{
 const r=matrix({PURITY_FIREFOX_LAUNCH_MODE:'launchservices'});if(process.platform!=='darwin'){assert.notEqual(r.status,0);assert.match(r.stderr,/macOS/);return;}assert.equal(r.status,0,r.stderr);const v=JSON.parse(r.stdout);assert.equal(v.channel,'moz-firefox');assert.equal(v.launchOptions.executablePath,launcher);assert.deepEqual(v.launchOptions.args,['--purity-node-executable='+process.execPath,'--purity-firefox-executable='+executable]);
});
test('unknown Firefox launch mode fails before launching a browser',()=>{
 const r=matrix({PURITY_FIREFOX_LAUNCH_MODE:'unknown'});assert.notEqual(r.status,0);assert.match(r.stderr,/launch mode/i);
});
test('explicit application mode retains the original Firefox download preferences',()=>{
 const r=matrix({PURITY_FIREFOX_LAUNCH_MODE:'launchservices',PURITY_FIREFOX_DOWNLOADS_PATH:'/private/download with spaces'});if(process.platform!=='darwin'){assert.notEqual(r.status,0);assert.match(r.stderr,/macOS/);return;}assert.equal(r.status,0,r.stderr);const v=JSON.parse(r.stdout);assert.equal(v.launchOptions.executablePath,launcher);assert.equal(v.launchOptions.downloadsPath,'/private/download with spaces');assert.equal(v.launchOptions.firefoxUserPrefs['browser.download.dir'],'/private/download with spaces');
});
test('default check includes the Firefox launcher lifecycle contract',()=>{
 const p=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'));assert(p.scripts['test:checkpoint-fixtures'].includes('tests/unit/firefox_application_launcher.test.mjs'));
});
test('application launcher accepts only explicit macOS mode and a real app-shaped executable',async()=>{
 const {firefoxApplicationLaunchOptions}=await import(library);
 assert.equal(firefoxApplicationLaunchOptions({}),undefined);
 for(const value of [{mode:'unknown',platform:'darwin',executable},{mode:'launchservices',platform:'linux',executable},{mode:'launchservices',platform:'darwin',executable:'relative'},{mode:'launchservices',platform:'darwin',executable:'/owned/firefox'}])assert.throws(()=>firefoxApplicationLaunchOptions(value));
});
test('launcher arguments preserve every original BiDi argument and reject ambiguous or pipe mode requests',async()=>{
 const {parseFirefoxApplicationArguments}=await import(library),r=parseFirefoxApplicationArguments(args);
 assert.equal(r.executable,executable);assert.equal(r.application,'/owned/Firefox with spaces.app');assert.equal(r.home,'/private/profile with spaces/purity-home');assert.deepEqual(r.args,args.slice(0,-1));
 for(const value of [args.concat('--purity-firefox-executable='+executable),args.filter(x=>!x.startsWith('--purity-firefox-executable=')),args.concat('--juggler-pipe'),args.concat('--no-sandbox'),args.filter(x=>x!=='--headless'),args.concat('--profile','/another')])assert.throws(()=>parseFirefoxApplicationArguments(value));
});
test('log ownership is limited to writable standard descriptors on the private launch files',async()=>{
 const {parseFirefoxApplicationOwners}=await import(library),out='/private/log with spaces/stdout',err='/private/log with spaces/stderr';
 const data=Buffer.from('p71446\0\nf8\0aw\0n'+out+'\0\nf1\0aw\0n/private/another\0\np21\0\nf1\0au\0n'+out+'\0\nf2\0aw\0n'+err+'\0\np22\0\nf1\0ar\0n'+out+'\0\n');
 assert.deepEqual(parseFirefoxApplicationOwners(data,[out,err]),[21]);
});
function lifecycle({abortAt,delayOwner=false,force=false,exitCode=0}={}){
 const controller=new AbortController(),events=[],written={stdout:[],stderr:[]};let finish,ticks=0,clock=0,live=false,closed=false;
 const owner={pid:21,program:executable,start:'original-start'};
 const options={signal:controller.signal,graceMs:10000,now:()=>clock,
  launch(){events.push('launch');return new Promise(resolve=>finish=resolve);},
  async owners(){events.push('owners');return live?[owner]:[];},
  async logs(){return {stdout:Buffer.from(ticks>0?'first\nsecond\n':'first\n'),stderr:Buffer.from('original stderr\n')};},
  emit(stream,b){written[stream].push(Buffer.from(b));},
  async terminate(p,sig){assert.deepEqual(p,owner);events.push(sig);if(!force||sig==='SIGKILL'){live=false;closed=true;finish(exitCode);}},
  async wait(){assert(++ticks<12,'launcher lifecycle failed to finish');clock+=5000;if(ticks===abortAt)controller.abort();if(!closed&&(!delayOwner||ticks>=2))live=true;if(abortAt===undefined&&ticks===3){live=false;closed=true;finish(exitCode);}}
 };
 return {controller,options,events,written,clock:()=>clock};
}
test('supervisor forwards each original log byte once and waits for natural application exit',async()=>{
 const {superviseFirefoxApplication}=await import(library),f=lifecycle();assert.equal(await superviseFirefoxApplication(f.options),0);assert.equal(Buffer.concat(f.written.stdout).toString(),'first\nsecond\n');assert.equal(Buffer.concat(f.written.stderr).toString(),'original stderr\n');assert(!f.events.includes('SIGTERM'));
});
test('application launch failure is propagated without retry or normalization',async()=>{
 const {superviseFirefoxApplication}=await import(library),f=lifecycle({exitCode:23});assert.equal(await superviseFirefoxApplication(f.options),23);assert.equal(f.events.filter(x=>x==='launch').length,1);
});
test('pre-cancelled launcher starts no application',async()=>{
 const {superviseFirefoxApplication}=await import(library),f=lifecycle();f.controller.abort();assert.equal(await superviseFirefoxApplication(f.options),0);assert.deepEqual(f.events,[]);
});
test('cancellation waits for a late owned process and never signals a pre-existing browser',async()=>{
 const {superviseFirefoxApplication}=await import(library),f=lifecycle({abortAt:1,delayOwner:true});assert.equal(await superviseFirefoxApplication(f.options),0);assert.deepEqual(f.events.filter(x=>x.startsWith('SIG')),['SIGTERM']);assert(!f.events.includes('71446'));
});
test('stuck owned process gets a bounded graceful interval before forced cleanup',async()=>{
 const {superviseFirefoxApplication}=await import(library),f=lifecycle({abortAt:1,force:true});assert.equal(await superviseFirefoxApplication(f.options),0);assert.deepEqual(f.events.filter(x=>x.startsWith('SIG')),['SIGTERM','SIGKILL']);assert(f.clock()>=15000);
});
test('PID reuse is rejected before signalling a different process generation',async()=>{
 const {terminateFirefoxApplicationOwner}=await import(library),sent=[],owner={pid:21,program:executable,start:'one'};
 await assert.rejects(terminateFirefoxApplicationOwner(owner,'SIGTERM',async()=>[{...owner,start:'two'}],(...a)=>sent.push(a)),/identity/i);assert.deepEqual(sent,[]);
 assert.equal(await terminateFirefoxApplicationOwner(owner,'SIGTERM',async()=>[],(...a)=>sent.push(a)),false);assert.deepEqual(sent,[]);
 assert.equal(await terminateFirefoxApplicationOwner(owner,'SIGTERM',async()=>[owner],(...a)=>sent.push(a)),true);assert.deepEqual(sent,[[21,'SIGTERM']]);
});

function interpreterFixture(){
 const directory=mkdtempSync(join(tmpdir(),'purity-firefox-shim-')),interpreter=join(directory,'node with spaces.mjs'),record=join(directory,'record.json');
 writeFileSync(interpreter,'#!/usr/bin/env node\nimport{writeFileSync}from"node:fs";writeFileSync(process.env.PURITY_FIREFOX_SHIM_RECORD,JSON.stringify(process.argv.slice(2)));process.stdout.write("original stdout\\n");process.stderr.write("original stderr\\n");\n',{mode:0o755});
 return {directory,interpreter,record};
}
test('shell launcher preserves spaces, every Firefox argument, and both output streams',()=>{
 const f=interpreterFixture();try{const r=spawnSync(launcher,[...args,'--purity-node-executable='+f.interpreter],{env:{...process.env,PURITY_FIREFOX_SHIM_RECORD:f.record},encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(readFileSync(f.record,'utf8')),[fileURLToPath(library),...args]);assert.equal(r.stdout,'original stdout\n');assert.equal(r.stderr,'original stderr\n');}finally{rmSync(f.directory,{recursive:true,force:true});}
});
test('shell launcher rejects a duplicate interpreter even when the first value is empty',()=>{
 const f=interpreterFixture();try{const r=spawnSync(launcher,['--purity-node-executable=','--purity-node-executable='+f.interpreter,...args],{env:{...process.env,PURITY_FIREFOX_SHIM_RECORD:f.record},encoding:'utf8'});assert.notEqual(r.status,0);assert.match(r.stderr,/one Node interpreter/);}finally{rmSync(f.directory,{recursive:true,force:true});}
});
test('an owned process exiting between revalidation and signal is not a launcher failure',async()=>{
 const {terminateFirefoxApplicationOwner}=await import(library),owner={pid:21,program:executable,start:'one'},error=Object.assign(Error('gone'),{code:'ESRCH'});
 assert.equal(await terminateFirefoxApplicationOwner(owner,'SIGTERM',async()=>[owner],()=>{throw error;}),false);
});

test('application mode explicitly isolates Firefox while retaining all original arguments',async()=>{
 const {parseFirefoxApplicationArguments}=await import(library),r=parseFirefoxApplicationArguments(args);assert.deepEqual(r.args,args.slice(0,-1));assert.deepEqual(r.applicationArgs,[...r.args,'--new-instance']);
 const already=parseFirefoxApplicationArguments([...args,'--new-instance']);assert.equal(already.applicationArgs.filter(x=>x==='--new-instance').length,1);
});
test('open exit zero without an owned browser is rejected instead of treated as startup success',async()=>{
 const {superviseFirefoxApplication}=await import(library);let waits=0;
 await assert.rejects(superviseFirefoxApplication({signal:new AbortController().signal,launch:()=>Promise.resolve(0),owners:async()=>[],logs:async()=>({stdout:Buffer.alloc(0),stderr:Buffer.from('headless')}),emit:()=>{},terminate:()=>assert.fail('no owner to signal'),now:()=>0,wait:async()=>{assert(++waits<3);}}),/owned.*process/i);
});

test('explicit launcher metadata stays under the owned private task root',async()=>{
 const {createFirefoxApplicationLogDirectory}=await import(library),root=mkdtempSync(join(tmpdir(),'purity-firefox-log-root-'));
 try{const a=await createFirefoxApplicationLogDirectory(root),b=await createFirefoxApplicationLogDirectory(root);assert.notEqual(a,b);for(const p of [a,b]){assert(p.startsWith(realpathSync(root)+'/purity-firefox-application-'));assert.equal(statSync(p).mode&0o777,0o700);}}finally{rmSync(root,{recursive:true,force:true});}
});
test('launcher refuses relative, public, file and symlink metadata roots before launch',async()=>{
 const {createFirefoxApplicationLogDirectory}=await import(library),root=mkdtempSync(join(tmpdir(),'purity-firefox-log-root-'));try{const pub=join(root,'public'),file=join(root,'file'),link=join(root,'link');mkdirSync(pub);chmodSync(pub,0o755);writeFileSync(file,'not a directory');symlinkSync(root,link);for(const path of ['relative',pub,file,link])await assert.rejects(createFirefoxApplicationLogDirectory(path),/private|absolute|directory/i);}finally{rmSync(root,{recursive:true,force:true});}
});
test('log capture failure cleans the owned application before preserving the original error',async()=>{
 const {superviseFirefoxApplication}=await import(library),f=lifecycle(),error=Error('capture read failed'),original=f.options.logs;let reads=0;
 f.options.logs=async()=>{if(++reads===2)throw error;return original();};await assert.rejects(superviseFirefoxApplication(f.options),e=>e===error);assert.deepEqual(f.events.filter(x=>x.startsWith('SIG')),['SIGTERM']);
});
test('output forwarding failure cleans the owned application without retrying launch',async()=>{
 const {superviseFirefoxApplication}=await import(library),f=lifecycle(),error=Object.assign(Error('pipe closed'),{code:'EPIPE'});f.options.emit=()=>{throw error;};await assert.rejects(superviseFirefoxApplication(f.options),e=>e===error);assert.deepEqual(f.events.filter(x=>x.startsWith('SIG')),['SIGTERM']);assert.equal(f.events.filter(x=>x==='launch').length,1);
});

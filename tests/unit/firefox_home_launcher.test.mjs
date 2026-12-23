import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,openSync,closeSync,existsSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const launcher=fileURLToPath(new URL('../../tools/firefox-home-launcher.sh',import.meta.url));
function fixture(exitCode=0){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'purity-firefox-home-'))),target=join(root,'browser with spaces.mjs'),record=join(root,'record.json'),profile=join(root,'profile with spaces');
 mkdirSync(profile);
 writeFileSync(target,'#!/usr/bin/env node\nimport {writeFileSync,appendFileSync,readFileSync,statSync} from "node:fs";\nconst home=process.env.CFFIXED_USER_HOME;\nwriteFileSync(process.env.PURITY_FIREFOX_TEST_RECORD,JSON.stringify({args:process.argv.slice(2),home,mode:home?statSync(home).mode&0o777:null,pipe:process.env.PURITY_FIREFOX_TEST_PIPE?readFileSync(3,"utf8"):null}));appendFileSync(process.env.PURITY_FIREFOX_TEST_RECORD+".calls","1\\n");process.exit('+exitCode+');\n',{mode:0o755});
 return {root,target,record,profile,env:{...process.env,PURITY_FIREFOX_TEST_RECORD:record,CFFIXED_USER_HOME:'/inherited/home'}};
}
test('Firefox launcher preserves protocol arguments and points only this process at a private home inside its profile',()=>{
 for(const flag of ['-profile','--profile']){
  const f=fixture();try{const args=['-no-remote','--headless',flag,f.profile,'-juggler-pipe','--example=two words'],r=spawnSync(launcher,['--purity-firefox-executable='+f.target,...args],{env:f.env,encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(readFileSync(f.record,'utf8')),{args,home:join(f.profile,'purity-home'),mode:0o700,pipe:null});}finally{rmSync(f.root,{recursive:true,force:true});}
 }
});
test('Firefox launcher preserves an inherited protocol file descriptor',()=>{
 const f=fixture();let fd;try{const input=join(f.root,'protocol.txt');writeFileSync(input,'original protocol pipe');fd=openSync(input,'r');const r=spawnSync(launcher,['-profile',f.profile,'-juggler-pipe','--purity-firefox-executable='+f.target],{env:{...f.env,PURITY_FIREFOX_TEST_PIPE:'1'},encoding:'utf8',stdio:['ignore','pipe','pipe',fd]});assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(readFileSync(f.record,'utf8')).pipe,'original protocol pipe');}finally{if(fd!==undefined)closeSync(fd);rmSync(f.root,{recursive:true,force:true});}
});
test('Firefox launcher propagates failure without restarting the original executable',()=>{
 const f=fixture(23);try{const r=spawnSync(launcher,['--headless','--profile',f.profile,'--purity-firefox-executable='+f.target],{env:f.env,encoding:'utf8'});assert.equal(r.status,23);assert.equal(readFileSync(f.record+'.calls','utf8'),'1\n');}finally{rmSync(f.root,{recursive:true,force:true});}
});
test('Firefox launcher refuses to start without one existing absolute profile directory',()=>{
 const f=fixture();try{for(const args of [['--headless'],['--profile','relative'],['--profile',join(f.root,'missing')],['--profile',f.profile,'--profile',f.profile]]){const r=spawnSync(launcher,[...args,'--purity-firefox-executable='+f.target],{env:f.env,encoding:'utf8'});assert.equal(r.status,1);assert.match(r.stderr,/absolute Firefox profile/);assert.equal(existsSync(f.record),false);}}finally{rmSync(f.root,{recursive:true,force:true});}
});
test('default check includes the Firefox home launcher contract',()=>{
 const p=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'));assert(p.scripts['test:checkpoint-fixtures'].includes('tests/unit/firefox_home_launcher.test.mjs'));
});

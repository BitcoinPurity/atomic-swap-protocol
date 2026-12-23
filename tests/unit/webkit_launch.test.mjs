import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,openSync,closeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const launcher=fileURLToPath(new URL('../../tools/webkit-process-launcher.sh',import.meta.url));
function fixture(exitCode=0){
 const root=mkdtempSync(join(tmpdir(),'purity-webkit-launch-')),target=join(root,'browser with spaces.mjs'),record=join(root,'record.json');
 writeFileSync(target,'#!/usr/bin/env node\nimport {writeFileSync,appendFileSync,readFileSync} from "node:fs";\nwriteFileSync(process.env.PURITY_WEBKIT_TEST_RECORD,JSON.stringify({args:process.argv.slice(2),pipe:process.env.PURITY_WEBKIT_TEST_PIPE?readFileSync(3,"utf8"):null}));appendFileSync(process.env.PURITY_WEBKIT_TEST_RECORD+".calls","1\\n");process.exit('+exitCode+');\n',{mode:0o755});
 return {root,target,record,env:{...process.env,PURITY_WEBKIT_TEST_RECORD:record}};
}
test('WebKit launcher preserves protocol arguments and adds only a process-local native animation default',()=>{
 const f=fixture();try{const args=['--inspector-pipe','--headless','--no-startup-window','--example=two words'],r=spawnSync(launcher,[...args,'--purity-webkit-executable='+f.target],{env:f.env,encoding:'utf8'});assert.equal(r.status,0);assert.deepEqual(JSON.parse(readFileSync(f.record,'utf8')),{args:[...args,'-NSAutomaticWindowAnimationsEnabled','NO'],pipe:null});}finally{rmSync(f.root,{recursive:true,force:true});}
});
test('WebKit launcher preserves an inherited protocol file descriptor',()=>{
 const f=fixture();let fd;try{const input=join(f.root,'protocol.txt');writeFileSync(input,'original protocol pipe');fd=openSync(input,'r');const r=spawnSync(launcher,['--inspector-pipe','--purity-webkit-executable='+f.target],{env:{...f.env,PURITY_WEBKIT_TEST_PIPE:'1'},encoding:'utf8',stdio:['ignore','pipe','pipe',fd]});assert.equal(r.status,0);assert.equal(JSON.parse(readFileSync(f.record,'utf8')).pipe,'original protocol pipe');}finally{if(fd!==undefined)closeSync(fd);rmSync(f.root,{recursive:true,force:true});}
});
test('WebKit launcher propagates failure without restarting the original executable',()=>{
 const f=fixture(23);try{const r=spawnSync(launcher,['--headless','--purity-webkit-executable='+f.target],{env:f.env,encoding:'utf8'});assert.equal(r.status,23);assert.equal(readFileSync(f.record+'.calls','utf8'),'1\n');}finally{rmSync(f.root,{recursive:true,force:true});}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../..',import.meta.url));

test('Core matrix unit fixture isolates inherited Firefox capture mode and metadata before its original four assertions',()=>{
 const before={mode:process.env.PURITY_FIREFOX_BIDI_CAPTURE,metadata:process.env.PURITY_FIREFOX_BIDI_CAPTURE_METADATA};
 const env={...process.env,PURITY_FIREFOX_EXECUTABLE:'/unit/firefox',PURITY_FIREFOX_BIDI_CAPTURE:'per-test',PURITY_FIREFOX_BIDI_CAPTURE_METADATA:'/unit/current-capture'};delete env.NODE_TEST_CONTEXT;
 const result=spawnSync(process.execPath,['--test-reporter=tap','--input-type=module','-e',"import assert from 'node:assert/strict';await import('./tests/unit/core_browser_matrix.test.mjs');assert.equal(process.env.PURITY_FIREFOX_BIDI_CAPTURE,undefined);assert.equal(process.env.PURITY_FIREFOX_BIDI_CAPTURE_METADATA,undefined);"],{cwd,env,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/# tests 4\b/);assert.match(result.stdout,/# pass 4\b/);assert.match(result.stdout,/# fail 0\b/);assert.match(result.stdout,/# skipped 0\b/);assert.match(result.stdout,/# todo 0\b/);
 assert.deepEqual({mode:process.env.PURITY_FIREFOX_BIDI_CAPTURE,metadata:process.env.PURITY_FIREFOX_BIDI_CAPTURE_METADATA},before);
});

test('production capture configuration still rejects a missing explicit Firefox executable',()=>{
 const env={...process.env,PURITY_FIREFOX_BIDI_CAPTURE:'per-test',PURITY_FIREFOX_BIDI_CAPTURE_METADATA:'/unit/current-capture'};delete env.PURITY_FIREFOX_EXECUTABLE;delete env.NODE_TEST_CONTEXT;
 const result=spawnSync(process.execPath,['--input-type=module','-e',"await import('./playwright.matrix.config.mjs');"],{cwd,env,encoding:'utf8'});
 assert.notEqual(result.status,0);assert.match(result.stderr,/Firefox capture mode requires an explicit Firefox executable/);
});

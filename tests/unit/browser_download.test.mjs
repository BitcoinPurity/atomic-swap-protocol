import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,realpath,chmod,writeFile,rename,symlink,mkdir,rm,readFile,readdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

async function fixture(t){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'purity-download-')));
  await chmod(dir,0o700);t.after(()=>rm(dir,{recursive:true,force:true}));
  const page=new EventEmitter();
  const use={browserName:'firefox',channel:'moz-firefox',launchOptions:{downloadsPath:dir,firefoxUserPrefs:{'browser.download.folderList':2,'browser.download.dir':dir,'browser.download.useDownloadDir':true,'browser.helperApps.neverAsk.saveToDisk':'application/json,application/octet-stream','browser.download.alwaysOpenPanel':false}}};
  const {browserDownloadPath}=await import('../../tests/helpers/browser-download.mjs');
  return {dir,page,use,capture:trigger=>browserDownloadPath(page,trigger,use)};
}
function closed(page){assert.equal(page.listenerCount('close'),0);assert.equal(page.listenerCount('download'),0);}

test('native listener precedes a single trigger and returns the actual Download path',async t=>{
  const f=await fixture(t);let clicks=0;
  const path=join(f.dir,'native.json');await writeFile(path,'native');
  const {browserDownloadPath}=await import('../../tests/helpers/browser-download.mjs');
  assert.equal(await browserDownloadPath(f.page,()=>{clicks++;assert.equal(f.page.listenerCount('download'),1);f.page.emit('download',{path:async()=>path,suggestedFilename:()=> 'native.json'});},{browserName:'chromium'}),path);
  assert.equal(clicks,1);assert.equal(await readFile(path,'utf8'),'native');closed(f.page);
});
test('official Firefox captures a real completed file without a native download event',async t=>{
  const f=await fixture(t);let clicks=0;const path=join(f.dir,'backup.json');
  assert.equal(await f.capture(async()=>{clicks++;await writeFile(path,'encrypted-file');}),path);
  assert.equal(clicks,1);assert.equal(await readFile(path,'utf8'),'encrypted-file');closed(f.page);
});
test('a Firefox .part blocks a nonempty destination until the final rename',async t=>{
  const f=await fixture(t),path=join(f.dir,'backup.json');let settled=false,release;
  const ready=new Promise(resolve=>{release=resolve;});
  const result=f.capture(async()=>{await writeFile(path,'unfinished');await writeFile(path+'.part','ciphertext');release();});
  result.then(()=>{settled=true;},()=>{});await ready;await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(settled,false);await rename(path+'.part',path);assert.equal(await result,path);closed(f.page);
});
test('an empty destination cannot satisfy capture',async t=>{
  const f=await fixture(t);let settled=false,release;const ready=new Promise(resolve=>{release=resolve;});
  const result=f.capture(async()=>{await writeFile(join(f.dir,'empty.json'),'');release();});
  result.then(()=>{settled=true;},()=>{});await ready;await new Promise(resolve=>setTimeout(resolve,20));assert.equal(settled,false);
  const rejected=assert.rejects(result,/closed/i);f.page.emit('close');await rejected;closed(f.page);
});
test('stale files are ignored and original bytes remain untouched',async t=>{
  const f=await fixture(t),old=join(f.dir,'stale.json'),fresh=join(f.dir,'fresh.json');await writeFile(old,'old');
  assert.equal(await f.capture(()=>writeFile(fresh,'new')),fresh);
  assert.equal(await readFile(old,'utf8'),'old');closed(f.page);
});
test('replacement of a previous filename is observed as a new completed file',async t=>{
  const f=await fixture(t),path=join(f.dir,'backup.json');await writeFile(path,'old');
  assert.equal(await f.capture(()=>writeFile(path,'new-ciphertext')),path);
  assert.equal(await readFile(path,'utf8'),'new-ciphertext');closed(f.page);
});
test('multiple new completed files are rejected rather than selecting the first',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.capture(async()=>{await writeFile(join(f.dir,'one.json'),'one');await writeFile(join(f.dir,'two.json'),'two');}),/ambiguous/i);closed(f.page);
});
test('symlinks cannot supply downloaded bytes',async t=>{
  const f=await fixture(t),outside=join(f.dir,'original.json');await writeFile(outside,'old');
  await assert.rejects(f.capture(()=>symlink(outside,join(f.dir,'alias.json'))),/regular|symlink/i);closed(f.page);
});
test('a relative downloads directory is rejected before clicking',async t=>{
  const f=await fixture(t);f.use.launchOptions.downloadsPath='relative';let clicks=0;
  await assert.rejects(f.capture(()=>{clicks++;}),/absolute|directory/i);assert.equal(clicks,0);closed(f.page);
});
test('missing official Firefox configuration fails before clicking',async t=>{
  const f=await fixture(t);delete f.use.launchOptions.downloadsPath;let clicks=0;
  await assert.rejects(f.capture(()=>{clicks++;}),/directory|downloadsPath/i);assert.equal(clicks,0);closed(f.page);
});
test('shared directory permissions are rejected before clicking',async t=>{
  const f=await fixture(t);await chmod(f.dir,0o755);let clicks=0;
  await assert.rejects(f.capture(()=>{clicks++;}),/private|permission/i);assert.equal(clicks,0);closed(f.page);
});
test('a symlink directory is rejected before clicking',async t=>{
  const f=await fixture(t),alias=f.dir+'-alias';await symlink(f.dir,alias);t.after(()=>rm(alias,{force:true}));
  f.use.launchOptions.downloadsPath=alias;f.use.launchOptions.firefoxUserPrefs['browser.download.dir']=alias;
  await assert.rejects(f.capture(()=>assert.fail('must not click')),/symlink|directory/i);closed(f.page);
});
test('mismatched Firefox directory preferences are rejected before clicking',async t=>{
  const f=await fixture(t);f.use.launchOptions.firefoxUserPrefs['browser.download.dir']=f.dir+'/other';
  await assert.rejects(f.capture(()=>assert.fail('must not click')),/preferences|configuration/i);closed(f.page);
});
test('Firefox page closure aborts an absent download and releases observers',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.capture(()=>{f.page.emit('close');}),/closed/i);closed(f.page);
});
test('trigger failure is propagated and observers are removed',async t=>{
  const f=await fixture(t),failure=new Error('controlled click failed');
  await assert.rejects(f.capture(()=>{throw failure;}),error=>error===failure);closed(f.page);
});
test('native trigger failure does not leave a download listener',async t=>{
  const f=await fixture(t),{browserDownloadPath}=await import('../../tests/helpers/browser-download.mjs');
  await assert.rejects(browserDownloadPath(f.page,()=>{throw new Error('controlled click failed');},{browserName:'webkit'}),/controlled click failed/);closed(f.page);
});
test('a stale file alone cannot satisfy a capture before page closure',async t=>{
  const f=await fixture(t);await writeFile(join(f.dir,'stale.json'),'old');
  await assert.rejects(f.capture(()=>{setImmediate(()=>f.page.emit('close'));}),/closed/i);closed(f.page);
});
test('directory replacement while waiting cannot redirect capture',async t=>{
  const f=await fixture(t),moved=f.dir+'-old';t.after(()=>rm(moved,{recursive:true,force:true}));
  await assert.rejects(f.capture(async()=>{await rename(f.dir,moved);await mkdir(f.dir,{mode:0o700});await writeFile(join(f.dir,'replacement.json'),'new');}),/directory.*changed/i);closed(f.page);
});
test('directory disappearance while waiting reports changed directory and releases observers',async t=>{
  const f=await fixture(t),moved=f.dir+'-old';t.after(()=>rm(moved,{recursive:true,force:true}));
  await assert.rejects(f.capture(()=>rename(f.dir,moved)),/directory.*changed/i);closed(f.page);
});
test('capture itself performs no file writes',async t=>{
  const f=await fixture(t),path=join(f.dir,'backup.json');await f.capture(()=>writeFile(path,'ciphertext'));
  assert.deepEqual(await readdir(f.dir),['backup.json']);assert.equal((await stat(path)).size,10);closed(f.page);
});
test('native filename metadata is preserved separately from its random artifact path',async t=>{
  const f=await fixture(t),{captureBrowserDownload}=await import('../../tests/helpers/browser-download.mjs');
  assert.deepEqual(await captureBrowserDownload(f.page,()=>{f.page.emit('download',{path:async()=>join(f.dir,'random-artifact'),suggestedFilename:()=> 'original.json'});},{browserName:'webkit'}),{path:join(f.dir,'random-artifact'),suggestedFilename:'original.json'});closed(f.page);
});
test('Firefox filename metadata is the name of the actual saved file',async t=>{
  const f=await fixture(t),{captureBrowserDownload}=await import('../../tests/helpers/browser-download.mjs'),path=join(f.dir,'backup.json');
  assert.deepEqual(await captureBrowserDownload(f.page,()=>writeFile(path,'ciphertext'),f.use),{path,suggestedFilename:'backup.json'});closed(f.page);
});

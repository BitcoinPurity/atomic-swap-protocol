import {execFile,spawn} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {basename,dirname,extname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {appendFile,chmod,lstat,mkdir,mkdtemp,readFile,realpath,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const execute=promisify(execFile);
function applicationPath(executable){
 if(typeof executable!=='string'||!isAbsolute(executable)||basename(executable)!=='firefox'||basename(dirname(executable))!=='MacOS'||basename(dirname(dirname(executable)))!=='Contents'||extname(dirname(dirname(dirname(executable))))!=='.app')throw Error('Expected absolute Firefox application executable');
 return dirname(dirname(dirname(executable)));
}
export function firefoxApplicationLaunchOptions({mode,platform=process.platform,executable,nodeExecutable=process.execPath}={}){
 if(mode===undefined)return;
 if(mode!=='launchservices')throw Error('Unsupported Firefox launch mode');
 if(platform!=='darwin')throw Error('Firefox application launch requires macOS');
 applicationPath(executable);if(!isAbsolute(nodeExecutable))throw Error('Expected absolute Node interpreter');
 return {executablePath:fileURLToPath(new URL('./firefox-process-launcher.sh',import.meta.url)),args:['--purity-node-executable='+nodeExecutable,'--purity-firefox-executable='+executable]};
}
export function parseFirefoxApplicationArguments(values){
 const selected=values.filter(a=>a.startsWith('--purity-firefox-executable='));if(selected.length!==1)throw Error('Expected one Firefox executable');
 const executable=selected[0].slice('--purity-firefox-executable='.length),application=applicationPath(executable),args=values.filter(a=>!a.startsWith('--purity-firefox-executable='));
 const profiles=args.flatMap((a,i)=>a==='--profile'?[i]:[]);
 if(profiles.length!==1||!isAbsolute(args[profiles[0]+1]??'')||args.filter(a=>a==='--remote-debugging-port=0').length!==1||!args.includes('--headless')||args.some(a=>a.startsWith('--purity-')||a.startsWith('--profile=')||['--foreground','--juggler-pipe','--inspector-pipe','--no-sandbox','--disable-sandbox'].includes(a)))throw Error('Expected original headless Firefox BiDi arguments');
 return {executable,application,args,home:join(args[profiles[0]+1],'purity-home'),applicationArgs:args.includes('--new-instance')?args:[...args,'--new-instance']};
}
export function parseFirefoxApplicationOwners(buffer,paths){
 const result=new Set();let pid,descriptor,access;
 for(let field of buffer.toString('utf8').split('\0')){
  if(field.startsWith('\n'))field=field.slice(1);if(!field)continue;
  const value=field.slice(1);
  if(field[0]==='p'){pid=Number(value);descriptor=undefined;access=undefined;}
  else if(field[0]==='f'){descriptor=value;access=undefined;}
  else if(field[0]==='a')access=value;
  else if(field[0]==='n'&&Number.isSafeInteger(pid)&&pid>0&&['1','2'].includes(descriptor)&&['w','u'].includes(access)&&paths.includes(value))result.add(pid);
 }
 return [...result].sort((a,b)=>a-b);
}
export async function createFirefoxApplicationLogDirectory(parent){
 if(parent!==undefined){
  if(!isAbsolute(parent))throw Error('Expected absolute private launcher metadata directory');
  const info=await lstat(parent);if(!info.isDirectory()||info.isSymbolicLink()||(info.mode&0o777)!==0o700||info.uid!==process.getuid())throw Error('Expected owned private launcher metadata directory');
 }
 const directory=await realpath(await mkdtemp(join(parent??tmpdir(),'purity-firefox-application-')));await chmod(directory,0o700);return directory;
}
export async function terminateFirefoxApplicationOwner(owner,signal,owners,send){
 const current=(await owners()).find(p=>p.pid===owner.pid);if(!current)return false;
 if(!isDeepStrictEqual(current,owner))throw Error('Firefox application process identity changed');
 try{send(owner.pid,signal);}catch(error){if(error.code==='ESRCH')return false;throw error;}return true;
}
export async function superviseFirefoxApplication({launch,owners,logs,emit,wait,now,signal,graceMs=10000,terminate}){
 if(signal.aborted)return 0;
 let ended=false,exit,error,captureError,verified=false,stoppingAt;
 const completion=launch().then(code=>{ended=true;exit=code;},failure=>{ended=true;error=failure;});
 const offsets={stdout:0,stderr:0},known=new Map(),sent=new Map();
 for(;;){
  const stopping=signal.aborted||ended||captureError,current=!verified||stopping?await owners():[];
  for(const owner of current){const prior=known.get(owner.pid);if(prior&&!isDeepStrictEqual(prior,owner))throw Error('Firefox application process identity changed');known.set(owner.pid,owner);}
  if(current.length)verified=true;
  if(!captureError)try{
   const output=await logs();
   if(verified||ended)for(const stream of ['stdout','stderr']){const data=output[stream];if(data.length<offsets[stream])throw Error('Firefox application log was truncated');if(data.length>offsets[stream])emit(stream,data.subarray(offsets[stream]));offsets[stream]=data.length;}
  }catch(failure){captureError=failure;}
  if(stopping){
   stoppingAt??=now();
   for(const owner of current){const previous=sent.get(owner.pid),next=previous===undefined?'SIGTERM':previous==='SIGTERM'&&now()-stoppingAt>=graceMs?'SIGKILL':undefined;if(next){await terminate(owner,next);sent.set(owner.pid,next);}}
   if(ended&&current.length===0){await completion;if(captureError)throw captureError;if(error)throw error;if(exit===0&&!verified)throw Error('Firefox application exited without an owned process');return exit;}
  }
  await wait();
 }
}
async function run(){
 if(process.platform!=='darwin')throw Error('Firefox application launch requires macOS');
 const request=parseFirefoxApplicationArguments(process.argv.slice(2)),application=await realpath(request.application),executable=await realpath(request.executable),directory=await createFirefoxApplicationLogDirectory(process.env.PURITY_FIREFOX_LAUNCH_METADATA);
 const files={stdout:join(directory,'stdout.log'),stderr:join(directory,'stderr.log')};
 const ownerLog=join(directory,'owners.jsonl'),signalLog=join(directory,'signals.jsonl'),observed=new Set();
 for(const p of [...Object.values(files),ownerLog,signalLog])await writeFile(p,'',{flag:'wx',mode:0o600});
 // LaunchServices does not pass this process's environment on; see firefox-home-launcher.sh.
 await mkdir(request.home,{recursive:true,mode:0o700});
 const command=['-n','-g','-W','-a',application,'--env','CFFIXED_USER_HOME='+request.home,'--stdout',files.stdout,'--stderr',files.stderr,'--args',...request.applicationArgs];
 const programHashes=Object.fromEntries(await Promise.all([process.execPath,executable,'/bin/bash','/usr/bin/open','/usr/sbin/lsof','/bin/ps'].map(async p=>[p,createHash('sha256').update(await readFile(p)).digest('hex')]))),profile=request.args[request.args.indexOf('--profile')+1];
 await writeFile(join(directory,'launch.json'),JSON.stringify({format:'purity-firefox-application-launch-v1',wrapper_pid:process.pid,parent_pid:process.ppid,executable,application,command,program_sha256:programHashes,profile_sha256:createHash('sha256').update(await readFile(join(profile,'user.js'))).digest('hex')},null,2)+'\n',{flag:'wx',mode:0o600});
 const owners=async()=>{
  let output;try{output=(await execute('/usr/sbin/lsof',['-nP','-a','-d1,2','-F0pafn','--',files.stdout,files.stderr],{encoding:'buffer'})).stdout;}catch(error){if(error.code===1)return [];throw error;}
  const result=[];
  for(const pid of parseFirefoxApplicationOwners(output,Object.values(files))){
   let fields;try{fields=await Promise.all(['comm','lstart','uid'].map(field=>execute('/bin/ps',['-ww','-p',String(pid),'-o',field+'='])));}catch(error){if(error.code===1)continue;throw error;}
   const program=await realpath(fields[0].stdout.trim()),path=relative(application,program);
   if(!path||path==='..'||path.startsWith('..'+sep)||isAbsolute(path)||Number(fields[2].stdout.trim())!==process.getuid())throw Error('Unexpected Firefox application log owner');
   const owner={pid,program,start:fields[1].stdout.trim()},key=JSON.stringify(owner);if(!observed.has(key)){await appendFile(ownerLog,key+'\n');observed.add(key);}result.push(owner);
  }
  return result;
 };
 const snapshots={stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)},controller=new AbortController(),stop=()=>controller.abort();process.on('SIGTERM',stop);process.on('SIGINT',stop);
 let child,outputError;
 const failedOutput=error=>{outputError??=error;controller.abort();};process.stdout.on('error',failedOutput);process.stderr.on('error',failedOutput);
 try{
  process.stderr.write('Purity Firefox application logs: '+directory+'\n');
  const code=await superviseFirefoxApplication({signal:controller.signal,now:()=>performance.now(),wait:()=>new Promise(r=>setTimeout(r,50)),owners,
   launch:()=>new Promise((resolve,reject)=>{child=spawn('/usr/bin/open',command,{stdio:['ignore','ignore','inherit']});child.once('error',reject);child.once('exit',code=>resolve(code??1));}),
   logs:async()=>{for(const stream of ['stdout','stderr']){const size=(await stat(files[stream])).size;if(size!==snapshots[stream].length)snapshots[stream]=await readFile(files[stream]);}return snapshots;},
   emit:(stream,data)=>{if(!outputError)process[stream].write(data);},
   terminate:async(owner,signal)=>{const sent=await terminateFirefoxApplicationOwner(owner,signal,owners,(pid,sig)=>process.kill(pid,sig));if(sent)await appendFile(signalLog,JSON.stringify({...owner,signal})+'\n');return sent;}});
  await writeFile(join(directory,'exit.json'),JSON.stringify({actual_open_exit:code,Firefox_exit_code_observed:false,output_failed:!!outputError,output_error_code:outputError?.code??null,remaining_log_owners:await owners()},null,2)+'\n',{flag:'wx',mode:0o600});process.exitCode=outputError?1:code;
 }finally{process.off('SIGTERM',stop);process.off('SIGINT',stop);process.stdout.off('error',failedOutput);process.stderr.off('error',failedOutput);if(child&&child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))run().catch(error=>{if(!process.stderr.destroyed&&!process.stderr.errored)process.stderr.write(String(error.message)+'\n');process.exitCode=1;});

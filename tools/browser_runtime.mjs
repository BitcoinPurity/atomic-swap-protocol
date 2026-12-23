import {readFileSync,readdirSync,realpathSync,readlinkSync,statSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,relative,join,sep,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual,parseArgs} from 'node:util';
const engines=['chromium','firefox','webkit'];
const inside=(root,path)=>{const rel=relative(root,path);return rel!==''&&!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);};
export function snapshotBrowserRuntime(ownedRoot,executables){
 const root=realpathSync(ownedRoot);if(!isDeepStrictEqual(Object.keys(executables).sort(),engines))throw Error('all three engine paths required');
 const result={format:'purity-owned-browser-runtime-v1',owned_root:root,engines:{}};
 for(const engine of engines){
  const executable=realpathSync(resolve(executables[engine]));if(!inside(root,executable))throw Error('browser executable outside dedicated root');
  const directory=join(root,relative(root,executable).split(sep)[0]);if(!statSync(directory).isDirectory()||!inside(directory,realpathSync(executable)))throw Error('browser executable outside engine directory');
  const asset_sha256={},asset_modes={},symlinks={};
  const walk=folder=>{for(const entry of readdirSync(folder,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
   if(['.DS_Store','INSTALLATION_COMPLETE','DEPENDENCIES_VALIDATED'].includes(entry.name))continue;
   const path=join(folder,entry.name),key=relative(directory,path);
   if(entry.isSymbolicLink()){if(!inside(directory,realpathSync(path)))throw Error('runtime symlink outside engine directory');symlinks[key]=readlinkSync(path);}
   else if(entry.isDirectory())walk(path);
   else if(entry.isFile()){asset_sha256[key]=createHash('sha256').update(readFileSync(path)).digest('hex');asset_modes[key]=statSync(path).mode&0o777;}
   else throw Error('unsupported browser runtime entry');
  }};walk(directory);result.engines[engine]={directory,executable,asset_sha256,asset_modes,symlinks};
 }
 return result;
}
export function verifyBrowserRuntime(manifest){
 if(manifest.format!=='purity-owned-browser-runtime-v1')throw Error('unknown browser runtime manifest');
 const current=snapshotBrowserRuntime(manifest.owned_root,Object.fromEntries(engines.map(engine=>[engine,manifest.engines[engine].executable])));
 if(!isDeepStrictEqual(current,manifest))throw Error('browser runtime fingerprint mismatch');
 return current;
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
 const {positionals,values}=parseArgs({allowPositionals:true,options:{root:{type:'string'},output:{type:'string'}}}),[command,input]=positionals;
 if(command==='capture'){
  const root=realpathSync(values.root??resolve('target/phase8-pinned-browser-runtime'));if(!inside(realpathSync(resolve('target')),root))throw Error('dedicated browser root must be inside project target');
  if(!values.output)throw Error('output manifest required');process.env.PLAYWRIGHT_BROWSERS_PATH=root;const types=await import('@playwright/test'),manifest=snapshotBrowserRuntime(root,Object.fromEntries(engines.map(engine=>[engine,types[engine].executablePath()])));writeFileSync(values.output,JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({status:'captured',files:Object.fromEntries(engines.map(engine=>[engine,Object.keys(manifest.engines[engine].asset_sha256).length]))}));
 }else if(command==='verify'&&input){const manifest=verifyBrowserRuntime(JSON.parse(readFileSync(input,'utf8')));console.log(JSON.stringify({status:'verified',engines:Object.keys(manifest.engines)}));}
 else throw Error('use capture --root path --output manifest or verify manifest');
}

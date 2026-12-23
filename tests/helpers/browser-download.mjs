import {test} from '@playwright/test';
import {watch} from 'node:fs';
import {lstat,readdir,realpath} from 'node:fs/promises';
import {basename,isAbsolute,join,resolve} from 'node:path';

export async function captureBrowserDownload(page,trigger,use=test.info().project.use){
  const officialFirefox=use.browserName==='firefox'&&use.channel==='moz-firefox';
  let directory,directoryStat,baseline;
  async function snapshot(){
    try{
    const current=await lstat(directory);
    if(!current.isDirectory()||current.isSymbolicLink()||current.ino!==directoryStat.ino||current.dev!==directoryStat.dev||await realpath(directory)!==resolve(directory))throw new Error('Download directory changed');
    const files=new Map();
    for(const name of await readdir(directory)){
      let s;try{s=await lstat(join(directory,name),{bigint:true});}catch(error){if(error.code==='ENOENT')continue;throw error;}
      if(!s.isFile()||s.isSymbolicLink())throw new Error('Download must be a regular file, not a symlink');
      files.set(name,[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':'));
    }
    return files;
    }catch(error){
      if(error.code==='ENOENT')throw new Error('Download directory changed',{cause:error});
      throw error;
    }
  }
  if(officialFirefox){
    directory=use.launchOptions?.downloadsPath;
    if(typeof directory!=='string'||!isAbsolute(directory))throw new Error('Expected absolute private downloadsPath directory');
    directoryStat=await lstat(directory);
    if(!directoryStat.isDirectory()||directoryStat.isSymbolicLink()||await realpath(directory)!==resolve(directory))throw new Error('Expected a real download directory without symlinks');
    if((directoryStat.mode&0o777)!==0o700||directoryStat.uid!==process.getuid())throw new Error('Download directory must have private owner permissions');
    const prefs=use.launchOptions?.firefoxUserPrefs;
    if(prefs?.['browser.download.folderList']!==2||prefs['browser.download.dir']!==directory||prefs['browser.download.useDownloadDir']!==true||!prefs['browser.helperApps.neverAsk.saveToDisk']?.split(',').includes('application/json')||prefs['browser.download.alwaysOpenPanel']!==false)throw new Error('Expected matching Firefox download preferences');
    baseline=await snapshot();
  }
  return new Promise((resolveDownload,reject)=>{
    let observer,settled=false,triggerDone=false,nativeDownload,scanning=false,scanAgain=false;
    const finish=(error,value)=>{
      if(settled)return;settled=true;observer?.close();page.off('close',close);page.off('download',download);
      if(error)reject(error);else resolveDownload(value);
    };
    const close=()=>finish(new Error('Page closed before download completed'));
    const download=async item=>{
      try{const path=await item.path();if(!path)throw new Error('Native download has no readable path');nativeDownload={path,suggestedFilename:item.suggestedFilename()};if(triggerDone)finish(null,nativeDownload);}catch(error){finish(error);}
    };
    const scan=async()=>{
      if(settled)return;
      if(scanning){scanAgain=true;return;}
      scanning=true;
      try{
        do{
          scanAgain=false;
          const files=await snapshot(),changed=[...files].filter(([name,value])=>baseline.get(name)!==value);
          const final=changed.filter(([name,value])=>!name.endsWith('.part')&&BigInt(value.split(':')[2])>0n);
          if(final.length>1)throw new Error('Ambiguous completed downloads');
          if(triggerDone&&final.length===1&&!changed.some(([name])=>name.endsWith('.part'))){
            const name=final[0][0];finish(null,{path:join(directory,name),suggestedFilename:basename(name)});
          }
        }while(scanAgain&&!settled);
      }catch(error){finish(error);}finally{scanning=false;}
    };
    page.on('close',close);
    try{
      if(officialFirefox){observer=watch(directory,()=>{void scan();});observer.on('error',error=>finish(error));}
      else page.on('download',download);
    }catch(error){finish(error);return;}
    Promise.resolve().then(trigger).then(()=>{triggerDone=true;if(officialFirefox)void scan();else if(nativeDownload)finish(null,nativeDownload);},error=>finish(error));
  });
}

export async function browserDownloadPath(page,trigger,use){return(await captureBrowserDownload(page,trigger,use)).path;}

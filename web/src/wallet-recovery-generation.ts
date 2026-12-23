export function legacyOrderIntentBlocks(key:unknown,parent:string,order:string):boolean{
 if(typeof key!=='string'||![parent,order].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)))throw Error('The old archive source quarantine query is invalid');
 return key.startsWith('order-migration/')&&key.endsWith('/'+parent+'/'+order);
}

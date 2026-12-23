export type InstalledIdentity={source_id:string;installation_id:string;wallet_id:string;session_id:string};
export function assertInstalledProtectionIdentity(request:Readonly<Record<string,unknown>>,expected:InstalledIdentity){
 for(const key of ['source_id','installation_id','wallet_id','session_id'] as const)
  if(typeof expected[key]!=='string'||!/^[0-9a-f]{64}$/.test(expected[key])||request[key]!==expected[key])throw Error('The source of protection not matched the installation');
}

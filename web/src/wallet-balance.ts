import type {BrowserLocalWallet,WalletPublic} from './local-wallet.js';
import type {BrowserChainBackend,ChainScriptMatch,IsolationPolicy,IsolatedInputLocator} from './chain-backend.js';
export type WalletBalanceOptions={start_height:string;policy:IsolationPolicy;locators:{bitcoin:readonly IsolatedInputLocator[];purity:readonly IsolatedInputLocator[]}};
type Owner=Pick<BrowserLocalWallet,'id'|'getPublic'|'getProfiles'>;
type Reader=Pick<BrowserChainBackend,'getElectrumTip'|'discoverElectrumScript'|'getElectrumCoinbase'|'getElectrumSpendOutput'>;
type ElectrumCoinbaseSource=Readonly<{source:'electrum';coinbase_txid:string;opposite_coinbase_txid:string;coinbase_height:string;
 coinbase_block:string;opposite_coinbase_block:string;tip_hash:string;opposite_tip_hash:string;path_txids:readonly string[];funds_authorized:false}>;
export type WalletAssetBalance={profile:string;tip_hash:string;tip_height:string;start_height:string;observed_no_confirmed_spend:string;immature_coinbase:string;isolated_mature_candidates:string;unresolved_source:string;outputs:readonly {match:ChainScriptMatch;source_status:'spent'|'immature_coinbase'|'unresolved'|'verified';evidence:ElectrumCoinbaseSource|null}[]};
export type WalletBalance={format:'purity-local-wallet-balance-v1';wallet_id:string;bitcoin:WalletAssetBalance;purity:WalletAssetBalance;checked_at_utc:string;expires_at_utc:string;coverage:'electrum_script_index';mempool_status:'unknown';utxo_status:'unknown';funds_authorized:false;signing_authorized:false;broadcast_authorized:false};
function uint(v:string):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw Error('wallet balance integer invalid');return BigInt(v);}
function freeze<T>(v:T):T{if(v&&typeof v==='object'){for(const x of Object.values(v))freeze(x);Object.freeze(v);}return v;}
export async function readWalletBalance(wallet:Owner,readers:{bitcoin:Reader;purity:Reader},options:WalletBalanceOptions,signal?:AbortSignal,clock=()=>String(Math.floor(Date.now()/1000))):Promise<WalletBalance>{
 const config=structuredClone(options),scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 const at=uint(clock()),started=performance.now();let last=at,expires=at+30n;const timer=setTimeout(abort,30000);
 const check=()=>{const now=uint(clock());if(scope.signal.aborted||now<last||now>=at+30n||performance.now()-started>=30000)throw Error('wallet balance review expired');last=now;};
 try{
  if(Object.keys(config).sort().join()!=='locators,policy,start_height'||Object.keys(config.locators).sort().join()!=='bitcoin,purity'||Object.keys(config.policy).sort().join()!=='min_root_depth,min_root_height'||uint(config.start_height)===0n||uint(config.policy.min_root_depth)===0n)throw Error('wallet balance options invalid');uint(config.policy.min_root_height);
  if(at>0xffffffffffffffffn-30n)throw Error('wallet balance UTC overflow');check();
  const pins=await wallet.getProfiles();check();const keys:WalletPublic=await wallet.getPublic();check();
  const [bitcoinIndex,purityIndex]=await Promise.all([readers.bitcoin.getElectrumTip(scope.signal),readers.purity.getElectrumTip(scope.signal)]);check();
  if(!bitcoinIndex||!purityIndex)throw Error('wallet balance requires Electrum on both chains');
  const indexes={bitcoin:bitcoinIndex,purity:purityIndex};
  for(const asset of ['bitcoin','purity'] as const){
   const tip=indexes[asset];
   if(tip.profile!==pins[asset+'_profile' as keyof typeof pins]||tip.chain!==asset)throw Error('wallet chain profile mismatch');
  }
  const results={} as {bitcoin:WalletAssetBalance;purity:WalletAssetBalance};
  for(const asset of ['bitcoin','purity'] as const){
   const opposite=asset==='bitcoin'?'purity':'bitcoin',index=indexes[asset];
   const scan=await readers[asset].discoverElectrumScript(index,keys[asset].script_pubkey,config.start_height,scope.signal);
   check();
   if(scan.profile!==index.profile||scan.tip_hash!==index.hash||scan.tip_height!==index.height||scan.start_height!==config.start_height||scan.network!=='regtest'||scan.source!=='electrum'||scan.funds_authorized!==false||scan.mempool_status!=='unknown'||scan.utxo_status!=='unknown')throw Error('wallet discovery binding mismatch');
   expires=uint(scan.expires_at_utc)<expires?uint(scan.expires_at_utc):expires;
   if(!Array.isArray(config.locators[asset])||config.locators[asset].length>256||scan.matches.length>1000)throw Error('wallet output/locator bound exceeded');
   const locators=new Map<string,IsolatedInputLocator>();
   for(const locator of config.locators[asset]){const key=locator.outpoint_txid+':'+locator.outpoint_vout;if(locators.has(key)||!scan.matches.some(m=>m.txid===locator.outpoint_txid&&m.vout===locator.outpoint_vout))throw Error('wallet source locator is duplicate or unrelated');locators.set(key,locator);}
   let total=0n,immature=0n,isolated=0n,unresolved=0n;const outputs:WalletAssetBalance['outputs'][number][]=[],seen=new Set<string>();
   for(const match of scan.matches){
    check();const id=match.txid+':'+match.vout,amount=uint(match.amount_sat);if(seen.has(id)||match.script_pubkey!==keys[asset].script_pubkey)throw Error('wallet output binding mismatch');seen.add(id);
    if(match.chain_status==='spent'){outputs.push({match,source_status:'spent',evidence:null});continue;}
    if(match.chain_status!=='no_confirmed_spend')throw Error('wallet output status invalid');total+=amount;
    if(match.is_coinbase&&uint(match.confirmations)<100n){immature+=amount;outputs.push({match,source_status:'immature_coinbase',evidence:null});continue;}
    const locator=locators.get(id)??(match.is_coinbase?{root_height:match.creation_height,root_vout:match.vout,outpoint_txid:match.txid,outpoint_vout:match.vout,steps:[]}:undefined);
    if(locator){
     if(Object.keys(locator).sort().join()!=='outpoint_txid,outpoint_vout,root_height,root_vout,steps'||
        !Array.isArray(locator.steps)||locator.steps.length>128)throw Error('invalid wallet source locator');
     const other=indexes[opposite],root=uint(locator.root_height),depth=uint(config.policy.min_root_depth);
     if(root>uint(config.policy.min_root_height)&&uint(index.height)+1n-root>=depth&&uint(other.height)+1n-root>=depth){
      const [ownRoot,otherRoot]=await Promise.all([
       readers[asset].getElectrumCoinbase(index,locator.root_height,locator.root_vout,scope.signal),
       readers[opposite].getElectrumCoinbase(other,locator.root_height,'0',scope.signal),
      ]);check();
      if(ownRoot.txid!==otherRoot.txid&&ownRoot.block_hash!==otherRoot.block_hash){
       let current=ownRoot,vout=locator.root_vout;
       const seen=new Set([ownRoot.txid]);
       for(const [i,step] of locator.steps.entries()){
        if(Object.keys(step).sort().join()!=='height,next_output_vout,txid'||seen.has(step.txid)||
           i===0&&uint(step.height)-root<100n)throw Error('invalid wallet ancestry step');
        current=await readers[asset].getElectrumSpendOutput(index,current,vout,step,scope.signal);check();
        seen.add(current.txid);vout=step.next_output_vout;
       }
       if(current.txid!==match.txid||vout!==match.vout||current.height!==match.creation_height||
          current.block_hash!==match.creation_block_hash||current.amount_sat!==match.amount_sat||
          current.script_pubkey!==match.script_pubkey||current.confirmations!==match.confirmations)
        throw Error('wallet source changed');
       isolated+=amount;
       outputs.push({match,source_status:'verified',evidence:{source:'electrum',coinbase_txid:ownRoot.txid,
        opposite_coinbase_txid:otherRoot.txid,coinbase_height:locator.root_height,coinbase_block:ownRoot.block_hash,
        opposite_coinbase_block:otherRoot.block_hash,tip_hash:index.hash,opposite_tip_hash:other.hash,
        path_txids:[...seen],funds_authorized:false}});
       continue;
      }
     }
    }
    unresolved+=amount;outputs.push({match,source_status:'unresolved',evidence:null});
   }
   for(const n of [total,immature,isolated,unresolved])if(n>0xffffffffffffffffn)throw Error('wallet balance sum overflow');
   results[asset]={profile:scan.profile,tip_hash:scan.tip_hash,tip_height:scan.tip_height,start_height:config.start_height,observed_no_confirmed_spend:String(total),immature_coinbase:String(immature),isolated_mature_candidates:String(isolated),unresolved_source:String(unresolved),outputs};
  }
  for(const asset of ['bitcoin','purity'] as const){
   const tip=await readers[asset].getElectrumTip(scope.signal);check();
   if(!tip||tip.hash!==indexes[asset].hash||tip.height!==indexes[asset].height)throw Error('wallet tip changed');
  }
  const finalKeys=await wallet.getPublic();check();const finalPins=await wallet.getProfiles();check();if(JSON.stringify(finalKeys)!==JSON.stringify(keys)||JSON.stringify(finalPins)!==JSON.stringify(pins)||last>expires)throw Error('wallet identity or evidence changed');
  return freeze({format:'purity-local-wallet-balance-v1',wallet_id:wallet.id,...results,checked_at_utc:String(last),expires_at_utc:String(expires),coverage:'electrum_script_index',mempool_status:'unknown',utxo_status:'unknown',funds_authorized:false,signing_authorized:false,broadcast_authorized:false});
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();}
}

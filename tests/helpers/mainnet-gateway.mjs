import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const json=name=>JSON.parse(readFileSync(new URL('../../'+name,import.meta.url)));
const hash=data=>createHash('sha256').update(data).digest();
const FIRST=961637;

/** Recorded mainnet headers from the activation height, for 101 blocks on each chain. */
export const mainnetHeaders={
 bitcoin:json('specs/chain-profiles/bitcoin-mainnet-boundary-headers.json').headers.slice(16).map(row=>row.header_hex),
 purity:json('specs/chain-profiles/purity-mainnet-activation-headers.json').headers.slice(16),
};
export const {coinbases:mainnetCoinbases}=json('tests/fixtures/mainnet-coinbases-961638.json');
export const headerTime=raw=>Buffer.from(raw,'hex').readUInt32LE(68);
export const blockHash=raw=>hash(hash(Buffer.from(raw,'hex'))).reverse().toString('hex');
export const scriptHash=script=>hash(Buffer.from(script,'hex')).reverse().toString('hex');
/** A time at which both recorded tips are in the past. */
export const mainnetNow=Math.max(...Object.values(mainnetHeaders).flat().map(headerTime));

/** Answers the browser reader with recorded data in the shape of the local gateway. */
export function mainnetGateway(){
 const state={requests:[],headers:structuredClone(mainnetHeaders),coinbases:structuredClone(mainnetCoinbases),page:2016,override:{}};
 state.fetch=async(url,init)=>{
  const [,,network,name]=url.split('/'),body=JSON.parse(init.body);
  state.requests.push([name,body]);
  const {chain}=body,headers=state.headers[chain],row=state.coinbases[chain],tip_height=FIRST-1+headers.length;
  const frame={chain,activation_block_hash:blockHash(mainnetHeaders[chain][0]),tip_height,tip_hash:blockHash(headers.at(-1))};
  const merkle=row.merkle&&{...row.merkle,position:Number(row.merkle.position)};
  const served={txid:row.txid,tx_hex:row.tx_hex,height:961638,block_hash:row.block_hash,merkle};
  const replies={
   'header-page':()=>({...frame,start:body.start,headers_hex:headers.slice(body.start-FIRST).slice(0,Math.min(body.count,state.page)).join('')}),
   headers:()=>frame,
   raw:()=>({...frame,txid:body.txid,tx_hex:row.tx_hex}),
   coinbase:()=>({...frame,position:0,...served}),
   transaction:()=>({...frame,position:0,...served}),
   position:()=>({...frame,txid:body.txid,scripthash:body.scripthash,height:961638,block_hash:row.block_hash,mempool:false,merkle}),
   status:()=>({...frame,txid:body.txid,scripthash:body.scripthash,vout:body.vout,available:true,height:961638,block_hash:row.block_hash,mempool:false,merkle}),
   history:()=>({...frame,scripthash:body.scripthash,height:body.height,transactions:body.height>961638?[]:[served]}),
  };
  if(network!=='mainnet'||!replies[name])throw Error('unexpected Electrum request '+url);
  const reply=state.override[name]?.(replies[name](),body)??replies[name]();
  return new Response(JSON.stringify(reply),{headers:{'content-type':'application/json'}});
 };
 return state;
}

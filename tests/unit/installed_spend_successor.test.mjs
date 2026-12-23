import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyInstalledSpendSuccessor} from '../helpers/installed-refund-successor.mjs';

for(const mode of ['refund','redeem'])for(const kind of ['maker','taker'])test(`${mode} ${kind} successor passes only recovery data across both page boundaries`,async()=>{
 const sourcePage={close(){}},settings={relays:['ws://127.0.0.1:18877/ws']};
 const expected={settings,backup_hex:'54'.repeat(32),unlock:'47'.repeat(32),id:'11'.repeat(32),kind,parent:kind==='maker'?'22'.repeat(32):undefined,order:kind==='maker'?'33'.repeat(32):undefined};
 const data={...expected,sourcePage,configs:{bitcoin:{endpoint:'https://bitcoin.example/api'}},pre_public_archive:true};
 const original={wallet_id:'44'.repeat(32),archive_id:'55'.repeat(32),txid:'66'.repeat(32)};
 const captured={source_packet_exact:true,recovery_rows_exact:true,sdk_rows_exact:true,prior_packet_exact:true,wallet_id:original.wallet_id,archive_id:original.archive_id,clock_offset_ms:0,history:{signatures:[{txid:original.txid,status:'staged'}],sends:[{result:{state:'accepted'}}]}};
 const calls=[],stop=new Error('both browser argument boundaries checked');let closed=0;
 const capture=arg=>{assert.doesNotThrow(()=>structuredClone(arg));assert.deepEqual(arg.data,expected);assert.deepEqual(Object.keys(arg.data).sort(),Object.keys(expected).sort());calls.push(arg);};
 const target={context:()=>context,goto:async()=>{},evaluate:async(_fn,arg)=>{capture(arg);assert.deepEqual(arg.captured,captured);throw stop;}};
 const context={browser:()=>null,addInitScript:async()=>{},newPage:async()=>target,close:async()=>{closed++;}};
 const browser={newContext:async()=>context},page={evaluate:async(_fn,arg)=>{capture(arg);return captured;}};
 await assert.rejects(verifyInstalledSpendSuccessor({browser,page,data,original,mode}),error=>error===stop);
 assert.equal(calls.length,2);assert.equal(closed,1);assert.strictEqual(data.sourcePage,sourcePage);assert.equal(data.pre_public_archive,true);
});

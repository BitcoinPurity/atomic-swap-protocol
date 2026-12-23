import {test} from 'node:test';
import assert from 'node:assert/strict';
import canonicalize from 'canonicalize';
import {BrowserWalletRecoveryArchive as Archive} from '../../web/dist/local-wallet.js';

const wallet='a'.repeat(64),session='d'.repeat(64),orderId='e'.repeat(64),takeId='f'.repeat(64),nonce='9'.repeat(64),pins={bitcoin_profile:'b'.repeat(64),purity_profile:'c'.repeat(64)};
const hex=bytes=>Buffer.from(bytes).toString('hex'),enc=value=>new TextEncoder().encode(value),hash=async value=>hex(await crypto.subtle.digest('SHA-256',enc(value)));
const publicWallet={format:'purity-local-wallet-public-v1',network:'regtest',bitcoin:{pubkey:'02'+'11'.repeat(32),address:'bcrt1q'+'a'.repeat(38),script_pubkey:'0014'+'11'.repeat(20)},purity:{pubkey:'03'+'22'.repeat(32),address:'bcrt1q'+'c'.repeat(38),script_pubkey:'0014'+'22'.repeat(20)},funds_authorized:false,signing_authorized:false,broadcast_authorized:false};

async function fixture(mode='empty',unknownKind='future-market',mutateRows){
 const unlock=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(7),'AES-GCM',false,['encrypt','decrypt']),backup=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(8),'AES-GCM',false,['encrypt','decrypt']);
 const seal=async(key,domain,value)=>{const iv=crypto.getRandomValues(new Uint8Array(12));return {iv:hex(iv),ciphertext:hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc(JSON.stringify(domain))},key,enc(canonicalize(value))))};};
 const root={format:'purity-local-wallet-v1',id:wallet,...pins,...await seal(unlock,['Purity/LocalWallet/v1',wallet,pins.bitcoin_profile,pins.purity_profile],{format:'purity-local-wallet-seed-v1',seed_hex:'01'.repeat(32)})},rootHash=await hash(canonicalize(root));
 const sessionMaterial={format:'purity-local-wallet-session-material-v1',identity_key_hex:'02'.repeat(32),encryption_key_hex:'03'.repeat(32),mailbox_salt:'04'.repeat(32),secret_hex:null};
 const sessionRow={format:'purity-local-wallet-session-v1',wallet_id:wallet,root_hash:rootHash,...pins,session_id:session,role:'Participant',...await seal(unlock,['Purity/LocalWalletSession/v1',wallet,rootHash,pins.bitcoin_profile,pins.purity_profile,session,'Participant'],sessionMaterial)};
 const rows=[{key:wallet+'/'+session,value:sessionRow}],body={nonce,created_at:'100',expires_at:'200',author_pubkey:'5'.repeat(64),payload:{context:{base_chain_profile:pins.purity_profile,quote_chain_profile:pins.bitcoin_profile}}},event={...body,event_id:orderId,signature:'6'.repeat(128)},ledger=JSON.stringify({order_id:orderId,order_json:JSON.stringify(event),remaining_amount:'100000000',reserved_amount:'0'}),calls={prepare:0,opened:0,signed:0};
 const verifier={derive_browser_wallet_public:()=>JSON.stringify(publicWallet),derive_wallet_signer_public:(_seed,id)=>JSON.stringify({format:'purity-wallet-signer-public-v1',network:'regtest',session_id:id,identity_pubkey:'5'.repeat(64),role:'Participant',secret_hash:null,bitcoin:{...publicWallet.bitcoin,redeem_pubkey:'02'+'33'.repeat(32),refund_pubkey:'03'+'44'.repeat(32)},purity:{...publicWallet.purity,redeem_pubkey:'02'+'55'.repeat(32),refund_pubkey:'03'+'66'.repeat(32)},funds_authorized:false,signing_authorized:false,broadcast_authorized:false}),derive_wallet_encryption_public:()=>JSON.stringify({public_key:'7'.repeat(64),key_id:'8'.repeat(64)}),prepare_wallet_maker_order:()=>{calls.prepare++;return JSON.stringify({body});},sign_wallet_maker_order:()=>{calls.signed++;throw Error('history must not sign');},create_browser_order_ledger:()=>ledger,validate_event:raw=>raw,validate_relay_control:raw=>raw,browser_order_mailbox:()=>'',validate_private_mailbox_frame:()=>'',browser_swap_mailbox:()=>'',browser_swap_private_disposition:()=>'',open_browser_order_message:()=>{calls.opened++;return JSON.stringify({disposition:'candidate',message_type:'TAKE',order_id:orderId,take_id:takeId,inner_event_json:JSON.stringify({event_id:takeId})});}};
 if(!['empty','take-transport'].includes(mode)){
  const prepared=mode==='prepared',record={status:prepared?'prepared':'signed',session_id:session,profiles_json:'{}',asset_limits_json:'{}',draft_json:'{}',prepared_json:JSON.stringify({body}),order_json:prepared?null:JSON.stringify(event),ledger_json:prepared?null:ledger,created_at_utc:'100',funds_authorized:false};
  rows.push({key:'order/'+wallet+'/'+session,value:{format:'purity-local-wallet-maker-order-v1',wallet_id:wallet,session_id:session,...await seal(unlock,['Purity/LocalWalletMakerOrder/v1',rootHash,wallet,session],record)}});
 }
 if(mode==='inbox'){
  const record={order_id:orderId,take_id:takeId,take_json:JSON.stringify({event_id:takeId}),observations:[{outer_json:'{}',received_at_utc:'101',source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'1'.repeat(64),cursor:'1:0'}}],funds_authorized:false,inventory_authorized:false};
  rows.push({key:'maker-inbox/'+wallet+'/'+session+'/'+takeId,value:{format:'purity-local-wallet-maker-inbox-v1',wallet_id:wallet,session_id:session,order_id:orderId,take_id:takeId,...await seal(unlock,['Purity/LocalWalletMakerInbox/v1',rootHash,wallet,session,orderId,takeId],record)}});
 }
 if(mode==='publication'){
  const record={event_id:orderId,request_id:nonce,relay_url:'ws://127.0.0.1:18877/ws',started_at_utc:'101',completed_at_utc:null,status:'started',ack_json:null,funds_authorized:false};
  rows.push({key:'publication/'+wallet+'/'+session+'/'+nonce,value:{format:'purity-local-wallet-order-publication-v1',wallet_id:wallet,session_id:session,...await seal(unlock,['Purity/LocalWalletOrderPublication/v1',rootHash,wallet,session,nonce],record)}});
 }
 if(mode==='take-transport'){
  Object.assign(verifier,{prepare_wallet_take:()=>JSON.stringify({body}),sign_wallet_take:()=>{calls.signed++;throw Error('history must not sign');},create_browser_taker_intent:()=>'{"model_intent":true}',validate_browser_taker_intent:raw=>raw,check_browser_taker_intent_current:raw=>raw,seal_browser_order_message:()=>{throw Error('history must not seal');},validate_browser_negotiation_attempt:raw=>raw});
  const record={status:'signed',session_id:session,profiles_json:'{}',asset_limits_json:JSON.stringify({base_chain_profile:pins.purity_profile,quote_chain_profile:pins.bitcoin_profile}),order_json:JSON.stringify(event),controls_json:'[]',draft_json:'{}',prepared_json:JSON.stringify({body}),take_json:JSON.stringify({...event,event_id:takeId}),intent_json:'{"model_intent":true}',created_at_utc:'100',funds_authorized:false};
  rows.push({key:'take/'+wallet+'/'+session,value:{format:'purity-local-wallet-take-v1',wallet_id:wallet,session_id:session,...await seal(unlock,['Purity/LocalWalletTake/v1',rootHash,wallet,session],record)}});
  rows.push({key:'take-transport/'+wallet+'/'+session+'/'+nonce,value:{format:'invalid-model-envelope'}});
 }
 const unknown=unknownKind+'/'+wallet+'/'+session+'/opaque';rows.push({key:unknown,value:{opaque:'retained'}});mutateRows?.(rows);rows.sort((a,b)=>a.key<b.key?-1:1);
 const envelope={format:'purity-local-wallet-recovery-archive-v1',wallet_id:wallet,...pins,...await seal(backup,['Purity/LocalWalletRecoveryArchive/v1',wallet,pins.bitcoin_profile,pins.purity_profile],{format:'purity-local-wallet-recovery-archive-body-v1',root,session_rows:rows,sdk_rows:[]})},archive=canonicalize(envelope),source={format:'purity-local-wallet-recovery-quarantine-v1',id:await hash(archive),archive},state={source:structuredClone(source),reads:0,closed:0};
 const db={transaction(store,mode){assert.equal(store,'archives');assert.ok(mode===undefined||mode==='readonly');state.reads++;const tx={objectStore:()=>({get(){const q={};queueMicrotask(()=>{q.result=structuredClone(state.source);tx.oncomplete?.();});return q;}})};return tx;},close(){state.closed++;}};
 const reader=new Archive(db,structuredClone(source),backup,unlock,pins,verifier.derive_browser_wallet_public);
 return {reader,state,verifier,calls,unknown,archive};
}

test('archive market history keeps unknown rows, readonly source and every permission false',async()=>{
 const f=await fixture(),old=globalThis.indexedDB;let reads=0;globalThis.indexedDB={open(){reads++;throw Error('live sessions database forbidden');}};
 try{const r=await f.reader.reviewMarketHistory(session,f.verifier);assert.equal(r.format,'purity-local-wallet-recovery-market-history-v1');assert.equal(r.market_history_authenticated,true);assert.deepEqual(r.unreviewed_rows,[f.unknown]);assert.equal(r.records_validated,false);assert.equal(r.source_latestness_verified,false);assert.equal(r.recovery_only,true);for(const name of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])assert.equal(r[name],false);assert.equal(reads,0);assert.equal(f.calls.signed,0);assert.equal(f.state.source.archive,f.archive);assert.ok(f.state.reads>=2);}finally{f.reader.close();globalThis.indexedDB=old;}
});

for(const mode of ['prepared','inbox','publication'])test(`archive market ${mode} consumes original immutable rows without a live session store`,async()=>{
 const f=await fixture(mode),old=globalThis.indexedDB;let reads=0;globalThis.indexedDB={open(){reads++;throw Error('live sessions database forbidden');}};
 try{const r=await f.reader.reviewMarketHistory(session,f.verifier);assert.equal(reads,0);assert.ok(f.calls.prepare>0);assert.equal(f.calls.signed,0);assert.ok(r.records.some(x=>x.kind==='order'));if(mode==='prepared')assert.ok(r.records.some(x=>x.kind==='order'&&x.unresolved===true));if(mode==='inbox'){assert.ok(f.calls.opened>0);assert.ok(r.records.some(x=>x.kind==='maker-inbox'));}if(mode==='publication')assert.ok(r.records.some(x=>x.kind==='publication'&&x.status==='started'&&x.unresolved===true));assert.deepEqual(r.unreviewed_rows,[f.unknown]);assert.equal(f.state.source.archive,f.archive);}finally{f.reader.close();globalThis.indexedDB=old;}
});

test('archive market captures evaluation UTC and rejects late source mutation',async()=>{
 const f=await fixture(),originalMethod=crypto.subtle.decrypt,original=originalMethod.bind(crypto.subtle),clock=Date.now;let once=false;Date.now=()=>200000;
 crypto.subtle.decrypt=async(...args)=>{if(!once){once=true;Date.now=()=>500000;}return original(...args);};
 try{const r=await f.reader.reviewMarketHistory(session,f.verifier);assert.equal(r.evaluated_at_utc,'200');}finally{crypto.subtle.decrypt=originalMethod;Date.now=clock;f.reader.close();}
 const g=await fixture();once=false;crypto.subtle.decrypt=async(...args)=>{if(!once){once=true;g.state.source={...g.state.source,archive:' '+g.state.source.archive};}return original(...args);};
 try{await assert.rejects(g.reader.reviewMarketHistory(session,g.verifier));}finally{crypto.subtle.decrypt=originalMethod;g.reader.close();}
});

test('closed or cancelled archive market review cannot touch its source',async()=>{
 const f=await fixture(),stop=new AbortController();stop.abort();await assert.rejects(f.reader.reviewMarketHistory(session,f.verifier,{signal:stop.signal}));assert.equal(f.state.reads,0);f.reader.close();await assert.rejects(f.reader.reviewMarketHistory(session,f.verifier));assert.equal(f.state.reads,0);
});


test('archive TAKE transport rejects malformed original envelopes without consulting the live store',async()=>{
 const f=await fixture('take-transport'),old=globalThis.indexedDB;let reads=0;globalThis.indexedDB={open(){reads++;throw Error('live sessions database forbidden');}};
 try{await assert.rejects(f.reader.reviewMarketHistory(session,f.verifier),/Could not unlock the local wallet or the record has changed/);assert.equal(reads,0);assert.equal(f.state.source.archive,f.archive);}finally{f.reader.close();globalThis.indexedDB=old;}
});

test('unknown market families named like Object prototype members remain opaque',async()=>{
 const f=await fixture('empty','constructor');try{const r=await f.reader.reviewMarketHistory(session,f.verifier);assert.deepEqual(r.unreviewed_rows,[f.unknown]);assert.equal(r.records_validated,false);}finally{f.reader.close();}
});


test('known malformed keys and authenticated packets with changed inner ciphertext are rejected without modifying the archive',async()=>{
 for(const mutate of [rows=>{rows.find(r=>r.key.startsWith('publication/')).key='publication/'+wallet+'/'+session+'/not-hex';},rows=>{const r=rows.find(r=>r.key.startsWith('publication/')).value;r.ciphertext=(r.ciphertext.startsWith('00')?'01':'00')+r.ciphertext.slice(2); }]){
  const f=await fixture('publication','future-market',mutate);try{await assert.rejects(f.reader.reviewMarketHistory(session,f.verifier));assert.equal(f.state.source.archive,f.archive);assert.equal(f.calls.signed,0);}finally{f.reader.close();}
 }
});

test('archive evaluation time cannot be renewed by a later clock change to accept future original records',async()=>{
 const f=await fixture('prepared'),original=crypto.subtle.decrypt,clock=Date.now;Date.now=()=>50000;let first=true;crypto.subtle.decrypt=async(...args)=>{if(first){first=false;Date.now=()=>500000;}return original.apply(crypto.subtle,args);};
 try{await assert.rejects(f.reader.reviewMarketHistory(session,f.verifier));assert.equal(f.state.source.archive,f.archive);assert.equal(f.calls.signed,0);}finally{crypto.subtle.decrypt=original;Date.now=clock;f.reader.close();}
});

test('archive captures the original verifier and cancellation signal before decrypting',async()=>{
 const f=await fixture('prepared'),original=crypto.subtle.decrypt;let first=true,changedCalls=0;crypto.subtle.decrypt=async(...args)=>{if(first){first=false;f.verifier.prepare_wallet_maker_order=()=>{changedCalls++;throw Error('replaced verifier');};}return original.apply(crypto.subtle,args);};
 try{assert.equal((await f.reader.reviewMarketHistory(session,f.verifier)).market_history_authenticated,true);assert.ok(f.calls.prepare>0);assert.equal(changedCalls,0);}finally{crypto.subtle.decrypt=original;f.reader.close();}
 const g=await fixture(),stop=new AbortController(),options={signal:stop.signal};first=true;crypto.subtle.decrypt=async(...args)=>{if(first){first=false;options.signal=new AbortController().signal;stop.abort();}return original.apply(crypto.subtle,args);};
 try{await assert.rejects(g.reader.reviewMarketHistory(session,g.verifier,options));assert.equal(g.state.source.archive,g.archive);}finally{crypto.subtle.decrypt=original;g.reader.close();}
});

test('market review exposes no decrypted material or opaque unknown values',async()=>{
 const f=await fixture('inbox');try{const text=JSON.stringify(await f.reader.reviewMarketHistory(session,f.verifier));for(const value of ['seed_hex','identity_key_hex','encryption_key_hex','secret_hex','intent_json','opaque','retained'])assert.equal(text.includes('"'+value+'"'),false);}finally{f.reader.close();}
});

test('archive readonly history reports partition their exact immutable selected record domains',async()=>{
 for(const mode of ['empty','prepared']){const f=await fixture(mode);try{for(const method of ['reviewMarketHistory','reviewWalletHistory','reviewTerminalHistory']){const r=await f.reader[method](session,f.verifier),scope=[wallet+'/'+session,...(mode==='prepared'?['order/'+wallet+'/'+session]:[]),f.unknown].sort();assert.deepEqual(r.scoped_rows,scope);assert.ok(Array.isArray(r.reviewed_rows));assert.deepEqual([...r.reviewed_rows,...r.unreviewed_rows].sort(),scope);assert.equal(new Set([...r.reviewed_rows,...r.unreviewed_rows]).size,scope.length);assert.ok(r.reviewed_rows.includes(wallet+'/'+session));assert.ok(r.unreviewed_rows.includes(f.unknown));for(const key of ['records_validated','source_latestness_verified','funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])assert.equal(r[key],false);}}finally{f.reader.close();}}
});

test('readonly coverage does not silently claim another session or opaque row as reviewed',async()=>{
 const other='future-market/'+wallet+'/'+'8'.repeat(64)+'/opaque',f=await fixture('prepared','future-market',rows=>rows.push({key:other,value:{opaque:'other-session'}}));try{for(const method of ['reviewMarketHistory','reviewWalletHistory','reviewTerminalHistory']){const r=await f.reader[method](session,f.verifier);assert.equal(r.scoped_rows.includes(other),false);assert.equal(r.reviewed_rows.includes(f.unknown),false);assert.equal(r.unreviewed_rows.includes(f.unknown),true);}}finally{f.reader.close();}
});

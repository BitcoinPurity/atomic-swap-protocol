import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalJson} from '../../web/dist/canonical.js';
import {validateWalletControlRecoveryRecord} from '../../web/dist/wallet-control-recovery.js';

const wallet='11'.repeat(32),session='22'.repeat(32),binding='33'.repeat(32),nonce='44'.repeat(32),context='55'.repeat(32);
const body={kind:'browser-recovery-authorization-v1',nonce,review:{journal_revision:'7',writer_epoch:'4'},origin:{format:'purity-browser-recovery-origin-v1',source_revision:'6',source_epoch:'3',state_digest:'66'.repeat(32)},keys:{identity_pubkey:'77'.repeat(32),first_pubkey:'02'+'88'.repeat(32),second_pubkey:'03'+'99'.repeat(32)},deadlines_utc:{first_funding_utc:'90',latest_reveal_utc:'95'},reviewed_at_utc:'100',expires_at_utc:'130',new_trades_allowed:false};
// These public placeholders exercise storage structure, not Native proof validity.
const proof={identity_signature:'public-identity-proof',first_signature:'public-first-proof',second_signature:'public-second-proof'};
const intent={format:'purity-local-wallet-control-recovery-v1',wallet_id:wallet,session_id:session,binding_id:binding,nonce,context,status:'intent',body_json:canonicalJson(body),created_at_utc:'101',signed_at_utc:null,proof_json:null,record_json:null,sdk_revision:null,completed_at_utc:null};
const signed={...intent,status:'signed',signed_at_utc:'102',proof_json:canonicalJson(proof)};
const committing={...signed,status:'commit-intent',record_json:canonicalJson({body,context,key_proof:proof})};
const committed={...committing,status:'committed',sdk_revision:'8',completed_at_utc:'103'};
const validate=value=>validateWalletControlRecoveryRecord(value,wallet,session,binding);

test('owned control recovery distinguishes all four durable stages without granting permissions',()=>{
 for(const value of [intent,signed,committing,committed]){
  assert.deepEqual(validate(value),value);
  for(const name of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])assert.throws(()=>validate({...value,[name]:true}));
 }
});

test('owned control recovery refuses another wallet session binding nonce or context route',()=>{
 for(const key of ['wallet_id','session_id','binding_id'])assert.throws(()=>validate({...intent,[key]:'aa'.repeat(32)}));
 for(const key of ['wallet_id','session_id','binding_id','nonce','context'])for(const value of ['aa'.repeat(31),'AA'.repeat(32),1,null])assert.throws(()=>validate({...intent,[key]:value}));
 assert.throws(()=>validate({...intent,nonce:'aa'.repeat(32)}));
 assert.throws(()=>validate({...committing,context:'aa'.repeat(32)}));
});

test('owned control recovery rejects unknown or missing record fields and states',()=>{
 for(const value of [null,[],{},'intent',{...intent,status:'done'},{...intent,status:'commit'},{...intent,extra:true},{...intent,format:'purity-local-wallet-recovery-commit-v1'}])assert.throws(()=>validate(value));
 const missing={...intent};delete missing.record_json;assert.throws(()=>validate(missing));
});

test('owned control recovery creation and signing stay inside the original nonrenewing window',()=>{
 for(const created_at_utc of ['99','130','013','18446744073709551616',101])assert.throws(()=>validate({...intent,created_at_utc}));
 for(const signed_at_utc of ['100','130','0102',102])assert.throws(()=>validate({...signed,signed_at_utc}));
 for(const changed of [{expires_at_utc:'100'},{expires_at_utc:'131'},{reviewed_at_utc:'0100'}])assert.throws(()=>validate({...intent,body_json:canonicalJson({...body,...changed})}));
 assert.equal(validate({...signed,signed_at_utc:'101'}).status,'signed');
});

test('owned control recovery intent cannot invent a signed proof or completed SDK checkpoint',()=>{
 for(const changed of [{signed_at_utc:'102'},{proof_json:canonicalJson(proof)},{record_json:committing.record_json},{sdk_revision:'8'},{completed_at_utc:'103'}])assert.throws(()=>validate({...intent,...changed}));
 for(const changed of [{signed_at_utc:null},{proof_json:null},{record_json:committing.record_json},{sdk_revision:'8'},{completed_at_utc:'103'}])assert.throws(()=>validate({...signed,...changed}));
});

test('owned control recovery stored proof must contain exactly the three public branches',()=>{
 for(const proof_json of ['{}','[]',canonicalJson({...proof,seed_hex:'not-allowed'}),canonicalJson({...proof,first_signature:''}),canonicalJson({...proof,second_signature:null})])assert.throws(()=>validate({...signed,proof_json}));
});

test('owned control recovery commit intent binds the exact original body context and proof',()=>{
 for(const record of [{body:{...body,nonce:wallet},context,key_proof:proof},{body,context:wallet,key_proof:proof},{body,context,key_proof:{...proof,first_signature:'different'}},{body,context,key_proof:proof,extra:true}])assert.throws(()=>validate({...committing,record_json:canonicalJson(record)}));
 assert.throws(()=>validate({...committing,record_json:null}));
 for(const changed of [{sdk_revision:'8'},{completed_at_utc:'103'}])assert.throws(()=>validate({...committing,...changed}));
});

test('owned control recovery completion requires the precise SDK successor and cannot predate signing',()=>{
 for(const sdk_revision of [null,'7','9','08','18446744073709551616',8])assert.throws(()=>validate({...committed,sdk_revision}));
 for(const completed_at_utc of [null,'101','0103',103])assert.throws(()=>validate({...committed,completed_at_utc}));
 assert.equal(validate({...committed,completed_at_utc:'200'}).completed_at_utc,'200');
 const changedBody={...body,review:{...body.review,journal_revision:'18446744073709551615'}};
 assert.throws(()=>validate({...committed,body_json:canonicalJson(changedBody),record_json:canonicalJson({body:changedBody,context,key_proof:proof}),sdk_revision:'18446744073709551616'}));
});

test('owned control recovery canonical JSON rejects duplicate keys whitespace and ambiguous encodings',()=>{
 assert.throws(()=>validate({...intent,body_json:' '+intent.body_json}));
 assert.throws(()=>validate({...intent,body_json:intent.body_json.replace('"nonce":','"nonce":"'+nonce+'","nonce":')}));
 assert.throws(()=>validate({...signed,proof_json:JSON.stringify(proof)}));
 assert.throws(()=>validate({...committing,record_json:' '+committing.record_json}));
 for(const body_json of ['null','[]','"body"','{'])assert.throws(()=>validate({...intent,body_json}));
});

test('owned control recovery does not turn a watch-resume or new-trade body into funded control authority',()=>{
 for(const changed of [{kind:'browser-watch-resume-authorization-v1'},{new_trades_allowed:true},{nonce:context}])assert.throws(()=>validate({...intent,body_json:canonicalJson({...body,...changed})}));
});

test('owned control recovery validation leaves frozen source and failed predecessors unchanged',()=>{
 const frozen=Object.freeze({...committed}),before=canonicalJson(frozen);validate(frozen);assert.equal(canonicalJson(frozen),before);
 const rejected=Object.freeze({...committed,sdk_revision:'9'}),bad=canonicalJson(rejected);assert.throws(()=>validate(rejected));assert.equal(canonicalJson(rejected),bad);
});

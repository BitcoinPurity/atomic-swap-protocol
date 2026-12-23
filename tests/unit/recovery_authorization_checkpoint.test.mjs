import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateCheckpointEdge,validateWriterRaceEdge} from '../regtest/verify_recovery_authorization_checkpoint.mjs';
const codes={before_prepare:81,after_prepare:83,after_state_commit:82,after_finish:84,before_decision:91,after_decision:92};
function row(phase) {
 const committed=['after_state_commit','after_finish'].includes(phase);
 const before={writer_epoch:7,pending:null,actual_digest:'11'.repeat(32),current_digest:'11'.repeat(32),trades:[{id:'trade',revision:5,sealed_digest:'33'.repeat(32)}],outbox:[]};
 const crashed=structuredClone(before);
 if(committed){crashed.actual_digest='22'.repeat(32);crashed.trades[0].revision++;crashed.trades[0].sealed_digest='44'.repeat(32);}
 if(['after_prepare','after_state_commit'].includes(phase))crashed.pending=['11'.repeat(32),'22'.repeat(32)];
 if(phase==='after_finish')crashed.current_digest=crashed.actual_digest;
 return {phase,exit_code:codes[phase],packet:{phase,trade_id:'trade'},before_disk:before,crashed_disk:crashed};
}
test('six authorization checkpoint edges distinguish committed and ambiguous states',()=>{
 for(const phase of Object.keys(codes))assert.equal(validateCheckpointEdge(row(phase),'trade'),['after_state_commit','after_finish'].includes(phase));
});
test('checkpoint metadata cannot disguise a missing commit or wrong digest edge',()=>{
 for(const phase of Object.keys(codes)) {
  for(const mutate of [r=>r.exit_code=0,r=>r.crashed_disk.writer_epoch++,r=>r.crashed_disk.trades[0].revision+=2,r=>r.packet.phase='wrong',r=>r.crashed_disk.current_digest='ff'.repeat(32)]) {
   const bad=row(phase);mutate(bad);assert.throws(()=>validateCheckpointEdge(bad,'trade'));
  }
 }
});

test('stale writer rejection preserves the winning store exactly',()=>{
 const disk=epoch=>({writer_epoch:epoch,pending:null,actual_digest:'aa',current_digest:'aa',trades:[]});
 for(const approved of [false,true]) {
  const r={approved,copied_disk:disk(5),stale:{reviewed_disk:disk(6)},winner:{reviewed_disk:disk(7)},winner_disk:disk(7),rejected_disk:disk(7),fresh:approved?null:{reviewed_disk:disk(8)},final_disk:disk(approved?7:8)};
  validateWriterRaceEdge(r);
  for(const mutate of [r=>r.rejected_disk.writer_epoch++,r=>r.winner.reviewed_disk.writer_epoch++,r=>r.final_disk.pending=['aa','bb']]) {
   const bad=structuredClone(r);mutate(bad);assert.throws(()=>validateWriterRaceEdge(bad));
  }
 }
});

test('import checkpoint edges reject false commits and cross-package scopes',async()=>{
 const {validateImportEdge}=await import('../regtest/verify_recovery_import_checkpoint.mjs');
 const {createHash}=await import('node:crypto');
 const empty=createHash('sha256').update(JSON.stringify([1,[],[]])).digest('hex');
 const trade='11'.repeat(32),packageHash='22'.repeat(32),next='44'.repeat(32);
 for(const phase of ['before_prepare','after_prepare','after_state_commit','after_finish']) {
  const committed=['after_state_commit','after_finish'].includes(phase);
  const row={phase,packet:{phase,trade_id:trade,package_sha256:packageHash},
   faulted:{exit_code:codes[phase]},crashed_disk:{writer_epoch:1,
    actual_digest:committed?next:empty,current_digest:phase==='after_finish'?next:empty,
    pending:['after_prepare','after_state_commit'].includes(phase)?[empty,next]:null,
    trades:committed?[{id:trade,revision:1,sealed_digest:'33'.repeat(32)}]:[],outbox:[]}};
  assert.equal(validateImportEdge(row,trade,packageHash),committed);
  for(const change of [r=>r.faulted.exit_code=0,r=>r.packet.package_sha256='ff'.repeat(32),
    r=>r.crashed_disk.writer_epoch++,r=>r.crashed_disk.trades.push({id:'other',revision:1,sealed_digest:'aa'}),
    r=>r.crashed_disk.outbox.push({id:'send'}),r=>r.crashed_disk.current_digest='ff'.repeat(32)]) {
   const bad=structuredClone(row);change(bad);assert.throws(()=>validateImportEdge(bad,trade,packageHash));
  }
 }
});

test('initialization edges require private empty files and the exact first CAS',async()=>{
 const {validateInitializationEdge}=await import('../regtest/verify_recovery_initialization_checkpoint.mjs');
 const {createHash}=await import('node:crypto');
 const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
 const trade='11'.repeat(32),packageHash='22'.repeat(32);
 const journal={kind:'journal',mode:384,epoch:1,guard:'external-checkpoint-v1',trades:0,outbox:0,
   key_check_sha256:'33'.repeat(32),tables:['journal_guard','journal_meta','outbox','trades','writer_fence']};
 const checkpoint={kind:'checkpoint',mode:384,current:null,pending:null,tables:['checkpoint','takeover_pending']};
 const empty={kind:'empty_file',mode:384,size:0,sha256:createHash('sha256').update('').digest('hex')};
 const points=['before_checkpoint_open','after_checkpoint_file_create','after_checkpoint_open','after_journal_file_create','before_initial_cas','after_initial_cas','after_guard_create'];
 for(const [i,phase] of points.entries()) {
  const guarded=i>=5;
  const row={phase,packet:{phase,trade_id:trade,package_sha256:packageHash},faulted:{exit_code:101+i},
   crashed_disk:{journal_path:i<3?null:i===3?empty:journal,
     checkpoint_path:i===0?null:i===1?empty:{...checkpoint,current:guarded?hash([1,[],[]]):null}}};
  assert.equal(validateInitializationEdge(row,trade,packageHash),guarded);
  const changes=[r=>r.faulted.exit_code=0,r=>r.packet.package_sha256='ff'.repeat(32),
   r=>r.crashed_disk.journal_path={...journal,trades:1}];
  if(i>0)changes.push(r=>r.crashed_disk.checkpoint_path.mode=420);
  if(i>=2)changes.push(r=>r.crashed_disk.checkpoint_path.current=guarded?null:'ff'.repeat(32));
  for(const change of changes){const bad=structuredClone(row);change(bad);assert.throws(()=>validateInitializationEdge(bad,trade,packageHash));}
 }
});

test('writer-only checkpoint edges preserve all trade and outbox rows',async()=>{
 const {validateWriterTakeoverEdge}=await import('../regtest/verify_recovery_writer_checkpoint.mjs');
 const trade='11'.repeat(32),before={writer_epoch:7,pending:null,actual_digest:'22'.repeat(32),current_digest:'22'.repeat(32),
   trades:[{id:trade,revision:4,sealed_digest:'33'.repeat(32)}],outbox:[]},next='44'.repeat(32);
 for(const phase of ['before_prepare','after_prepare','after_state_commit','after_finish']) {
  const committed=['after_state_commit','after_finish'].includes(phase),s=structuredClone(before);
  if(committed){s.writer_epoch++;s.actual_digest=next;}
  if(phase==='after_finish')s.current_digest=next;
  if(['after_prepare','after_state_commit'].includes(phase))s.pending=[before.current_digest,next];
  const row={phase,packet:{phase,trade_id:trade,checkpoint_digest:before.current_digest},copied_disk:before,
    expected_next_digest:next,faulted:{exit_code:codes[phase]},crashed_disk:s};
  assert.equal(validateWriterTakeoverEdge(row,trade),committed);
  for(const change of [r=>r.crashed_disk.writer_epoch++,r=>r.crashed_disk.trades[0].revision++,
    r=>r.crashed_disk.outbox.push({id:'send'}),r=>r.packet.checkpoint_digest=next,
    r=>r.faulted.exit_code=0,r=>r.crashed_disk.pending=['aa','bb']]) {
   const bad=structuredClone(row);change(bad);assert.throws(()=>validateWriterTakeoverEdge(bad,trade));
  }
 }
});


test('concurrent writer evidence distinguishes waiting from completed checkpoint takeover',async()=>{
 const {validateWriterRaceBoundary}=await import('../regtest/verify_recovery_writer_race.mjs');
 const trade='11'.repeat(32),b={writer_epoch:7,pending:null,actual_digest:'22'.repeat(32),current_digest:'22'.repeat(32),trades:[{id:trade,revision:4,sealed_digest:'33'.repeat(32)}],outbox:[]},next='44'.repeat(32);
 for(const phase of ['before_prepare','after_prepare','after_state_commit','after_finish']) {
  const committed=['after_state_commit','after_finish'].includes(phase),paused=structuredClone(b);
  if(committed){paused.writer_epoch++;paused.actual_digest=next;}
  if(phase==='after_finish')paused.current_digest=next;
  if(['after_prepare','after_state_commit'].includes(phase))paused.pending=[b.current_digest,next];
  const finalDigest=committed?'55'.repeat(32):next;
  const finished={...structuredClone(b),writer_epoch:b.writer_epoch+Number(committed)+1,actual_digest:finalDigest,current_digest:finalDigest};
  const packet={operation:'writer_takeover',phase,trade_id:trade,checkpoint_digest:b.current_digest,fault_id:'66'.repeat(32)};
  const row={phase,packet,copied_disk:b,expected_next_digest:next,paused_disk:paused,
   first:{exit_code:codes[phase]},probe:{trade_id:trade,checkpoint_digest:paused.current_digest,pending_checkpoint:paused.pending},
   first_pid:123,second_pid:456,first_alive_at_probe:true,second_alive_at_probe:true,
   second_completed_before_release:phase==='after_finish',held_ms:150,held_disk:phase==='after_finish'?finished:paused,
   observer_disk:finished,continuation:structuredClone(packet)};
  assert.equal(validateWriterRaceBoundary(row,trade),committed);
  for(const change of [r=>r.second_completed_before_release=!r.second_completed_before_release,
   r=>r.held_disk.writer_epoch++,r=>r.probe.pending_checkpoint=['aa','bb'],r=>r.first_alive_at_probe=false,
   r=>r.first_pid=r.second_pid,r=>r.continuation.fault_id='ff'.repeat(32),r=>r.observer_disk.trades[0].revision++]) {
   const bad=structuredClone(row);change(bad);assert.throws(()=>validateWriterRaceBoundary(bad,trade));
  }
 }
});

test('funding fence takeover preserves sealed rows and separates RPC receipt from forwarding',async()=>{
 const {validateFundingFenceEdge}=await import('../regtest/verify_funding_writer_race.mjs');
 const b={writer_epoch:8,pending:null,actual_digest:'11'.repeat(32),current_digest:'11'.repeat(32),trades:[{id:'22'.repeat(32),revision:6,sealed_digest:'33'.repeat(32)}],outbox:[{id:'funding',sent:0}]};
 for(const boundary of ['before_request','accepted_response']) {
  const next={...structuredClone(b),writer_epoch:9,actual_digest:'44'.repeat(32),current_digest:'44'.repeat(32)};
  const g={boundary,held_disk:b,waiting_disk:structuredClone(b),observer_disk:next,
   probe:{trade_id:'22'.repeat(32),checkpoint_digest:b.current_digest,pending_checkpoint:null},
   first_pid:123,inspector_pid:456,first_alive_while_waiting:true,inspector_alive_while_waiting:true,
   held_ms:150,received_before_kill:1,forwarded_before_kill:Number(boundary==='accepted_response'),
   received_after_recovery:boundary==='before_request'?2:1,forwarded_after_recovery:1,first_exit_code:-9,
   mempool_while_held:boundary==='before_request'?[]:['55'.repeat(32)]};
  validateFundingFenceEdge(g,'22'.repeat(32),'55'.repeat(32));
  for(const mutate of [x=>x.waiting_disk.writer_epoch++,x=>x.observer_disk.outbox[0].sent=1,
   x=>x.forwarded_before_kill=2,x=>x.received_after_recovery++,x=>x.first_exit_code=0,x=>x.inspector_alive_while_waiting=false]) {
   const bad=structuredClone(g);mutate(bad);assert.throws(()=>validateFundingFenceEdge(bad,'22'.repeat(32),'55'.repeat(32)));
  }
 }
});

test('regtest header proof accepts exactly the height 101 anchor and rejects missing headers',async()=>{
 const {headers}=await import('../regtest/verify_ancestor_inputs.mjs');
 const {createHash}=await import('node:crypto');
 const sha=b=>createHash('sha256').update(b).digest(),id=b=>Buffer.from(sha(sha(b))).reverse().toString('hex');
 const raw=[],times=[];let previous='00'.repeat(32);
 for(let height=0;height<=101;height++) {
  const h=Buffer.alloc(80);h.writeUInt32LE(1,0);Buffer.from(previous,'hex').reverse().copy(h,4);
  h.writeUInt32LE(1700000000+height,68);h.writeUInt32LE(0x207fffff,72);
  for(let nonce=0;;nonce++){h.writeUInt32LE(nonce,76);if(BigInt('0x'+id(h))<=(0x7fffffn<<232n))break;}
  previous=id(h);raw.push(h.toString('hex'));times.push(h.readUInt32LE(68));
 }
 const p={headers:raw,tip:{blocks:101,chain:'regtest',bestblockhash:previous,chainwork:(204n).toString(16),mediantime:times.slice(-11).sort((a,b)=>a-b)[5]}};
 assert.equal(headers(p).length,102);
 for(const change of [q=>q.headers.pop(),q=>q.tip.blocks++,q=>q.headers[100]='00'.repeat(80),q=>q.tip.chainwork='ff']) {
  const bad=structuredClone(p);change(bad);assert.throws(()=>headers(bad));
 }
});

test('funding observation changes require active-chain inclusion and monotone cursors',async()=>{
 const {validateFundingObservations}=await import('../regtest/verify_funding_writer_race.mjs');
 const paths={purity:['aa','bb','cc'],bitcoin:['dd','ee']},terms={first:{amount:'100'},second:{amount:'2'}};
 const p={first_chain:'purity',funding_leg:'first',observed_start_utc:1000,observed_end_utc:1020,agreement_id:'agreement'};
 const funding={first:{txid:'tx',block_hash:'cc',height:2}},cursor=(height,hash,at)=>({next_height:String(height+1),tip_height:String(height),tip_hash:hash,observed_at_utc:String(at)});
 const prior={watch_cursors:{first:cursor(1,'bb',1000),second:cursor(1,'ee',1000)},watch_hits:[]};
 const state={watch_cursors:{first:cursor(2,'cc',1010),second:cursor(1,'ee',1010)},
  watch_hits:[{leg:'first',outpoint:'tx:0',block_hash:'cc',height:'2',value_sat:'100'}],
  htlc_funding_history:{first:[{outpoint:'tx:0',block_hash:'cc',height:'2'}]},
  funding_confirmation:{agreement_id:'agreement',txid:'tx',block_hash:'cc',tip_hash:'cc',tip_height:'2',confirmations:'1'}};
 validateFundingObservations(state,prior,p,paths,funding,terms);
 for(const change of [s=>s.watch_cursors.first.tip_hash='ff',s=>s.watch_cursors.first.next_height='2',
  s=>s.watch_cursors.first.observed_at_utc='999',s=>s.watch_hits=[],s=>s.watch_hits[0].value_sat='101',
  s=>s.htlc_funding_history.first[0].block_hash='ff',s=>s.funding_confirmation.confirmations='2',
  s=>s.funding_confirmation.agreement_id='other',s=>s.htlc_funding_history.second=[{outpoint:'other:0',block_hash:'ee',height:'1'}],
  s=>s.secret_scan_cursor={agreement_id:'wrong'}]) {
  const bad=structuredClone(state);change(bad);assert.throws(()=>validateFundingObservations(bad,prior,p,paths,funding,terms));
 }
});

test('live funding writer takeover requires release without killing and stale-writer failure',async()=>{
 const {validateFundingFenceEdge}=await import('../regtest/verify_funding_writer_race.mjs');
 const b={writer_epoch:8,pending:null,actual_digest:'11'.repeat(32),current_digest:'11'.repeat(32),trades:[{id:'22'.repeat(32),revision:6,sealed_digest:'33'.repeat(32)}],outbox:[{id:'funding',sent:0}]};
 for(const boundary of ['before_request','accepted_response']) {
  const g={takeover_path:'release',boundary,held_disk:b,waiting_disk:structuredClone(b),
   observer_disk:{...structuredClone(b),writer_epoch:9,actual_digest:'44'.repeat(32),current_digest:'44'.repeat(32)},
   probe:{trade_id:'22'.repeat(32),checkpoint_digest:b.current_digest,pending_checkpoint:null},first_pid:123,inspector_pid:456,
   first_alive_while_waiting:true,inspector_alive_while_waiting:true,held_ms:150,first_exit_code:1,
   released_while_old_agent_alive:true,test_killed_old_agent:false,old_failure_line:'first redeem replacement cycle failed',
   received_before_kill:1,forwarded_before_kill:Number(boundary==='accepted_response'),
   received_after_recovery:boundary==='before_request'?2:1,forwarded_after_recovery:1,
   mempool_while_held:boundary==='before_request'?[]:['55'.repeat(32)]};
  validateFundingFenceEdge(g,'22'.repeat(32),'55'.repeat(32));
  for(const change of [x=>x.first_exit_code=-9,x=>x.test_killed_old_agent=true,x=>x.released_while_old_agent_alive=false,
   x=>x.takeover_path='unknown',x=>x.observer_disk.trades[0].revision++,x=>x.old_failure_line='unrelated error']) {
   const bad=structuredClone(g);change(bad);assert.throws(()=>validateFundingFenceEdge(bad,'22'.repeat(32),'55'.repeat(32)));
  }
 }
});


test('export publication boundaries preserve source rows and never publish an incomplete file',async()=>{
 const {validateExportBoundary}=await import('../regtest/verify_recovery_export_boundaries.mjs');
 const trade='11'.repeat(32),b={writer_epoch:4,current_digest:'aa'.repeat(32),actual_digest:'aa'.repeat(32),pending:null,trades:[{id:trade,revision:7,sealed_digest:'bb'.repeat(32)}],outbox:[{id:'cancel',sent:0}]};
 for(const [phase,code] of Object.entries({after_temp_create:91,after_write:92,after_file_sync:93,after_publish:94,after_directory_sync:95})) {
  const published=['after_publish','after_directory_sync'].includes(phase),empty=phase==='after_temp_create';
  const c={...structuredClone(b),writer_epoch:5,current_digest:'cc'.repeat(32),actual_digest:'cc'.repeat(32)};
  const file={name:published?'package.json':'.purity-recovery-test',mode:384,size:empty?0:100,sha256:empty?'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855':'dd'.repeat(32)};
  const r={phase,packet:{phase,trade_id:trade,checkpoint_digest:b.current_digest},copied_disk:structuredClone(b),crashed_disk:c,
   faulted:{exit_code:code,records:[{fixture_export_exit:{phase}}],stderr:'',children_reaped:true},files:[file],published};
  assert.equal(validateExportBoundary(r,trade),published);
  for(const change of [q=>q.faulted.exit_code=0,q=>q.faulted.records=[],q=>q.published=!published,
   q=>q.crashed_disk.writer_epoch++,q=>q.crashed_disk.trades[0].revision++,q=>q.crashed_disk.outbox.pop(),
   q=>q.crashed_disk.pending=['x','y'],q=>q.files[0].mode=420,q=>q.files[0].size=empty?1:0,
   q=>q.files[0].name=published?'.purity-recovery-test':'package.json',q=>q.packet.checkpoint_digest='ff'.repeat(32)]) {
    const bad=structuredClone(r);change(bad);assert.throws(()=>validateExportBoundary(bad,trade));
  }
 }
});


test('CPFP fence requires the unchanged parent in both network windows',async()=>{
 const {validateFundingFenceEdge}=await import('../regtest/verify_funding_writer_race.mjs');
 const trade='22'.repeat(32),child='55'.repeat(32),parent='66'.repeat(32);
 const b={writer_epoch:8,pending:null,actual_digest:'11'.repeat(32),current_digest:'11'.repeat(32),trades:[{id:trade,revision:6,sealed_digest:'33'.repeat(32)}],outbox:[{id:'cpfp',sent:0}]};
 for(const boundary of ['before_request','accepted_response']) {
  const g={boundary,held_disk:b,waiting_disk:structuredClone(b),observer_disk:{...structuredClone(b),writer_epoch:9,actual_digest:'44'.repeat(32),current_digest:'44'.repeat(32)},
   probe:{trade_id:trade,checkpoint_digest:b.current_digest,pending_checkpoint:null},first_pid:123,inspector_pid:456,
   first_alive_while_waiting:true,inspector_alive_while_waiting:true,held_ms:150,
   received_before_kill:1,forwarded_before_kill:Number(boundary==='accepted_response'),received_after_recovery:boundary==='before_request'?2:1,forwarded_after_recovery:1,first_exit_code:-9,
   mempool_while_held:boundary==='before_request'?[parent]:[child,parent]};
  validateFundingFenceEdge(g,trade,child,[parent]);
  for(const change of [v=>v.mempool_while_held=[],v=>v.mempool_while_held=[child],v=>v.mempool_while_held.push('77'.repeat(32)),v=>v.observer_disk.outbox[0].sent=1]) {
   const bad=structuredClone(g);change(bad);assert.throws(()=>validateFundingFenceEdge(bad,trade,child,[parent]));
  }
 }
});


test('CPFP writer evidence preserves the candidate and permits only exact confirmation metadata',async()=>{
 const {validateCpfpFenceState}=await import('../regtest/verify_cpfp_writer_race.mjs');
 const id='55'.repeat(32),parent='66'.repeat(32),hash='77'.repeat(32);
 const p={funding_txid:parent,cpfp_txid:id,confirmed_child:{hex:'abcd',blockhash:hash},funding_raw:'aabb'};
 const state={frozen_funding:{raw_hex:'aabb',txid:parent},funding_released:true,
  funding_cpfp_attempts:[{txid:id,raw_hex:'abcd',fee_sat:'3000',change_vout:'1',min_fee_increment_sat:'500'}],local_note:'unchanged'};
 const held={state,actions:[{id:'cpfp:'+id,sent:0,payload:{type:'BROADCAST_CPFP',txid:id,raw_hex:'abcd'}}]};
 for(const confirmed of [false,true]) {
  const view=structuredClone(held);if(confirmed)view.state.funding_cpfp_confirmed_blocks={[id]:hash};
  validateCpfpFenceState(view,held,p,confirmed);
  for(const mutate of [v=>v.state.funding_cpfp_attempts[0].fee_sat='1',v=>v.actions[0].payload.raw_hex='00',
   v=>v.state.recovery_only=true,v=>v.state.secret_exposure_possible=true,v=>v.state.local_note='changed',
   v=>v.state.funding_cpfp_confirmed_blocks={[id]:'88'.repeat(32)}]) {
   const bad=structuredClone(view);mutate(bad);assert.throws(()=>validateCpfpFenceState(bad,held,p,confirmed));
  }
 }
});


test('refund writer evidence binds the candidate, strict MTP and exact confirmation block',async()=>{
 const {validateRefundFenceState}=await import('../regtest/verify_refund_writer_race.mjs');
 const txid='55'.repeat(32),parent='66'.repeat(32),hash='77'.repeat(32);
 const p={leg:'first',funding_txid:parent,funding_raw:'aabb',refund_txid:txid,
  confirmed_transaction:{hex:'abcd',blockhash:hash,confirmations:1},dispatch_tip:{mediantime:1700000001},
  chain:'purity',chains:{purity:{tip:{blocks:114,bestblockhash:hash}}}};
 const term={refund_locktime:'1700000000'};
 const held={state:{frozen_funding:{txid:parent,raw_hex:'aabb'},funding_released:true,
  refund_attempts:[{txid,raw_hex:'abcd',fee_sat:'300',leg:'first',outpoint:parent+':0',previous_txid:null}],local_note:'unchanged'},
  actions:[{id:'refund:'+txid,sent:0,payload:{type:'BROADCAST_REFUND',txid,raw_hex:'abcd'}}]};
 for(const confirmed of [false,true]) {
  const view=structuredClone(held);if(confirmed){
   view.state.refund_confirmed_blocks={[txid]:hash};
   view.state.htlc_spend_history={first:[{outpoint:parent+':0',txid,block_hash:hash,refund:true}]};
   view.state.settlement_spend_tip_anchor={first:{outpoint:parent+':0',txid,block_hash:hash,tip_hash:hash,tip_height:'114',spend_height:'114'}};
  }
  validateRefundFenceState(view,held,p,term,'300',confirmed);
  for(const change of [v=>v.state.refund_attempts[0].fee_sat='1',v=>v.actions[0].payload.raw_hex='00',v=>v.state.recovery_only=true,
   v=>v.state.secret_exposure_possible=true,v=>v.state.local_note='changed',v=>v.state.refund_confirmed_blocks={[txid]:'88'.repeat(32)}]) {
   const bad=structuredClone(view);change(bad);assert.throws(()=>validateRefundFenceState(bad,held,p,term,'300',confirmed));
  }
  if(confirmed)for(const change of [v=>v.state.htlc_spend_history.first[0].refund=false,v=>v.state.settlement_spend_tip_anchor.first.spend_height='113']) {
   const bad=structuredClone(view);change(bad);assert.throws(()=>validateRefundFenceState(bad,held,p,term,'300',true));
  }
  const equal=structuredClone(p);equal.dispatch_tip.mediantime=1700000000;
  assert.throws(()=>validateRefundFenceState(view,held,equal,term,'300',confirmed));
 }
});


test('cancel fence requires exact conflicting replacement in both network windows',async()=>{
 const {validateFundingFenceEdge}=await import('../regtest/verify_funding_writer_race.mjs');
 const trade='22'.repeat(32),cancel='55'.repeat(32),funding='66'.repeat(32);
 const b={writer_epoch:8,pending:null,actual_digest:'11'.repeat(32),current_digest:'11'.repeat(32),trades:[{id:trade,revision:6,sealed_digest:'33'.repeat(32)}],outbox:[{id:'cancel',sent:0}]};
 for(const boundary of ['before_request','accepted_response']) {
  const g={boundary,held_disk:b,waiting_disk:structuredClone(b),observer_disk:{...structuredClone(b),writer_epoch:9,actual_digest:'44'.repeat(32),current_digest:'44'.repeat(32)},
   probe:{trade_id:trade,checkpoint_digest:b.current_digest,pending_checkpoint:null},first_pid:123,inspector_pid:456,
   first_alive_while_waiting:true,inspector_alive_while_waiting:true,held_ms:150,
   received_before_kill:1,forwarded_before_kill:Number(boundary==='accepted_response'),received_after_recovery:boundary==='before_request'?2:1,forwarded_after_recovery:1,first_exit_code:-9,
   mempool_while_held:boundary==='before_request'?[funding]:[cancel]};
  validateFundingFenceEdge(g,trade,cancel,[],funding);
  for(const pool of [[],[funding,cancel],['77'.repeat(32)]]) {
   const bad=structuredClone(g);bad.mempool_while_held=pool;assert.throws(()=>validateFundingFenceEdge(bad,trade,cancel,[],funding));
  }
 }
});

test('cancel writer evidence preserves termination, original funding and pending candidate',async()=>{
 const {validateCancelFenceState}=await import('../regtest/verify_cancel_writer_race.mjs');
 const cancel='55'.repeat(32),funding='66'.repeat(32),hash='77'.repeat(32),agreement='88'.repeat(32);
 const abort={event_id:'99'.repeat(32),created_at:'100'};
 const p={funding_txid:funding,funding_raw:'aabb',cancel_txid:cancel,confirmed_transaction:{hex:'abcd',blockhash:hash},abort};
 const held={state:{frozen_funding:{txid:funding,raw_hex:'aabb'},funding_released:true,funding_cancel_requested:true,local_abort_event:abort,local_abort_event_id:abort.event_id,
  funding_cancel_record:{agreement_id:agreement,funding_txid:funding,requested_at_utc:'100',cutoff_utc:'200',abort_event_id:abort.event_id},
  funding_cancel:{agreement_id:agreement,original_txid:funding,txid:cancel,raw_hex:'abcd',fee_sat:'2000',max_fee_sat:'10000',min_fee_increment_sat:'1000'},local_note:'unchanged'},
  actions:[{id:'cancel:'+cancel,sent:0,payload:{type:'BROADCAST_CANCEL',txid:cancel,raw_hex:'abcd'}}]};
 for(const confirmed of [false,true]) {
  const view=structuredClone(held);if(confirmed)view.state.funding_cancel_confirmed_blocks={[cancel]:hash};
  validateCancelFenceState(view,held,p,agreement,'200',confirmed);
  for(const change of [v=>v.state.funding_cancel.fee_sat='1',v=>v.state.funding_cancel_requested=false,v=>v.actions[0].payload.raw_hex='00',
   v=>v.state.frozen_funding.txid=cancel,v=>v.state.recovery_only=true,v=>v.state.secret_exposure_possible=true,v=>v.state.local_note='changed',
   v=>v.actions[0].payload.type='BROADCAST_FUNDING_CANCEL',v=>v.state.funding_cancel_record.abort_event_id='aa'.repeat(32),v=>v.state.funding_cancel_confirmed_blocks={[cancel]:'bb'.repeat(32)}]) {
   const bad=structuredClone(view);change(bad);assert.throws(()=>validateCancelFenceState(bad,held,p,agreement,'200',confirmed));
  }
 }
});


test('reveal writer preserves exposure and candidate with append-only reviews and publication',async()=>{
 const {validateRevealFenceState}=await import('../regtest/verify_reveal_writer_race.mjs');
 const txid='55'.repeat(32),funding='66'.repeat(32),agreement='77'.repeat(32),block='88'.repeat(32);
 const p={redeem_txid:txid,funding_txids:{first:'44'.repeat(32),second:funding},confirmed_transaction:{hex:'abcd',blockhash:block,confirmations:1},
  chains:{bitcoin:{tip:{bestblockhash:block,blocks:103,mediantime:100,chainwork:'d0'}}},second_chain:'bitcoin',observed_start_utc:100,observed_end_utc:120};
 const terms={secret_hash:'aa'.repeat(32),second:{chain_profile:'bb'.repeat(32)}};
 const review={version:'1',agreement_id:agreement,action_id:'second-redeem:'+txid,evaluated_at_utc:'101',risk_evidence:{}};
 const held={state:{secret_exposure_possible:true,secret_hex:'cc'.repeat(32),exposure_record:{agreement_id:agreement,redeem_txid:txid,secret_hash:terms.secret_hash,risk_evidence:{}},
  queued_second_redeem:{agreement_id:agreement,second_outpoint:funding+':0',txid,raw_hex:'abcd'},reveal_dispatch_reviews:[review],local_note:'unchanged'},
  actions:[{id:'second-redeem:'+txid,sent:0,payload:{type:'BROADCAST_SECOND_REDEEM',txid,raw_hex:'abcd'}}]};
 for(const stage of ['held','recovered','confirmed']){
  const view=structuredClone(held);
  if(stage!=='held')view.state.second_redeem_publication={version:'1',source:'mempool',agreement_id:agreement,txid,second_outpoint:funding+':0',chain_profile:terms.second.chain_profile,tip_hash:'99'.repeat(32),tip_height:'102',tip_mtp:'90',tip_chainwork:'ce',observed_at_utc:'110'};
  if(stage==='confirmed'){
   view.state.second_redeem_confirmation={agreement_id:agreement,txid,block_hash:block,tip_hash:block,tip_height:'103',confirmations:'1'};
   view.state.htlc_spend_history={second:[{outpoint:funding+':0',txid,block_hash:block,refund:false}]};
   view.state.settlement_spend_tip_anchor={second:{outpoint:funding+':0',txid,block_hash:block,tip_hash:block,tip_height:'103',spend_height:'103'}};
  }
  const paths={bitcoin:Array.from({length:104},(_,h)=>h===103?block:'99'.repeat(32))};
  validateRevealFenceState(view,held,p,agreement,terms,stage,paths);
  for(const change of [v=>v.state.secret_exposure_possible=false,v=>v.state.exposure_record.redeem_txid='00'.repeat(32),v=>v.state.recovery_only=true,
   v=>v.state.queued_second_redeem.raw_hex='00',v=>v.actions[0].payload.raw_hex='00',v=>v.state.reveal_dispatch_reviews[0].action_id='wrong',v=>v.state.local_note='changed']){
   const bad=structuredClone(view);change(bad);assert.throws(()=>validateRevealFenceState(bad,held,p,agreement,terms,stage,paths));
  }
  if(stage!=='held')for(const change of [v=>v.state.second_redeem_publication.source='confirmed',v=>v.state.second_redeem_publication.second_outpoint='00:0',v=>v.state.second_redeem_publication.tip_height='104']){
   const bad=structuredClone(view);change(bad);assert.throws(()=>validateRevealFenceState(bad,held,p,agreement,terms,stage,paths));
  }
  if(stage==='confirmed'){const bad=structuredClone(view);bad.state.second_redeem_confirmation.block_hash='00'.repeat(32);assert.throws(()=>validateRevealFenceState(bad,held,p,agreement,terms,stage,paths));}
 }
});

test('reveal review binds both chain tips, outpoints, time and boolean capabilities',async()=>{
 const {validateRevealReviews}=await import('../regtest/verify_reveal_writer_race.mjs');
 const agreement='aa'.repeat(32),txid='bb'.repeat(32),risks={min_confirmations:1,min_chainwork_delta:2,mtp_advance:0,mtp_lag:0,confirmation_budget:1,observation_budget:1,reorg_margin:1,fee_bump_margin:1,max_age:30,require_mempool:true,require_replacement:true};
 const terms={deadlines:{latest_reveal_utc:'200'},risk:{clock_uncertainty_seconds:'2',chains:[]}},p={redeem_txid:txid,observed_start_utc:90,observed_end_utc:110,funding_txids:{},chain_snapshots:{},dispatch_policy:{reveal:{first:risks,second:risks,latest_reveal:200,max_clock_uncertainty:2}}};
 const evidence={policy:p.dispatch_policy.reveal,utc_lower:100,utc_upper:101};
 for(const [i,leg] of ['first','second'].entries()){
  terms[leg]={chain_profile:(i?'22':'11').repeat(32),refund_locktime:i?'5000':'10000'};
  terms.risk.chains.push({chain_profile:terms[leg].chain_profile,...Object.fromEntries(Object.entries(risks).filter(([k])=>!['max_age','require_mempool','require_replacement'].includes(k)).map(([k,v])=>[k+(['min_confirmations','min_chainwork_delta'].includes(k)?'':'_seconds'),String(v)]))});
  p.funding_txids[leg]=(i?'66':'55').repeat(32);const tip=(i?'44':'33').repeat(32);
  p.chain_snapshots[leg]={tip:{bestblockhash:tip,mediantime:50},funding:{confirmations:1}};
  evidence[leg]={profile:[...Buffer.from(terms[leg].chain_profile,'hex')],tip:[...Buffer.from(tip,'hex')],funding_txid:[...Buffer.from(p.funding_txids[leg],'hex').reverse()],funding_vout:0,mtp:50,confirmations:1,refund_locktime:Number(terms[leg].refund_locktime),chainwork_delta:2,observed_utc:100,unspent:true,mempool:true,replacement_reliable:true,fee_reserve_sufficient:true};
  evidence[leg+'_tip']=evidence[leg].tip;
 }
 p.reveal_dispatch_reviews=[{version:'1',agreement_id:agreement,action_id:'second-redeem:'+txid,evaluated_at_utc:'100',risk_evidence:evidence}];
 validateRevealReviews(p,terms,agreement);
 for(const change of [e=>e.first.funding_vout=1,e=>e.second.tip[0]=0,e=>e.utc_upper=200,e=>e.first.mempool=false,e=>e.first.unspent='true',e=>e.second.chainwork_delta=0,e=>e.second.observed_utc=1]){
  const bad=structuredClone(p);change(bad.reveal_dispatch_reviews[0].risk_evidence);assert.throws(()=>validateRevealReviews(bad,terms,agreement));
 }
});


test('participant writer preserves observed secret source, exact pending redeem and confirmation history',async()=>{
 const {validateParticipantFenceState}=await import('../regtest/verify_participant_writer_race.mjs');
 const {createHash}=await import('node:crypto');
 const txid='55'.repeat(32),first='66'.repeat(32),second='77'.repeat(32),source='88'.repeat(32),agreement='99'.repeat(32),block='aa'.repeat(32);
 const secret='bb'.repeat(32),secretHash=createHash('sha256').update(Buffer.from(secret,'hex')).digest('hex');
 const p={redeem_txid:txid,funding_txids:{first,second},funding_raw:{second:'cdef'},source_txid:source,first_chain:'purity',second_chain:'bitcoin',
  confirmed_transaction:{hex:'abcd',blockhash:block,confirmations:1},chains:{purity:{tip:{bestblockhash:block,blocks:103}},bitcoin:{tip:{bestblockhash:'cc'.repeat(32)}}}};
 const terms={secret_hash:secretHash};
 const held={state:{frozen_funding:{txid:second,raw_hex:'cdef'},funding_released:true,
  observed_secret:{agreement_id:agreement,second_outpoint:second+':0',spending_txid:source,secret_hex:secret,secret_hash:secretHash,observed_tip:'cc'.repeat(32),location:'mempool'},
  queued_first_redeem:{agreement_id:agreement,first_outpoint:first+':0',source_txid:source,txid,raw_hex:'abcd'},local_note:'unchanged'},
  actions:[{id:'redeem:'+txid,sent:0,payload:{type:'BROADCAST_REDEEM',txid,raw_hex:'abcd'}}]};
 for(const confirmed of [false,true]){
  const view=structuredClone(held);
  if(confirmed){
   view.state.first_redeem_confirmation={agreement_id:agreement,txid,block_hash:block,tip_hash:block,tip_height:'103',confirmations:'1'};
   view.state.htlc_spend_history={first:[{outpoint:first+':0',txid,block_hash:block,refund:false}]};
   view.state.settlement_spend_tip_anchor={first:{outpoint:first+':0',txid,block_hash:block,tip_hash:block,tip_height:'103',spend_height:'103'}};
  }
  validateParticipantFenceState(view,held,p,agreement,terms,confirmed);
  const badHeld=structuredClone(held),badView=structuredClone(view);badHeld.state.frozen_funding.raw_hex='00';badView.state.frozen_funding.raw_hex='00';
  assert.throws(()=>validateParticipantFenceState(badView,badHeld,p,agreement,terms,confirmed));
  for(const change of [v=>v.state.observed_secret.secret_hex='00'.repeat(32),v=>v.state.observed_secret.spending_txid='00'.repeat(32),
   v=>v.state.observed_secret.second_outpoint=first+':0',v=>v.state.recovery_only=true,v=>v.state.queued_first_redeem.raw_hex='00',
   v=>v.actions[0].payload.type='BROADCAST_SECOND_REDEEM',v=>v.state.local_note='changed',v=>v.state.secret_exposure_possible=true,
   v=>v.state.frozen_funding.txid=first,v=>v.state.observed_secret_source_confirmation={txid:source}]){
   const bad=structuredClone(view);change(bad);assert.throws(()=>validateParticipantFenceState(bad,held,p,agreement,terms,confirmed));
  }
  if(confirmed){const bad=structuredClone(view);bad.state.first_redeem_confirmation.block_hash='00'.repeat(32);assert.throws(()=>validateParticipantFenceState(bad,held,p,agreement,terms,confirmed));}
 }
});

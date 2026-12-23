import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('both regtest funding fixtures dispatch from the journal through Electrum', () => {
  for (const leg of ['first', 'second']) {
    const source = readFileSync(`swap/runtime/examples/regtest_stage_${leg}_funding.rs`, 'utf8');
    const start = source.indexOf('\n    if matches!(operation, "dispatch" | "crash_after_broadcast")');
    const stage = source.indexOf('let funding: Transaction');
    assert.ok(start >= 0 && stage > start, `${leg} dispatch must use the journal before reading a stage candidate`);
    assert.doesNotMatch(source, /CoreBackend|rpc_url|cookie_path|raw_block|RegtestHeaderPath::verify\(/);
    assert.match(source, /observe_regtest_headers_at\(/);
    assert.match(source, /checked_coinbase_inputs\(/);
    const dispatch = source.slice(start, source.indexOf('return Ok(());', start));
    assert.match(dispatch, /dispatch_queued_regtest_funding_with_electrum\(/);
    assert.match(dispatch, /approved_txid.*review\.txid/);
    assert.match(dispatch, /approved_wtxid.*review\.wtxid/);
  }
  const runtime = readFileSync('swap/runtime/src/funding.rs', 'utf8');
  assert.doesNotMatch(runtime, /pub fn dispatch_queued_regtest_(first|second)_funding\b/);
});

test('regtest recovery isolation exercises the Electrum dispatchers without a node configuration', () => {
  const source = readFileSync('swap/runtime/examples/regtest_recovery_isolation.rs', 'utf8');
  assert.doesNotMatch(source, /CoreBackend|rpc_url|cookie_path/);
  assert.match(source, /dispatch_queued_regtest_first_redeem_with_electrum\(/);
});

test('original and replacement regtest redeem dispatches have no Core transaction polling or preflight', () => {
  const runtime = readFileSync('swap/runtime/src/funding.rs', 'utf8');
  assert.doesNotMatch(runtime, /\.(?:poll_transaction|test_mempool_accept)\(/);
  const source = readFileSync('swap/runtime/examples/regtest_observed_spend.rs', 'utf8');
  assert.doesNotMatch(source, /CoreBackend|rpc_url|cookie_path|raw_block|RegtestHeaderPath::verify\(/);
  assert.doesNotMatch(source, /\bdispatch_queued_regtest_(?:first|second)_redeem_with\(/);
  assert.match(source, /dispatch_queued_regtest_second_redeem_with_electrum\(/);
});

test('emergency first redeem records an Electrum attempt before disclosing the signed candidate', () => {
  const runtime = readFileSync('swap/runtime/src/emergency_first_redeem.rs', 'utf8');
  assert.doesNotMatch(runtime, /\bCoreBackend\b|\.test_mempool_accept\(|\.broadcast\(/);
  assert.match(runtime, /ElectrumAction::EmergencyFirstRedeem/);
  assert.match(runtime, /electrum_submission::submit\(/);
});

test('remaining native recovery fixtures source and submit transactions through Electrum', () => {
  for (const name of ['regtest_funding_cancel', 'regtest_emergency_first_redeem']) {
    const source = readFileSync(`swap/runtime/examples/${name}.rs`, 'utf8');
    assert.doesNotMatch(source, /CoreBackend|rpc_url|cookie_path|\.query\(|\.broadcast\(/);
    assert.match(source, /ElectrumBackend::from_runtime_profile\(/);
  }
  const cancel = readFileSync('swap/runtime/examples/regtest_funding_cancel.rs', 'utf8');
  assert.match(cancel, /observe_script_transaction\(/);
  assert.match(cancel, /broadcast_signed\(/);
  const recovery = readFileSync('swap/runtime/src/recovery_authorization.rs', 'utf8');
  assert.doesNotMatch(recovery, /\bCoreBackend\b/);
});

test('regtest event generator can sign current-time terms without changing frozen vectors', () => {
  const output = mkdtempSync(join(tmpdir(), 'purity-live-events-'));
  const frozen = readFileSync('test-vectors/events.json');
  const anchor = Math.floor(Date.now() / 1000) - 100;
  try {
    const generated = spawnSync(process.execPath, ['tools/generate_vectors.mjs'], {
      env: {
        ...process.env,
        PURITY_REGTEST_ANCHOR_UTC: String(anchor),
        PURITY_VECTOR_OUTPUT_DIR: output,
      },
      encoding: 'utf8',
    });
    assert.equal(generated.status, 0, generated.stderr);
    const events = JSON.parse(readFileSync(join(output, 'events.json')));
    assert.equal(events[0].event.created_at, String(anchor));
    assert.equal(events[0].event.expires_at, String(anchor + 300));
    assert.equal(events[2].event.payload.settlement.first.refund_locktime, String(anchor + 7200));
    assert.equal(events[2].event.payload.settlement.second.refund_locktime, String(anchor + 3600));
    assert.notEqual(events[2].event.event_id, JSON.parse(frozen)[2].event.event_id);
    assert.deepEqual(readFileSync('test-vectors/events.json'), frozen);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('regtest generator binds signed events to supplied runtime chain profiles', () => {
  const output = mkdtempSync(join(tmpdir(), 'purity-runtime-events-'));
  const profileDir = mkdtempSync(join(tmpdir(), 'purity-runtime-profiles-'));
  try {
    for (const chain of ['bitcoin', 'purity']) {
      writeFileSync(join(profileDir, `${chain}.json`), JSON.stringify({
        profile_version:'1',chain,network:'regtest',runtime_enabled:true,
        identity:{genesis_hash:'11'.repeat(32),anchor_height:'101',anchor_hash:'22'.repeat(32)},
        decimals:'8',max_money:'2100000000000000',
        capabilities:['bip113','bip34','cltv','p2wpkh','p2wsh','sha256'],
      }));
    }
    const generated = spawnSync(process.execPath, ['tools/generate_vectors.mjs'], {
      env: {
        ...process.env,
        PURITY_REGTEST_ANCHOR_UTC: String(Math.floor(Date.now() / 1000) - 100),
        PURITY_VECTOR_OUTPUT_DIR: output,
        PURITY_REGTEST_PROFILE_DIR: profileDir,
      },
      encoding: 'utf8',
    });
    assert.equal(generated.status, 0, generated.stderr);
    const context = JSON.parse(readFileSync(join(output, 'context.json')));
    const events = JSON.parse(readFileSync(join(output, 'events.json')));
    assert.equal(context.profiles.bitcoin.profile.network, 'regtest');
    assert.equal(context.profiles.purity.profile.network, 'regtest');
    assert.equal(events[0].event.payload.context.base_chain_profile, context.profiles.purity.id);
    assert.equal(events[0].event.payload.context.quote_chain_profile, context.profiles.bitcoin.id);
    assert.equal(events[2].event.payload.settlement.first.chain_profile, context.profiles.purity.id);
    assert.equal(events[0].event.network_context, context.network_context);
    for (const ready of events.slice(6, 8)) {
      for (const chain of ['bitcoin', 'purity']) {
        const profile = context.profiles[chain];
        const start = ready.event.payload.observation_start.find(s => s.chain_profile === profile.id);
        assert.equal(start.height, profile.profile.identity.anchor_height);
        assert.equal(start.block_hash, profile.profile.identity.anchor_hash);
      }
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
    rmSync(profileDir, { recursive: true, force: true });
  }
});

test('BUY fixtures exercise maker BTC funding in either swap role without rewriting frozen vectors', () => {
  const output = mkdtempSync(join(tmpdir(), 'purity-buy-events-'));
  const frozen = readFileSync('test-vectors/events.json');
  try {
    for (const reverse of ['0','1']) {
      const generated = spawnSync(process.execPath, ['tools/generate_vectors.mjs'], {
        env:{...process.env,PURITY_VECTOR_OUTPUT_DIR:output,PURITY_REGTEST_BUY_ORDER:'1',PURITY_REGTEST_REVERSE_LEGS:reverse},encoding:'utf8',
      });
      assert.equal(generated.status,0,generated.stderr);
      const events=JSON.parse(readFileSync(join(output,'events.json')));
      const context=JSON.parse(readFileSync(join(output,'context.json')));
      const terms=events[2].event.payload.settlement;
      assert.equal(events[0].event.payload.side,'BUY');
      assert.equal(terms.initiator_party,reverse==='1'?'taker':'maker');
      const owned=reverse==='1'?terms.second:terms.first;
      const peer=reverse==='1'?terms.first:terms.second;
      assert.equal(owned.chain_profile,context.profiles.bitcoin.id);
      assert.equal(owned.amount,'100000');
      assert.equal(peer.chain_profile,context.profiles.purity.id);
      assert.equal(peer.amount,'100000000');
      assert.ok(BigInt(terms.first.refund_locktime)>BigInt(terms.second.refund_locktime));
    }
    assert.deepEqual(readFileSync('test-vectors/events.json'),frozen);
  } finally { rmSync(output,{recursive:true,force:true}); }
});

test('separate READY fixture lifetime leaves signed funding cutoffs and order lifetime unchanged', () => {
  const output=mkdtempSync(join(tmpdir(),'purity-ready-lifetime-'));
  const frozen=readFileSync('test-vectors/events.json');
  try {
    const env={...process.env,PURITY_VECTOR_OUTPUT_DIR:output,PURITY_REGTEST_READY_TTL_SECONDS:'1200'};
    const generated=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env,encoding:'utf8'});
    assert.equal(generated.status,0,generated.stderr);
    const events=JSON.parse(readFileSync(join(output,'events.json')));
    const anchor=BigInt(events[0].event.created_at);
    for(const row of events.slice(6,8))assert.equal(BigInt(row.event.expires_at),anchor+1200n);
    assert.equal(BigInt(events[0].event.expires_at),anchor+300n);
    assert.equal(BigInt(events[2].event.payload.settlement.deadlines.first_funding_utc),anchor+400n);
    assert.equal(BigInt(events[2].event.payload.settlement.deadlines.second_funding_utc),anchor+800n);
    for(const ttl of ['0','3601','invalid']) {
      const invalid=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...env,PURITY_REGTEST_READY_TTL_SECONDS:ttl},encoding:'utf8'});
      assert.notEqual(invalid.status,0);
    }
    assert.deepEqual(readFileSync('test-vectors/events.json'),frozen);
  } finally {rmSync(output,{recursive:true,force:true});}
});

test('long inventory fixture order lifetime preserves settlement deadlines and frozen vectors', () => {
  const output=mkdtempSync(join(tmpdir(),'purity-order-lifetime-'));
  const frozen=readFileSync('test-vectors/events.json');
  try {
    const env={...process.env,PURITY_VECTOR_OUTPUT_DIR:output,PURITY_REGTEST_ORDER_TTL_SECONDS:'900'};
    const generated=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env,encoding:'utf8'});
    assert.equal(generated.status,0,generated.stderr);
    const events=JSON.parse(readFileSync(join(output,'events.json'))),anchor=BigInt(events[0].event.created_at);
    assert.equal(BigInt(events[0].event.expires_at),anchor+900n);
    assert.equal(BigInt(events[1].event.expires_at),anchor+300n);
    assert.equal(BigInt(events[6].event.expires_at),anchor+300n);
    assert.equal(BigInt(events[2].event.payload.settlement.deadlines.first_funding_utc),anchor+400n);
    assert.equal(BigInt(events[2].event.payload.settlement.deadlines.second_funding_utc),anchor+800n);
    for(const ttl of ['0','3601','invalid','0900']) {
      const invalid=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...env,PURITY_REGTEST_ORDER_TTL_SECONDS:ttl},encoding:'utf8'});
      assert.notEqual(invalid.status,0);
    }
    const denied={...env};delete denied.PURITY_VECTOR_OUTPUT_DIR;
    assert.notEqual(spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:denied}).status,0);
    assert.deepEqual(readFileSync('test-vectors/events.json'),frozen);
  } finally {rmSync(output,{recursive:true,force:true});}
});


test('isolated relay fixture namespaces bind distinct signed mailboxes without changing keys or frozen vectors', () => {
  const output=mkdtempSync(join(tmpdir(),'purity-mailbox-namespace-')),frozen=readFileSync('test-vectors/events.json');
  try {
    const env={...process.env,PURITY_VECTOR_OUTPUT_DIR:output};
    const rows=[];
    for(const namespace of ['', 'private-intake', 'watcher', 'private-intake']) {
      const result=spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:{...env,PURITY_REGTEST_MAILBOX_NAMESPACE:namespace},encoding:'utf8'});
      assert.equal(result.status,0,result.stderr);rows.push(JSON.parse(readFileSync(join(output,'events.json'))));
    }
    for(const index of [0,1]) {
      const contacts=rows.map(events=>events[index].event.payload.contact);
      assert.notEqual(contacts[0].recipient_mailbox,contacts[1].recipient_mailbox);
      assert.notEqual(contacts[1].recipient_mailbox,contacts[2].recipient_mailbox);
      assert.deepEqual(contacts[1],contacts[3]);
      for(const contact of contacts)assert.equal(contact.recipient_key_id,contacts[0].recipient_key_id);
    }
    assert.deepEqual(readFileSync('test-vectors/events.json'),frozen);
    const denied={...process.env,PURITY_REGTEST_MAILBOX_NAMESPACE:'private-intake'};delete denied.PURITY_VECTOR_OUTPUT_DIR;
    assert.notEqual(spawnSync(process.execPath,['tools/generate_vectors.mjs'],{env:denied,encoding:'utf8'}).status,0);
  }finally{rmSync(output,{recursive:true,force:true});}
});

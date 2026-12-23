import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {canonicalJson} from '../../web/dist/canonical.js';
import {assertSignetEvidenceChunk, packSignetEvidence, repackSignetEvidenceChunk, unpackSignetEvidence} from '../../web/dist/signet-compact-evidence.js';

const digest = text => createHash('sha256').update(text).digest('hex');
const proof = (height, chain = 'bitcoin') => ({
  header_hex: digest('header' + height + chain).repeat(2) + 'ab'.repeat(16),
  coinbase_hex: 'abcd'.repeat(128) + digest('coinbase' + height + chain),
  merkle_branch: Array.from({length: 7}, (_, depth) => digest(`merkle/${chain}/${height}/${depth}`)),
});
const block = height => ({height: String(height), block_hex: 'abcd'.repeat(64) + digest(String(height))});
function archive(length, width = 9, chain = 'bitcoin', first = 1) {
  const proofs = Array.from({length}, (_, index) => proof(first + index, chain));
  const proof_batches = [];
  for (let i = 0; i < length; i += width) proof_batches.push(canonicalJson(proofs.slice(i, i + width)));
  return canonicalJson({
    format: 'purity-signet-script-evidence-v1',
    header: {format: 'purity-signet-header-evidence-v1', chain, proof_batches},
    blocks: [block(327022), block(327023)],
  });
}
const loader = chunks => {
  const byId = new Map(chunks.map(({id, data}) => [id, data]));
  return async id => {
    if (!byId.has(id)) throw Error('missing test chunk');
    return byId.get(id);
  };
};

test('exactly reconstructs the v1 archive and deduplicates unchanged proof prefixes across batch boundaries', async () => {
  const before = archive(130, 5), after = archive(140, 13);
  const a = await packSignetEvidence(before), b = await packSignetEvidence(after);
  assert.equal(await unpackSignetEvidence(a.manifest, loader(a.chunks)), before);
  assert.equal(await unpackSignetEvidence(b.manifest, loader(b.chunks)), after);
  assert.deepEqual(a.manifest.proof_chunks.slice(0, 2), b.manifest.proof_chunks.slice(0, 2));
  assert.notEqual(a.manifest.proof_chunks[2], b.manifest.proof_chunks[2]);
  assert.deepEqual(a.manifest.block_chunks, b.manifest.block_chunks);
  const chainChanged = await packSignetEvidence(archive(140, 13, 'purity'));
  assert.notEqual(a.manifest.proof_chunks[0], chainChanged.manifest.proof_chunks[0]);
});

test('retains Electrum header data with exact round trips and deduplicates unchanged header pages', async () => {
  const make = count => canonicalJson({format:'purity-signet-script-evidence-v1',
    header:{format:'purity-signet-electrum-header-evidence-v1', headers_hex:Array.from({length:count},(_,i)=>proof(i).header_hex).join('')},
    blocks:[block(327022)]});
  const before = make(65), after = make(66);
  const a = await packSignetEvidence(before), b = await packSignetEvidence(after);
  assert.equal(a.manifest.proof_batches.length, 0);
  assert.equal(a.manifest.proof_chunks[0], b.manifest.proof_chunks[0]);
  assert.notEqual(a.manifest.proof_chunks[1], b.manifest.proof_chunks[1]);
  assert.equal(await unpackSignetEvidence(a.manifest, loader(a.chunks)), before);
  assert.equal(await unpackSignetEvidence(b.manifest, loader(b.chunks)), after);
});

test('rejects missing, malformed, substituted or oversized compressed evidence', async () => {
  const raw = archive(130), {manifest, chunks} = await packSignetEvidence(raw);
  const get = loader(chunks);
  const first = manifest.proof_chunks[0];
  await assert.rejects(unpackSignetEvidence(manifest, async id => id === first ? '' : get(id)));
  await assert.rejects(unpackSignetEvidence(manifest, async id => id === first ? 'A===' : get(id)));
  await assert.rejects(unpackSignetEvidence(manifest, loader(chunks.filter(chunk => chunk.id !== first))), /missing/);
  await assert.rejects(unpackSignetEvidence(manifest, async id => id === first ? get(manifest.proof_chunks[1]) : get(id)), /digest/);
  await assert.rejects(unpackSignetEvidence(manifest, async id => id === first ? 'AAAA'.repeat(2_100_000) : get(id)), /size/);
});

test('rejects inconsistent manifests before reading any chunk and validates canonical input records', async () => {
  const raw = archive(130), {manifest} = await packSignetEvidence(raw);
  const fail = async () => assert.fail('invalid manifest loaded a chunk');
  await assert.rejects(unpackSignetEvidence({...manifest, proof_batches: [130]}, fail), /batch/);
  await assert.rejects(unpackSignetEvidence({...manifest, proof_chunks: ['bad']}, fail), /chunk/);
  await assert.rejects(unpackSignetEvidence({...manifest, evidence_json: raw}, fail), /skeleton/);
  await assert.rejects(packSignetEvidence(' ' + raw), /canonical/);
  const invalid = JSON.parse(raw);
  invalid.header.proof_batches[0] = '[]';
  await assert.rejects(packSignetEvidence(canonicalJson(invalid)), /batch/);
});

test('validates prior chunks by decoded identity and enforces a streaming decompression bound', async () => {
  const {manifest, chunks} = await packSignetEvidence(archive(64));
  const row = chunks.find(({id}) => id === manifest.proof_chunks[0]);
  const alternative = gzipSync(canonicalJson(Array.from({length: 64}, (_, index) => proof(index + 1))));
  alternative[4] ^= 1; // Different gzip mtime with the same evidence bytes.
  await assertSignetEvidenceChunk(row.id, alternative.toString('base64'), 'proof');
  await assert.rejects(assertSignetEvidenceChunk(row.id, row.data, 'block'), /digest/);
  const bomb = new Blob(['a'.repeat(8_100_000)]).stream().pipeThrough(new CompressionStream('gzip'));
  const encoded = Buffer.from(await new Response(bomb).arrayBuffer()).toString('base64');
  await assert.rejects(assertSignetEvidenceChunk(manifest.block_chunks[0], encoded, 'block'), /decompression budget/);
});

test('shrinks existing binary and JSON chunks without changing their identities or replay bytes', async () => {
  const raw = archive(64);
  const {manifest, chunks} = await packSignetEvidence(raw);
  const [sourceBlock] = JSON.parse(raw).blocks;
  const height = Buffer.alloc(4);
  height.writeUInt32BE(Number(sourceBlock.height));
  const oldBinary = 'b:' + gzipSync(Buffer.concat([height, Buffer.from(sourceBlock.block_hex, 'hex')])).toString('base64');
  const oldProof = gzipSync(canonicalJson(Array.from({length: 64}, (_, index) => proof(index + 1)))).toString('base64');
  const [blockId] = manifest.block_chunks, [proofId] = manifest.proof_chunks;
  const block = await repackSignetEvidenceChunk(blockId, oldBinary, 'block');
  const proofData = await repackSignetEvidenceChunk(proofId, oldProof, 'proof');
  assert(block.length < oldBinary.length);
  assert(proofData.length < oldProof.length);
  assert.equal(await repackSignetEvidenceChunk(blockId, block, 'block'), block);
  const saved = new Map(chunks.map(({id, data}) => [id, data]));
  saved.set(blockId, block);
  saved.set(proofId, proofData);
  assert.equal(await unpackSignetEvidence(manifest, async id => saved.get(id)), raw);
  await assert.rejects(assertSignetEvidenceChunk(blockId, block + '"', 'block'), /encoding/);
});

test('fits two shared public-sized prefixes and successor captures within the portable journal budget', async () => {
  const lengths = {bitcoin: 4370, purity: 4159};
  const raw = {bitcoin: archive(lengths.bitcoin, 16), purity: archive(lengths.purity, 16, 'purity')};
  const limit = 8 * 1024 * 1024;
  assert(raw.bitcoin.length + raw.purity.length > limit);
  const packed = [];
  for (const chain of ['bitcoin', 'purity']) {
    packed.push(await packSignetEvidence(raw[chain]));
    packed.push(await packSignetEvidence(archive(lengths[chain] + 1, 16, chain)));
  }
  const compact = new Map(packed.flatMap(({chunks}) => chunks).map(row => [row.id, row]));
  const serialized = canonicalJson({manifests: packed.map(({manifest}) => manifest), chunks: [...compact.values()]});
  assert(serialized.length < limit);
  assert.equal(await unpackSignetEvidence(packed[0].manifest, loader([...compact.values()])), raw.bitcoin);
  assert.equal(await unpackSignetEvidence(packed[2].manifest, loader([...compact.values()])), raw.purity);
});

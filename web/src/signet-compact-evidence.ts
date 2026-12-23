import {canonicalJson} from "./canonical.js";

export type CompactSignetEvidenceManifest = Readonly<{
  evidence_json: string;
  proof_batches: readonly number[];
  proof_chunks: readonly string[];
  block_chunks: readonly string[];
}>;

type Chunk = Readonly<{id: string; data: string}>;
type ChunkKind = "proof" | "headers" | "block";
type GzipChunk = {compressed: Uint8Array<ArrayBuffer>; binary: boolean};
type CompactProof = {header_hex: string; coinbase_hex: string; merkle_branch: string[]};
type CompactBlock = {height: string; block_hex: string};
const proofWidth = 64;
const headerChunkSize = proofWidth * 160;
const maxProofs = 20_000;
const maxProofBytes = 24_000_000;
const maxBlockBytes = 8_000_100;
const maxEvidenceBytes = 64 * 1024 * 1024;
const maxEncodedBytes = 8 * 1024 * 1024;
const hex32 = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();
const binaryPrefix = "b:";
const base85JsonPrefix = "j85:", base85BinaryPrefix = "b85:";
const base85Alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#";
const base85Digits = new Int8Array(128).fill(-1);
for (let index = 0; index < base85Alphabet.length; index++) base85Digits[base85Alphabet.charCodeAt(index)] = index;
const hexByte = Array.from({length: 256}, (_, byte) => byte.toString(16).padStart(2, "0"));

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("invalid Signet compact evidence object");
  return value as Record<string, unknown>;
}

function canonicalObject(raw: unknown, maxSize: number): Record<string, unknown> {
  if (typeof raw !== "string" || raw.length > maxSize || encoder.encode(raw).length > maxSize)
    throw Error("invalid Signet compact evidence size");
  const value = record(JSON.parse(raw));
  if (canonicalJson(value) !== raw) throw Error("Signet compact evidence must be canonical");
  return value;
}

function checkedProofs(value: unknown, maxSize: number): CompactProof[] {
  if (!Array.isArray(value) || !value.length || value.length > maxSize) throw Error("invalid Signet compact proof batch");
  for (const item of value) {
    const proof = record(item);
    if (Object.keys(proof).sort().join() !== "coinbase_hex,header_hex,merkle_branch" ||
        typeof proof.header_hex !== "string" || !/^[0-9a-f]{160}$/.test(proof.header_hex) ||
        typeof proof.coinbase_hex !== "string" || !proof.coinbase_hex.length || proof.coinbase_hex.length > 8_000_000 ||
        proof.coinbase_hex.length % 2 !== 0 || /[^0-9a-f]/.test(proof.coinbase_hex) ||
        !Array.isArray(proof.merkle_branch) || proof.merkle_branch.length > 32 ||
        proof.merkle_branch.some(hash => typeof hash !== "string" || !hex32.test(hash)))
      throw Error("invalid Signet compact proof");
  }
  return value;
}

function checkedBlock(value: Record<string, unknown>): CompactBlock {
  if (Object.keys(value).sort().join() !== "block_hex,height" ||
      typeof value.height !== "string" || !/^[1-9][0-9]{0,9}$/.test(value.height) || Number(value.height) > 0xffffffff ||
      typeof value.block_hex !== "string" || !value.block_hex.length || value.block_hex.length > 8_000_000 ||
      value.block_hex.length % 2 !== 0 || /[^0-9a-f]/.test(value.block_hex))
    throw Error("invalid Signet compact block");
  return {height: value.height, block_hex: value.block_hex};
}

function base64(bytes: Uint8Array): string {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 12_288)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 12_288))));
  return chunks.join("");
}

function base85(bytes: Uint8Array): string {
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += 4) {
    let value = bytes[offset] * 0x1000000 + (bytes[offset + 1] ?? 0) * 0x10000 +
      (bytes[offset + 2] ?? 0) * 0x100 + (bytes[offset + 3] ?? 0);
    let group = "";
    for (let digit = 0; digit < 5; digit++) {
      group = base85Alphabet[value % 85] + group;
      value = Math.floor(value / 85);
    }
    parts.push(group.slice(0, Math.min(5, bytes.length - offset + 1)));
  }
  return parts.join("");
}

function decodeBase85(encoded: string): Uint8Array<ArrayBuffer> {
  const remainder = encoded.length % 5;
  const invalid = () => Error("invalid Signet compact chunk encoding");
  if (!encoded.length || remainder === 1) throw invalid();
  const bytes = new Uint8Array(Math.floor(encoded.length * 4 / 5));
  for (let offset = 0, cursor = 0; offset < encoded.length; offset += 5, cursor += 4) {
    const length = Math.min(5, encoded.length - offset);
    let value = 0;
    for (let index = 0; index < 5; index++) {
      const digit = index < length ? base85Digits[encoded.charCodeAt(offset + index)] : 84;
      if (!(digit >= 0)) throw invalid();
      value = value * 85 + digit;
    }
    if (length === 5 && value > 0xffffffff) throw invalid();
    value = Math.min(value, 0xffffffff);
    for (let index = 0; index < length - 1; index++) bytes[cursor + index] = value >>> (24 - 8 * index);
  }
  if (base85(bytes) !== encoded) throw invalid();
  return bytes;
}

function encodeGzip(compressed: Uint8Array, binary: boolean): string {
  const prefix = binary ? base85BinaryPrefix : base85JsonPrefix;
  const legacy = binary ? binaryPrefix : "";
  if (prefix.length + Math.ceil(compressed.length * 5 / 4) >= legacy.length + Math.ceil(compressed.length / 3) * 4)
    return legacy + base64(compressed);
  return prefix + base85(compressed);
}

async function chunkId(kind: ChunkKind, raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode("Purity/SignetCompactEvidence/v1\0" + kind + "\0" + raw));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function writeHex(out: Uint8Array, offset: number, hex: string): number {
  for (let index = 0; index < hex.length; index += 2) out[offset++] = parseInt(hex.slice(index, index + 2), 16);
  return offset;
}

function readHex(data: Uint8Array): string {
  let text = "";
  for (const byte of data) text += hexByte[byte];
  return text;
}

function checkedHeaders(value: unknown, limit: number): string {
  if (typeof value !== "string" || !value.length || value.length > limit || value.length % 160 !== 0 || /[^0-9a-f]/.test(value))
    throw Error("invalid Signet compact headers");
  return value;
}

function packBinary(kind: ChunkKind, raw: string): Uint8Array<ArrayBuffer> {
  if (kind === "headers") {
    const headers = checkedHeaders(raw, headerChunkSize), packed = new Uint8Array(headers.length / 2);
    writeHex(packed, 0, headers);
    return packed;
  }
  const value: unknown = JSON.parse(raw);
  if (kind === "block") {
    const block = checkedBlock(record(value)), packed = new Uint8Array(4 + block.block_hex.length / 2);
    new DataView(packed.buffer).setUint32(0, Number(block.height));
    writeHex(packed, 4, block.block_hex);
    return packed;
  }
  const proofs = checkedProofs(value, proofWidth);
  const bytes = proofs.reduce((size, proof) => size + 85 + proof.coinbase_hex.length / 2 + proof.merkle_branch.length * 32, 1);
  const packed = new Uint8Array(bytes), view = new DataView(packed.buffer);
  packed[0] = proofs.length;
  let cursor = 1;
  for (const proof of proofs) {
    cursor = writeHex(packed, cursor, proof.header_hex);
    view.setUint32(cursor, proof.coinbase_hex.length / 2);
    packed[cursor + 4] = proof.merkle_branch.length;
    cursor = writeHex(packed, cursor + 5, proof.coinbase_hex);
    for (const hash of proof.merkle_branch) cursor = writeHex(packed, cursor, hash);
  }
  return packed;
}

function unpackBinary(kind: ChunkKind, packed: Uint8Array, limit: number): string {
  if (kind === "headers") return checkedHeaders(readHex(packed), Math.min(limit, headerChunkSize));
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  if (kind === "block") {
    if (packed.length < 5 || packed.length > 4_000_004 || view.getUint32(0) === 0 || 2 * (packed.length - 4) > limit)
      throw Error("invalid Signet compact binary block");
    return canonicalJson({height: String(view.getUint32(0)), block_hex: readHex(packed.subarray(4))});
  }
  const count = packed[0], proofs: CompactProof[] = [];
  if (!(count >= 1 && count <= proofWidth)) throw Error("invalid Signet compact binary proof count");
  let cursor = 1, hexLength = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 85 > packed.length) throw Error("truncated Signet compact binary proof header");
    const coinbaseBytes = view.getUint32(cursor + 80), branches = packed[cursor + 84];
    const coinbaseStart = cursor + 85, branchStart = coinbaseStart + coinbaseBytes, end = branchStart + 32 * branches;
    hexLength += 2 * (80 + coinbaseBytes + 32 * branches);
    if (!coinbaseBytes || coinbaseBytes > 4_000_000 || branches > 32 || end > packed.length || hexLength > limit)
      throw Error("invalid Signet compact binary proof length");
    const merkle_branch = [];
    for (let start = branchStart; start < end; start += 32) merkle_branch.push(readHex(packed.subarray(start, start + 32)));
    proofs.push({header_hex: readHex(packed.subarray(cursor, cursor + 80)),
      coinbase_hex: readHex(packed.subarray(coinbaseStart, branchStart)), merkle_branch});
    cursor = end;
  }
  if (cursor !== packed.length) throw Error("trailing Signet compact binary proof bytes");
  return canonicalJson(proofs);
}

async function gzip(data: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(compressed: Uint8Array<ArrayBuffer>, limit: number): Promise<Uint8Array> {
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {value, done} = await stream.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error("Signet compact chunk exceeds decompression budget");
      parts.push(value);
    }
  } catch (error) {
    void stream.cancel().catch(() => {});
    throw error;
  } finally { stream.releaseLock(); }
  const raw = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { raw.set(part, offset); offset += part.length; }
  return raw;
}

function readGzip(data: string): GzipChunk {
  if (typeof data !== "string" || data.length > maxEncodedBytes) throw Error("invalid Signet compact chunk size or encoding");
  if (data.startsWith(base85BinaryPrefix) || data.startsWith(base85JsonPrefix))
    return {compressed: decodeBase85(data.slice(base85BinaryPrefix.length)), binary: data.startsWith(base85BinaryPrefix)};
  const binary = data.startsWith(binaryPrefix), encoded = binary ? data.slice(binaryPrefix.length) : data;
  if (!encoded.length || encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded))
    throw Error("invalid Signet compact chunk size or encoding");
  const compressed = Uint8Array.from(atob(encoded), byte => byte.charCodeAt(0));
  if (base64(compressed) !== encoded) throw Error("noncanonical Signet compact chunk encoding");
  return {compressed, binary};
}

async function decodedChunk(id: string, kind: ChunkKind, {compressed, binary}: GzipChunk, limit: number): Promise<string> {
  const expanded = await gunzip(compressed, limit);
  const raw = binary ? unpackBinary(kind, expanded, limit) : new TextDecoder("utf-8", {fatal: true}).decode(expanded);
  if (raw.length > limit) throw Error("Signet compact chunk exceeds decompression budget");
  if (await chunkId(kind, raw) !== id) throw Error("Signet compact chunk digest mismatch");
  return raw;
}

async function checkedChunk(id: string, encoding: GzipChunk, kind: ChunkKind): Promise<string> {
  if (!hex32.test(id) || (kind !== "proof" && kind !== "block" && kind !== "headers")) throw Error("invalid Signet compact chunk reference");
  const raw = await decodedChunk(id, kind, encoding, kind === "headers" ? headerChunkSize : kind === "proof" ? maxProofBytes : maxBlockBytes);
  if (kind === "headers") return checkedHeaders(raw, headerChunkSize);
  if (kind === "block") checkedBlock(canonicalObject(raw, maxBlockBytes));
  else if (canonicalJson(checkedProofs(JSON.parse(raw), proofWidth)) !== raw)
    throw Error("invalid Signet compact proof chunk");
  return raw;
}

export async function assertSignetEvidenceChunk(id: string, data: string, kind: ChunkKind): Promise<void> {
  await checkedChunk(id, readGzip(data), kind);
}

export async function repackSignetEvidenceChunk(id: string, data: string, kind: ChunkKind): Promise<string> {
  const encoding = readGzip(data);
  const raw = await checkedChunk(id, encoding, kind);
  let packed = encodeGzip(encoding.compressed, encoding.binary);
  if (!encoding.binary) {
    const binary = encodeGzip(await gzip(packBinary(kind, raw)), true);
    if (binary.length < packed.length) packed = binary;
  }
  if (packed.length >= data.length) return data;
  await checkedChunk(id, readGzip(packed), kind);
  return packed;
}

export async function packSignetEvidence(raw: string): Promise<{manifest: CompactSignetEvidenceManifest; chunks: readonly Chunk[]}> {
  const evidence = canonicalObject(raw, maxEvidenceBytes);
  const header = record(evidence.header);
  const electrum = header.format === "purity-signet-electrum-header-evidence-v1" || header.format === "purity-signet-electrum-window-evidence-v1";
  const indexed = evidence.format === "purity-signet-electrum-script-evidence-v1";
  if ((!electrum && (!Array.isArray(header.proof_batches) || !header.proof_batches.length || header.proof_batches.length > maxProofs)) ||
      (indexed ? !electrum || evidence.blocks !== undefined : !Array.isArray(evidence.blocks) || !evidence.blocks.length || evidence.blocks.length > maxProofs))
    throw Error("invalid Signet compact evidence proof or block count");
  const proofs: unknown[] = [], proof_batches: number[] = [];
  let proofBytes = 0;
  for (const batch of electrum ? [] : header.proof_batches as unknown[]) {
    if (typeof batch !== "string" || (proofBytes += batch.length) > maxProofBytes)
      throw Error("invalid Signet compact evidence proof budget");
    const rows = checkedProofs(JSON.parse(batch), 16);
    if (canonicalJson(rows) !== batch || proofs.length + rows.length > maxProofs)
      throw Error("invalid Signet compact evidence canonical proof batch");
    proofs.push(...rows);
    proof_batches.push(rows.length);
  }
  const chunks = new Map<string, Chunk>();
  const add = async (kind: ChunkKind, rawChunk: string) => {
    const id = await chunkId(kind, rawChunk);
    if (!chunks.has(id)) {
      const [jsonBytes, binaryBytes] = await Promise.all([gzip(rawChunk), gzip(packBinary(kind, rawChunk))]);
      const json = encodeGzip(jsonBytes, false), binary = encodeGzip(binaryBytes, true);
      const data = binary.length < json.length ? binary : json;
      if (data.length > maxEncodedBytes) throw Error("Signet compact chunk exceeds encoded size limit");
      chunks.set(id, {id, data});
    }
    return id;
  };
  const proof_chunks = [], block_chunks = [];
  if (electrum) {
    const headers = checkedHeaders(header.headers_hex, maxProofs * 160);
    for (let offset = 0; offset < headers.length; offset += headerChunkSize)
      proof_chunks.push(await add("headers", headers.slice(offset, offset + headerChunkSize)));
  } else {
    for (let offset = 0; offset < proofs.length; offset += proofWidth)
      proof_chunks.push(await add("proof", canonicalJson(proofs.slice(offset, offset + proofWidth))));
  }
  if (!indexed) for (const block of evidence.blocks as unknown[]) block_chunks.push(await add("block", canonicalJson(checkedBlock(record(block)))));
  const evidence_json = canonicalJson({...evidence, header: {...header, ...(electrum ? {headers_hex: ""} : {proof_batches: []})},
    ...(indexed ? {} : {blocks: []})});
  return {manifest: {evidence_json, proof_batches, proof_chunks, block_chunks}, chunks: [...chunks.values()]};
}

export async function unpackSignetEvidence(value: unknown, load: (id: string) => Promise<string>): Promise<string> {
  const manifest = record(value);
  if (Object.keys(manifest).sort().join() !== "block_chunks,evidence_json,proof_batches,proof_chunks")
    throw Error("invalid Signet compact evidence manifest");
  const evidence = canonicalObject(manifest.evidence_json, maxEvidenceBytes);
  const header = record(evidence.header);
  const electrum = header.format === "purity-signet-electrum-header-evidence-v1" || header.format === "purity-signet-electrum-window-evidence-v1";
  const indexed = evidence.format === "purity-signet-electrum-script-evidence-v1";
  if ((electrum ? header.headers_hex !== "" : !Array.isArray(header.proof_batches) || header.proof_batches.length) ||
      (indexed ? !electrum || evidence.blocks !== undefined : !Array.isArray(evidence.blocks) || evidence.blocks.length))
    throw Error("invalid Signet compact evidence skeleton");
  const {proof_batches, proof_chunks, block_chunks} = manifest;
  if (!Array.isArray(proof_batches) || (electrum ? proof_batches.length !== 0 : !proof_batches.length) || proof_batches.length > maxProofs ||
      proof_batches.some(count => !Number.isSafeInteger(count) || count < 1 || count > 16))
    throw Error("invalid Signet compact evidence proof batch");
  const count = proof_batches.reduce((sum, length) => sum + length, 0);
  if (count > maxProofs || !Array.isArray(proof_chunks) || (electrum ? proof_chunks.length < 1 || proof_chunks.length > Math.ceil(maxProofs / proofWidth)
      : proof_chunks.length !== Math.ceil(count / proofWidth)) ||
      !Array.isArray(block_chunks) || (indexed ? block_chunks.length !== 0 : !block_chunks.length) || block_chunks.length > maxProofs ||
      [...proof_chunks, ...block_chunks].some(id => typeof id !== "string" || !hex32.test(id)))
    throw Error("invalid Signet compact evidence chunk references");

  const proofs = [];
  let proofBytes = 0;
  if (electrum) {
    const pages = [];
    for (const [index, id] of proof_chunks.entries()) {
      const raw = checkedHeaders(await decodedChunk(id, "headers", readGzip(await load(id)), headerChunkSize), headerChunkSize);
      if (index + 1 < proof_chunks.length && raw.length !== headerChunkSize) throw Error("incomplete Signet compact header page");
      pages.push(raw);
    }
    header.headers_hex = checkedHeaders(pages.join(""), maxProofs * 160);
  } else for (const id of proof_chunks) {
    const raw = await decodedChunk(id, "proof", readGzip(await load(id)), maxProofBytes - proofBytes);
    proofBytes += raw.length;
    const rows = checkedProofs(JSON.parse(raw), proofWidth);
    if (canonicalJson(rows) !== raw || rows.length !== Math.min(proofWidth, count - proofs.length))
      throw Error("invalid Signet compact proof chunk");
    proofs.push(...rows);
  }
  let offset = 0, replayProofBytes = 0;
  for (const length of proof_batches) {
    const batch = canonicalJson(proofs.slice(offset, offset + length));
    if ((replayProofBytes += batch.length) > maxProofBytes) throw Error("invalid Signet compact evidence proof budget");
    (header.proof_batches as string[]).push(batch);
    offset += length;
  }
  let evidenceBytes = encoder.encode(canonicalJson(evidence)).length;
  for (const id of block_chunks) {
    const raw = await decodedChunk(id, "block", readGzip(await load(id)), Math.min(maxBlockBytes, maxEvidenceBytes - evidenceBytes));
    (evidence.blocks as unknown[]).push(checkedBlock(canonicalObject(raw, maxBlockBytes)));
    evidenceBytes += raw.length + 1;
    if (evidenceBytes > maxEvidenceBytes) throw Error("invalid Signet compact evidence size");
  }
  return canonicalJson(evidence);
}

import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const tool = fileURLToPath(new URL("../../tools/release_manifest.mjs", import.meta.url));
const revision = "a".repeat(40);

async function release(t) {
  const directory = await mkdtemp(join(tmpdir(), "purity-release-manifest-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const manifest = join(directory, "release.json");
  const signature = join(directory, "release.sig");
  const publicKeyPath = join(directory, "trusted.pem");
  const web = join(directory, "web.tar.gz");
  const native = join(directory, "macos-arm64.tar.gz");
  await writeFile(web, "sealed Web fixture");
  await writeFile(native, "sealed native fixture");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  await writeFile(publicKeyPath, publicKey.export({ type: "spki", format: "pem" }));
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  const created = run("create", manifest, revision, web, "b".repeat(40), native);
  assert.equal(created.status, 0, created.stderr);
  const bytes = await readFile(manifest);
  const signBytes = (payload) => writeFile(signature, sign(null, payload, privateKey));
  await signBytes(bytes);
  const verify = (...artifacts) => run("verify", manifest, signature, publicKeyPath, ...artifacts);
  return { directory, manifest, signature, publicKeyPath, web, native, run, bytes, signBytes, verify };
}

test("records source revisions deterministically and verifies either download", async (t) => {
  const { directory, run, bytes, web, native, verify } = await release(t);
  const reverse = join(directory, "reverse.json");
  const result = run("create", reverse, "b".repeat(40), native, revision, web);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await readFile(reverse), bytes);
  assert.deepEqual(JSON.parse(bytes).artifacts.map(({ name, source_commit }) => [name, source_commit]), [
    ["macos-arm64.tar.gz", "b".repeat(40)], ["web.tar.gz", revision],
  ]);
  for (const paths of [[web], [native], [native, web]]) {
    const checked = verify(...paths);
    assert.equal(checked.status, 0, checked.stderr);
  }
});

test("rejects changed archive bytes and unsigned archive names", async (t) => {
  const { directory, web, verify } = await release(t);
  const unsigned = join(directory, "unsigned.tar.gz");
  await writeFile(unsigned, await readFile(web));
  assert.match(verify(unsigned).stderr, /not in the signed manifest/);
  await writeFile(web, "sealed Web fixturE");
  const result = verify(web);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /size or SHA-256 mismatch/);
});

test("rejects a different trust key and any change to signed manifest bytes", async (t) => {
  const { manifest, publicKeyPath, verify, web, bytes } = await release(t);
  const trusted = await readFile(publicKeyPath);
  const wrong = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
  await writeFile(publicKeyPath, wrong);
  assert.match(verify(web).stderr, /signature verification failed/);
  await writeFile(publicKeyPath, trusted);
  await writeFile(manifest, Buffer.concat([bytes, Buffer.from(" ")]));
  assert.match(verify(web).stderr, /signature verification failed/);
});

test("rejects ambiguous signed JSON, malformed revisions and duplicate archive names", async (t) => {
  const { manifest, directory, run, bytes, signBytes, web, verify } = await release(t);
  const ambiguous = Buffer.from(bytes.toString().replace('"name": "web.tar.gz"', '"name": "other.tar.gz", "name": "web.tar.gz"'));
  await writeFile(manifest, ambiguous);
  await signBytes(ambiguous);
  assert.match(verify(web).stderr, /noncanonical release manifest/);
  const output = join(directory, "invalid.json");
  assert.match(run("create", output, "abc", web).stderr, /invalid source commit/);
  assert.match(run("create", output, revision, web, revision, web).stderr, /duplicate archive name/);
  await assert.rejects(readFile(output), { code: "ENOENT" });
});

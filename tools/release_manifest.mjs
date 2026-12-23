import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";

const format = "purity-atomic-swap-release-v1";

async function artifactDigest(path) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { bytes, sha256: hash.digest("hex") };
}

function encode(artifacts) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    throw new Error("release manifest requires at least one archive");
  }
  const entries = artifacts.map(({ name, source_commit, bytes, sha256 }) => {
    if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.tar\.gz$/.test(name)) {
      throw new Error("invalid archive name");
    }
    if (typeof source_commit !== "string" || !/^[a-f0-9]{40}$/.test(source_commit)) {
      throw new Error("invalid source commit");
    }
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error("invalid archive digest or size");
    }
    return { name, source_commit, bytes, sha256 };
  });
  if (new Set(entries.map(({ name }) => name)).size !== entries.length) {
    throw new Error("duplicate archive name");
  }
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
  return Buffer.from(JSON.stringify({ format, artifacts: entries }, null, 2) + "\n");
}

async function main([command, ...args]) {
  if (command === "create" && args.length >= 3 && args.length % 2 === 1) {
    const [output, ...sources] = args;
    const artifacts = [];
    for (let index = 0; index < sources.length; index += 2) {
      const [source_commit, path] = sources.slice(index, index + 2);
      artifacts.push({ name: basename(path), source_commit, ...await artifactDigest(path) });
    }
    await writeFile(output, encode(artifacts), { flag: "wx" });
    return;
  }
  if (command === "verify" && args.length >= 4) {
    const [manifestPath, signaturePath, trustedKeyPath, ...paths] = args;
    const [signed, signature, pem] = await Promise.all([
      readFile(manifestPath), readFile(signaturePath), readFile(trustedKeyPath, "utf8"),
    ]);
    if (!/^-----BEGIN PUBLIC KEY-----\r?\n/.test(pem)) {
      throw new Error("expected a trusted Ed25519 public PEM");
    }
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error("expected a trusted Ed25519 public PEM");
    }
    if (signature.length !== 64 || !verify(null, signed, key, signature)) {
      throw new Error("signature verification failed");
    }
    const manifest = JSON.parse(signed);
    if (manifest.format !== format || !signed.equals(encode(manifest.artifacts))) {
      throw new Error("noncanonical release manifest");
    }
    const archives = new Map(manifest.artifacts.map((entry) => [entry.name, entry]));
    for (const path of paths) {
      const name = basename(path);
      const entry = archives.get(name);
      if (!entry) {
        throw new Error(`${name} is not in the signed manifest`);
      }
      const actual = await artifactDigest(path);
      if (actual.bytes !== entry.bytes || actual.sha256 !== entry.sha256) {
        throw new Error(`${name} size or SHA-256 mismatch`);
      }
    }
    process.stdout.write(`Verified ${paths.length} archive(s) against the signed manifest.\n`);
    return;
  }
  throw new Error(
    "Usage: release_manifest.mjs create OUTPUT COMMIT ARCHIVE [COMMIT ARCHIVE ...]\n" +
    "       release_manifest.mjs verify MANIFEST SIGNATURE TRUSTED_PEM ARCHIVE [ARCHIVE ...]",
  );
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}

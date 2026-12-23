import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "purity-static-stage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of ["tools", "web/src/nested", "web/dist/nested", "web/wasm"]) {
    await mkdir(join(root, path), { recursive: true });
  }
  await copyFile(
    new URL("../../tools/stage_static_web.mjs", import.meta.url),
    join(root, "tools/stage_static_web.mjs"),
  );
  for (const path of [
    "LICENSE", "web/index.html", "web/trading.html", "web/style.css",
    "web/src/app.ts", "web/src/trading.ts", "web/src/nested/wallet.ts", "web/src/nested/types.d.ts",
    "web/dist/app.js", "web/dist/trading.js", "web/dist/nested/wallet.js", "web/dist/old.js",
    "web/wasm/purity_wasm.js", "web/wasm/purity_wasm_bg.wasm", "web/wasm/purity_wasm.d.ts",
    "web/local.settings",
  ]) {
    await writeFile(join(root, path), path);
  }
  const output = join(root, "output");
  const stage = () => spawnSync(process.execPath, ["tools/stage_static_web.mjs", output], {
    cwd: root, encoding: "utf8",
  });
  return { root, output, stage };
}

test("stages only the exact runtime files in their original relative layout", async (t) => {
  const { output, stage } = await fixture(t);
  const result = stage();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual((await readdir(output)).sort(), [
    ".nojekyll", "LICENSE", "dist", "index.html", "style.css", "trading.html", "wasm",
  ]);
  assert.deepEqual((await readdir(join(output, "dist"))).sort(), ["app.js", "nested", "trading.js"]);
  assert.deepEqual(await readdir(join(output, "dist/nested")), ["wallet.js"]);
  assert.deepEqual((await readdir(join(output, "wasm"))).sort(), ["purity_wasm.js", "purity_wasm_bg.wasm"]);
  assert.equal(await readFile(join(output, ".nojekyll"), "utf8"), "");
  for (const path of [
    "index.html", "trading.html", "style.css", "dist/app.js", "dist/trading.js",
    "dist/nested/wallet.js", "wasm/purity_wasm.js", "wasm/purity_wasm_bg.wasm",
  ]) {
    assert.equal(await readFile(join(output, path), "utf8"), `web/${path}`);
  }
  assert.equal(await readFile(join(output, "LICENSE"), "utf8"), "LICENSE");
});

test("an incomplete build fails before creating an output directory", async (t) => {
  const { root, output, stage } = await fixture(t);
  await rm(join(root, "web/wasm/purity_wasm_bg.wasm"));
  const result = stage();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /purity_wasm_bg\.wasm/);
  await assert.rejects(readdir(output), { code: "ENOENT" });
});

test("refuses to overwrite an existing output directory", async (t) => {
  const { output, stage } = await fixture(t);
  await mkdir(output);
  await writeFile(join(output, "index.html"), "previous export");
  const result = stage();
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(await readdir(output), ["index.html"]);
  assert.equal(await readFile(join(output, "index.html"), "utf8"), "previous export");
});

test("does not copy a symlink in place of a generated artifact", async (t) => {
  const { root, output, stage } = await fixture(t);
  await rm(join(root, "web/dist/nested/wallet.js"));
  await symlink(join(root, "web/local.settings"), join(root, "web/dist/nested/wallet.js"));
  const result = stage();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /wallet\.js/);
  await assert.rejects(readdir(output), { code: "ENOENT" });
});

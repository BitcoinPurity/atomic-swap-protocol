import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.length !== 3) {
  process.stderr.write("Usage: node tools/stage_static_web.mjs OUTPUT_DIRECTORY\n");
  process.exit(1);
}

const root = await realpath(fileURLToPath(new URL("..", import.meta.url)));
const source = join(root, "web", "src");
const modules = (await readdir(source, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts"))
  .map((entry) => join("dist", relative(source, entry.parentPath), entry.name.replace(/\.ts$/, ".js")));

const names = [
  "index.html", "trading.html", "style.css",
  ...modules,
  "wasm/purity_wasm.js", "wasm/purity_wasm_bg.wasm",
].sort();
const contents = new Map([
  [".nojekyll", ""],
  ["LICENSE", await readFile(join(root, "LICENSE"))],
]);
for (const name of names) {
  const path = join(root, "web", name);
  if (!(await lstat(path)).isFile() || await realpath(path) !== path) {
    throw new Error(`Expected a regular static build file at ${name}`);
  }
  contents.set(name, await readFile(path));
}

const destination = resolve(process.argv[2]);
await mkdir(destination);
for (const [name, bytes] of contents) {
  const path = join(destination, name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes, { flag: "wx" });
}

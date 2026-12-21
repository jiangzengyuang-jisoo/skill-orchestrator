import { execFileSync } from "node:child_process";
import { isBuiltin } from "node:module";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { resolve, join, dirname } from "node:path";
import { rolldown } from "rolldown";
import { sha, version } from "../dist/beta/files.js";
import { actions, launcher } from "../dist/beta/launchers.js";

const nodeHash = "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237";
const licenseHash = "148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5";
if (
  process.platform !== "win32" ||
  process.arch !== "x64" ||
  process.version !== "v24.19.0" ||
  sha(readFileSync(process.execPath)) !== nodeHash
)
  throw Error("Build with the official Windows x64 Node v24.19.0 binary");
mkdirSync("dist/notice", { recursive: true });
const license = "dist/notice/node-LICENSE.txt";
if (!existsSync(license))
  execFileSync("curl.exe", [
    "-fsSL",
    "--max-time",
    "45",
    "https://raw.githubusercontent.com/nodejs/node/v24.19.0/LICENSE",
    "-o",
    license,
  ]);
if (sha(readFileSync(license)) !== licenseHash) throw Error("Unexpected Node license");
const slug = "Skill-Orchestrator-" + version + "-win-x64";
const out = resolve("release");
mkdirSync(out, { recursive: true });
const stage = mkdtempSync(resolve("dist", "pack-"));
try {
  const root = join(stage, slug),
    runtime = join(root, "runtime");
  mkdirSync(runtime, { recursive: true });
  const bundle = await rolldown({ input: "dist/beta/main.js", platform: "node" });
  const result = await bundle.generate({ format: "esm", minify: false });
  await bundle.close();
  const [chunk] = result.output;
  if (chunk.type !== "chunk" || result.output.length !== 1 || chunk.imports.some((i) => !isBuiltin(i)))
    throw Error("Unexpected external dependencies " + chunk.imports.join(" "));
  if (/doctor-pack-|[A-Z]:[\\\/]Users[\\\/]/i.test(chunk.code))
    throw Error("Unexpected local or test assets");
  writeFileSync(join(runtime, "doctor.mjs"), chunk.code);
  const notices = ["Node.js " + process.version + "\n" + readFileSync(license, "utf8")];
  const modules = new Set();
  for (const id of chunk.moduleIds) {
    const name = id.replaceAll("\\", "/").match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
    if (name) modules.add(name);
  }
  for (const name of [...modules].sort()) {
    const base = join("node_modules", name);
    const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
    notices.push(name + " " + pkg.version + "\n" + readFileSync(join(base, "LICENSE"), "utf8"));
  }
  writeFileSync(join(runtime, "NOTICES.txt"), notices.join("\n\n======================================\n\n"));
  copyFileSync(process.execPath, join(runtime, "node.exe"));
  // Explicit allowlist: never copy an installed registry, project directory or model output.
  for (const name of [
    "class-talk",
    "slide-layout",
    "talk-review",
    "report-edit",
    "table-check",
    "source-map",
  ]) {
    const folder = join(runtime, "starter", name);
    mkdirSync(folder, { recursive: true });
    copyFileSync(join("starter", name, "SKILL.md"), join(folder, "SKILL.md"));
  }
  writeFileSync(
    join(root, "START-HERE.txt"),
    "\uFEFF" + readFileSync("packaging/START-HERE.txt", "utf8").replace(/\r?\n/g, "\r\n"),
  );
  for (const name of Object.keys(actions)) {
    writeFileSync(join(root, name + ".cmd"), launcher(name), "utf8");
  }
  const zip = join(out, slug + ".zip");
  execFileSync("tar.exe", ["-a", "-cf", zip, "-C", stage, slug]);
  const checksum = sha(readFileSync(zip)) + "  " + slug + ".zip\n";
  writeFileSync(zip + ".sha256", checksum);
  console.log(checksum, zip);
} finally {
  if (dirname(stage) === resolve("dist") && stage.startsWith(resolve("dist", "pack-")))
    rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
}

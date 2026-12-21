import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parse } from "smol-toml";

export const version = "0.4.1";
export const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const starter = import.meta.filename.endsWith(".mjs")
  ? join(import.meta.dirname, "starter")
  : resolve(import.meta.dirname, "../../starter");

// Windows isAbsolute also accepts "\dir", which depends on the current drive.
// Validate the input before resolving it, including extended drive and UNC forms.
function absoluteDirectory(input: string) {
  if (!isAbsolute(input) || /[\x00-\x1f]/u.test(input))
    throw Error("请使用绝对路径指定用户目录和配置目录。");
  if (process.platform === "win32") {
    const path = input.replaceAll("/", "\\");
    const drive = /^(?:\\\\\?\\)?[a-z]:\\/i;
    const unc = /^\\\\(?:\?\\UNC\\)?(?![.?]+\\)[^\\?:]+\\(?!\.+(?:\\|$))[^\\?:]+(?:\\|$)/i;
    if (!drive.test(path) && !unc.test(path))
      throw Error("请为用户目录、CODEX_HOME 和 SKILL_DOCTOR_HOME 使用含盘符或完整 UNC 共享名的绝对路径。");
  }
  return resolve(input);
}

export function paths(
  user = homedir(),
  codex = process.env.CODEX_HOME || join(user, ".codex"),
  home = process.env.SKILL_DOCTOR_HOME || join(user, ".skill-doctor"),
  cwd = process.cwd(),
  builtins = starter,
) {
  const codexRoot = absoluteDirectory(codex);
  const homeRoot = absoluteDirectory(home);
  return {
    user: absoluteDirectory(user),
    codex: codexRoot,
    home: homeRoot,
    cwd: absoluteDirectory(cwd),
    builtins,
    config: join(codexRoot, "config.toml"),
    app: join(homeRoot, "app"),
    state: join(homeRoot, "installation.json"),
    history: join(homeRoot, "events.jsonl"),
    panel: join(homeRoot, "overview.html"),
  };
}
export type Paths = ReturnType<typeof paths>;

export function info(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

export function key(path: string) {
  if (process.platform !== "win32") return resolve(path);
  // Only canonical drive and UNC forms are interchangeable with regular paths.
  // Other Win32 namespaces and verbatim-only components have different semantics.
  if (path.startsWith("\\\\?\\")) {
    const raw = path.slice(4);
    if (raw.includes("/") || raw.split("\\").some((part) => /[. ]$/.test(part))) return path.toLowerCase();
    if (/^[a-z]:\\/i.test(raw)) path = raw;
    else if (/^UNC\\[^\\]+\\[^\\]+(?:\\|$)/i.test(raw)) path = "\\\\" + raw.slice(4);
    else return path.toLowerCase();
  }
  return resolve(path).toLowerCase();
}

// Return a normal drive path to downstream tools when the verbatim prefix
// does not change Windows path semantics. Keep long paths and namespaces intact.
export function skillRoot(path: string) {
  if (process.platform !== "win32" || !/^\\\\\?\\[a-z]:\\/i.test(path)) return path;
  const plain = path.slice(4);
  return plain.length < 260 && key(path) === key(plain) ? plain : path;
}

// Reject junctions and paths that resolve through a different parent.
export function dir(path: string) {
  const stat = info(path);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return false;
  return key(realpathSync.native(path)) === key(path);
}

export function ensureDir(path: string) {
  if (!info(path)) mkdirSync(path, { mode: 0o700 });
  if (!dir(path)) throw Error("请使用本机实际目录，避免目录联接、虚拟盘或重定向路径。");
}

export function read(path: string, max = 2 ** 20) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1n || stat.size > max) throw Error("文件类型、链接或大小不受支持。");
  const fd = openSync(path, "r");
  try {
    const current = fstatSync(fd, { bigint: true });
    if (
      stat.dev !== current.dev ||
      stat.ino !== current.ino ||
      !current.isFile() ||
      current.nlink !== 1n ||
      current.size > max
    )
      throw Error("文件已变更。");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}

export const optional = (path: string) =>
  info(path) ? read(path, /(?:overview\.html|doctor\.mjs)$/.test(path) ? 8 * 2 ** 20 : 2 ** 20) : null;
export function toml(text: string | null) {
  try {
    return parse((text ?? "").replace(/^\uFEFF/u, ""));
  } catch {
    throw Error("config.toml 无法解析，未改动。请检查 Codex 配置。");
  }
}

// Compare just before replacing so a concurrent settings edit isn't silently discarded.
export function replace(path: string, before: string | null, after: string | null) {
  if (before === after) {
    if (optional(path) !== before) throw Error("文件在操作期间被修改，已停止。");
    return;
  }
  const tmp = join(dirname(path), ".doctor-" + randomUUID());
  if (after !== null) writeFileSync(tmp, after, { flag: "wx", mode: 0o600 });
  try {
    if (optional(path) !== before) throw Error("文件在操作期间被修改，已停止。");
    if (after === null) unlinkSync(path);
    else renameSync(tmp, path);
  } finally {
    if (info(tmp)) unlinkSync(tmp);
  }
}

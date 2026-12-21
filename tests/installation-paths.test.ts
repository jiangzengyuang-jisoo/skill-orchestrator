import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { paths, type Paths } from "../src/beta/files.js";
import { manage } from "../src/beta/install.js";

// Inject failures at the OS boundary while using real files for all other steps.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, copyFileSync: vi.fn(fs.copyFileSync), renameSync: vi.fn(fs.renameSync) };
});

describe.runIf(process.platform === "win32")("Windows installation paths", () => {
  it.each([
    "\\Users\\example\\doctor", "/Users/example/doctor", "D:doctor", "D:", "\\",
    "\\\\server", "\\\\?\\UNC\\server", "\\\\.\\device", "///server/share",
  ])("rejects ambiguous or incomplete input %s before resolving it", (input) => {
    const root = "C:\\example";
    expect(() => paths(root, root, input, root)).toThrow(/绝对路径/);
    expect(() => paths(root, input, root, root)).toThrow(/绝对路径/);
    expect(() => paths(input, root, root, root)).toThrow(/绝对路径/);
    expect(() => paths(root, root, root, input)).toThrow(/绝对路径/);
  });

  it.each([
    "C:/example/../目录/", "d:\\path with spaces\\", "\\\\server\\share\\folder",
    "//server/share", "\\\\?\\D:\\example", "\\\\?\\UNC\\server\\share\\example",
  ])("uses one resolved base for every derived field of %s", (input) => {
    const p = paths(input, input, input, input);
    const base = resolve(input);
    expect([p.user, p.codex, p.home, p.cwd]).toEqual(Array(4).fill(base));
    expect([p.config, p.app, p.state, p.history, p.panel]).toEqual(
      ["config.toml", "app", "installation.json", "events.jsonl", "overview.html"].map((n) => join(base, n)),
    );
  });
});

describe("installer cleanup", () => {
  const temp = realpathSync.native(tmpdir());
  const nested = join("starter", "class-talk", "SKILL.md");
  let root: string, source: string, p: Paths, agent: string;
  beforeEach(() => {
    root = mkdtempSync(join(temp, "sd-cleanup-"));
    source = join(root, "bundle");
    p = paths(root, join(root, ".codex"), join(root, "sd home"), root);
    agent = join(p.codex, "AGENTS.md");
    mkdirSync(p.codex);
    writeFileSync(p.config, "# personal");
    writeFileSync(agent, "personal");
    mkdirSync(dirname(join(source, nested)), { recursive: true });
    for (const name of ["node.exe", "doctor.mjs", "NOTICES.txt", nested])
      writeFileSync(join(source, name), "original");
  });
  afterEach(() => {
    vi.resetAllMocks();
    if (dirname(root) === temp && root.startsWith(join(temp, "sd-cleanup-")))
      rmSync(root, { recursive: true, force: true });
  });

  function checkRollback() {
    expect(readFileSync(p.config, "utf8")).toBe("# personal");
    expect(readFileSync(agent, "utf8")).toBe("personal");
    for (const path of [p.state, p.app, join(p.home, "install.lock"), join(p.home, "Open.cmd")])
      expect(existsSync(path)).toBe(false);
  }

  it("removes copied files and empty parents when copying a nested file fails", async () => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(copyFileSync).mockImplementation((from, to, flags) => {
      if (to === join(p.app, nested)) throw Error("nested copy failed");
      fs.copyFileSync(from, to, flags);
    });
    expect(() => manage(p, "managed", source)).toThrow("nested copy failed");
    checkRollback();
  });

  it("never unlinks an unowned destination on copy failure", async () => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const collision = join(p.app, nested);
    vi.mocked(copyFileSync).mockImplementation((from, to, flags) => {
      if (to === collision) writeFileSync(collision, "not ours");
      fs.copyFileSync(from, to, flags);
    });
    expect(() => manage(p, "managed", source)).toThrow(/EEXIST/);
    expect(readFileSync(collision, "utf8")).toBe("not ours");
    expect(existsSync(join(p.app, "node.exe"))).toBe(false);
  });

  it("restores config and removes the entire runtime after a late commit failure", async () => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (to === p.state) throw Error("state write failed");
      fs.renameSync(from, to);
    });
    expect(() => manage(p, "managed", source)).toThrow("state write failed");
    checkRollback();
  });

  it("cleans an older, non-normalized app field without leaving the installation tree", () => {
    manage(p, "managed", source);
    const other = join(p.home, "keep.txt");
    writeFileSync(other, "untouched");
    // Reproduce the old derived field on Windows only when the test directory is on this drive.
    const app = process.platform === "win32" && /^[A-Z]:/i.test(p.app) &&
        parse(p.app).root.toLowerCase() === parse(process.cwd()).root.toLowerCase()
      ? p.app.slice(2)
      : p.app + "/.";
    expect(resolve(app).toLowerCase()).toBe(p.app.toLowerCase());
    expect(manage({ ...p, app }, "uninstall", source)).toMatch(/已卸载/);
    checkRollback();
    expect(readFileSync(other, "utf8")).toBe("untouched");
  });
});

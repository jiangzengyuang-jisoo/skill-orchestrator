import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { catalogReader, scan, type Skill } from "../src/beta/catalog.js";
import { paths, skillRoot, type Paths } from "../src/beta/files.js";
import { codexExecutable, hostInventory, parseHostInventory, unavailable } from "../src/beta/host.js";
import { compactText, inventoryProbe, managedSessions, runtime } from "../src/beta/runtime.js";

const temp = realpathSync.native(tmpdir());
let root: string, p: Paths, plugin: string, system: string, local: string;
const file = (path: string, data: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
};
function skill(folder: string, name: string, body: string) {
  file(
    join(folder, "SKILL.md"),
    "---\nname: " + name + "\ndescription: campus activity invitations\n---\n" + body,
  );
  return folder;
}
function pluginRow() {
  return {
    name: "campus:invites",
    path: join(plugin, "SKILL.md"),
    scope: "user",
    enabled: true,
    pluginId: "campus@class-market",
  };
}
function systemRow() {
  return { name: "imagegen", path: join(system, "SKILL.md"), scope: "system", enabled: true, pluginId: null };
}
function snapshot(...skills: unknown[]) {
  return parseHostInventory(p, { data: [{ cwd: p.cwd, skills, errors: [] }] });
}
function args({ id, revision, stage }: Skill) {
  return { id, revision, stage };
}
beforeEach(() => {
  root = mkdtempSync(join(temp, "sd-unified-"));
  const user = join(root, "账户 A");
  p = paths(user, join(user, ".codex"), join(user, ".skill-doctor"), join(user, "project"));
  mkdirSync(join(p.cwd, ".git"), { recursive: true });
  local = skill(join(p.codex, "skills", "calendar-export"), "calendar-export", "LOCAL-BODY");
  plugin = skill(
    join(p.codex, "plugins", "cache", "class-market", "campus", "1.0.0", "skills", "invites"),
    "invites",
    "PLUGIN-BODY",
  );
  system = skill(join(p.codex, "skills", ".system", "imagegen"), "imagegen", "SYSTEM-BODY");
});
afterEach(() => {
  if (dirname(root) === temp && root.startsWith(join(temp, "sd-unified-")))
    rmSync(root, { recursive: true, force: true });
});

describe("0.3 unified discovery", () => {
  it("imports only enabled, attested entries, keeps qualified names and omits bodies from search", () => {
    const stale = skill(
      join(p.codex, "plugins", "cache", "class-market", "campus", "99.0", "skills", "invites"),
      "invites",
      "STALE",
    );
    const host = snapshot(pluginRow(), systemRow(), pluginRow(), {
      ...pluginRow(),
      path: join(stale, "SKILL.md"),
      enabled: false,
    });
    const read = catalogReader(p, () => host);
    expect(scan(p, true).skills.some((s) => s.source === "插件" || s.scope === "system")).toBe(false);
    expect(
      scan(p, false, undefined, host).skills.some((s) => s.source === "插件" || s.scope === "system"),
    ).toBe(false);
    expect(read().skills.filter((s) => s.source === "插件")).toHaveLength(1);
    const call = managedSessions(p, false, read);
    for (const [query, expected, body] of [
      ["campus:invites", "campus:invites", "PLUGIN-BODY"],
      ["生成图片", "imagegen", "SYSTEM-BODY"],
      ["calendar-export", "calendar-export", "LOCAL-BODY"],
    ] as const) {
      const r = call("search", { query }, "thread").result;
      if (!r.ok || !("stages" in r.data)) throw Error("search");
      expect(JSON.stringify(r)).not.toContain("BODY");
      expect(JSON.stringify(r)).not.toContain(root);
      const group = r.data.stages[0]!;
      const hit = group.candidates[0]!;
      expect(hit.name).toBe(expected);
      const input = { stage: group.stage, id: hit.id, revision: hit.revision };
      expect(call("load", input, "thread").result).toMatchObject({
        data: { content: expect.stringContaining(body) },
      });
      expect(call("load", input, "thread").result).toMatchObject({ data: { reused: true } });
    }
  });
  it("keeps the requested file-producing plugin when starter stages fill the shortlist", () => {
    const folder = skill(
      join(p.codex, "plugins", "cache", "class-market", "presentations", "1.0", "skills", "slides"),
      "Presentations",
      "slides",
    );
    const entry = {
      ...pluginRow(),
      path: join(folder, "SKILL.md"),
      pluginId: "presentations@class-market",
      name: "presentations:Presentations",
    };
    const read = catalogReader(p, () => snapshot(entry));
    const call = managedSessions(p, false, read);
    const r = call("search", { query: "请帮我制作一份课堂汇报 PPT" }).result;
    if (!r.ok || !("stages" in r.data)) throw Error("search");
    const names = r.data.stages.flatMap((g) => g.candidates.map((c) => c.name));
    expect(names).toContain(entry.name);
    expect(names).toHaveLength(3);
  });
  it("suppresses matching shortlists across languages, keeps refresh and stage-specific lookups", () => {
    const read = catalogReader(p, () => snapshot(systemRow()));
    const call = managedSessions(p, false, read);
    const result = call("search", { query: "生成图片" }, "first");
    expect(result.result).toMatchObject({ data: { stages: [{ candidates: [{ name: "imagegen" }] }] } });
    expect(call("search", { query: "imagegen" }, "first").result).toMatchObject({
      data: { reused: true, message: expect.stringContaining("imagegen") },
    });
    expect(call("search", { query: "imagegen", refresh: true }, "first").result).toMatchObject({
      data: { stages: expect.any(Array) },
    });
    expect(call("search", { query: "imagegen" }, "second").result).toMatchObject({
      data: { stages: expect.any(Array) },
    });
    const input = args(read().skills.find((s) => s.name === "imagegen")!);
    const page = call("load", input, "first");
    const brief = compactText(page);
    expect(JSON.parse(brief)).toMatchObject({
      skill_root: system,
      content: expect.stringContaining("SYSTEM-BODY"),
    });
    expect(brief).not.toContain(input.revision);
    expect(compactText(result).length).toBeLessThan(JSON.stringify(result).length);
    expect(JSON.parse(compactText(result)).stages[0].candidates[0]).toMatchObject({
      id: input.id,
      revision: input.revision,
    });
  });
  it("revokes old IDs and receipts immediately on host changes and fails closed if the CLI goes away", () => {
    let host = snapshot(pluginRow(), systemRow());
    const read = catalogReader(p, () => host),
      call = managedSessions(p, false, read);
    const id = args(read().skills.find((s) => s.source === "插件")!);
    expect(call("load", id, "t").result.ok).toBe(true);
    const old = read();
    host = snapshot(systemRow(), pluginRow());
    expect(read()).toBe(old);
    host = snapshot({ ...pluginRow(), enabled: false }, systemRow());
    expect(call("load", id, "t").result).toMatchObject({ error: { code: "NOT_FOUND" } });
    host = unavailable();
    expect(call("search", { query: "imagegen" }, "t").result).toMatchObject({
      data: { stages: [], warnings: [expect.stringContaining("跳过插件")] },
    });
    expect(read().skills.some((s) => s.root === local)).toBe(true);
    host = snapshot(pluginRow());
    expect(call("load", id, "t").result).toMatchObject({
      data: { content: expect.stringContaining("PLUGIN-BODY") },
    });
  });
  it("never trusts a different workspace, an arbitrary file, an unlisted cache, or another marketplace", () => {
    expect(() => parseHostInventory(p, { data: [{ cwd: p.user, skills: [pluginRow()] }] })).toThrow();
    const outside = skill(join(root, "foreign"), "invites", "HIDDEN");
    const host = snapshot(
      { ...pluginRow(), path: join(outside, "SKILL.md") },
      { ...pluginRow(), pluginId: "campus@other" },
      { ...pluginRow(), name: "campus:wrong" },
      { ...systemRow(), path: join(outside, "SKILL.md") },
      { ...systemRow(), enabled: undefined },
    );
    const inv = scan(p, true, undefined, host);
    expect(inv.skills.some((s) => s.source === "插件" || s.scope === "system")).toBe(false);
    expect(JSON.stringify(inv)).not.toContain("HIDDEN");
    expect(inv.warning).toBeTruthy();
  });
  it.each([
    '[plugins."campus@class-market"]\nenabled=false',
    "[features]\nplugins=false",
    '[[skills.config]]\nname="campus:invites"\nenabled=false',
    '[[skills.config]]\nname="invites"\nenabled=false',
  ])("respects user opt-outs even if the returned inventory is stale: %s", (setting) => {
    file(p.config, setting + "\n[skills.bundled]\nenabled=false");
    const inv = scan(p, true, undefined, snapshot(pluginRow(), systemRow()));
    expect(inv.skills.some((s) => s.source === "插件" || s.scope === "system")).toBe(false);
  });
  it("enforces policy metadata, opt-outs for individual paths, and host deny precedence", () => {
    file(join(plugin, "agents", "openai.yaml"), "policy:\n  allow_implicit_invocation: false");
    const host = snapshot(
      pluginRow(),
      systemRow(),
      { ...systemRow(), enabled: false },
      { scope: "user", path: join(local, "SKILL.md"), name: "calendar-export", enabled: false },
    );
    const read = catalogReader(p, () => host);
    expect(read().skills).toHaveLength(6);
    file(join(plugin, "agents", "openai.yaml"), "policy:\n  allow_implicit_invocation: true");
    expect(read().skills).toHaveLength(7);
    file(p.config, "[[skills.config]]\npath=" + JSON.stringify(join(plugin, "SKILL.md")) + "\nenabled=false");
    expect(read().skills).toHaveLength(6);
  });
  it("rejects junctions inside otherwise valid host paths", () => {
    const foreign = skill(join(root, "foreign"), "invites", "HIDDEN");
    const link = join(dirname(plugin), "linked");
    symlinkSync(foreign, link, process.platform === "win32" ? "junction" : "dir");
    const inv = scan(p, true, undefined, snapshot({ ...pluginRow(), path: join(link, "SKILL.md") }));
    expect(inv.skills.some((s) => s.source === "插件")).toBe(false);
  });
  it("rejects project binaries and relative PATH entries in CLI resolution", () => {
    const bin = process.platform === "win32" ? "codex.exe" : "codex";
    const fake = join(p.cwd, "tools", bin);
    file(fake, "not an executable");
    expect(
      codexExecutable(p, {
        CODEX_APP_RUNTIME_CLI_PATH: fake,
        PATH: [".", dirname(fake), "tools"].join(delimiter),
      }),
    ).toBeUndefined();
  });
});

describe("0.3 staged resources", () => {
  it("only lists script and asset paths once, serves a nested reference on demand, and never runs the script", () => {
    const marker = join(root, "should-never-exist");
    file(
      join(local, "scripts", "make.js"),
      "require('fs').writeFileSync(" + JSON.stringify(marker) + ",'SCRIPT-PRIVATE')",
    );
    file(join(local, "assets", "template.pptx"), "BINARY-PRIVATE");
    file(join(local, "references", "tips", "notes.md"), "REFERENCE-PRIVATE");
    file(
      join(local, "agents", "openai.yaml"),
      "dependencies:\n  tools:\n    - type: mcp\n      value: campus\n      url: https://example.invalid/PRIVATE",
    );
    appendFileSync(join(local, "SKILL.md"), "正文".repeat(2000));
    const read = catalogReader(p),
      call = managedSessions(p, false, read);
    const input = args(read().skills.find((s) => s.root === local)!);
    const head = call("load", input, "t").result;
    expect(head).toMatchObject({
      data: {
        skill_root: local,
        available_resources: expect.arrayContaining([
          { kind: "script", path: "scripts/make.js", readable_via_mcp: false },
          { kind: "asset", path: "assets/template.pptx", readable_via_mcp: false },
          { kind: "reference", path: "references/tips/notes.md", readable_via_mcp: true },
        ]),
        warnings: expect.arrayContaining([expect.stringContaining("mcp:campus")]),
      },
    });
    expect(JSON.stringify(head)).not.toContain("PRIVATE");
    for (const resource of [
      "scripts/make.js",
      "assets/template.pptx",
      "../SKILL.md",
      "references/../scripts/make.js",
    ])
      expect(call("load", { ...input, resource }, "t").result.ok).toBe(false);
    expect(call("load", { ...input, cursor: "3072" }, "t").result).toMatchObject({
      data: { available_resources: [], warnings: [] },
    });
    expect(call("load", { ...input, resource: "references/tips/notes.md" }, "t").result).toMatchObject({
      data: { content: "REFERENCE-PRIVATE", available_resources: [] },
    });
    expect(existsSync(marker)).toBe(false);
  });
  it("does not merge different script roots and detects changed scripts, templates and dependency names", () => {
    const other = skill(
      join(p.user, ".agents", "skills", "calendar-export"),
      "calendar-export",
      "LOCAL-BODY",
    );
    for (const folder of [local, other]) file(join(folder, "scripts", "main.py"), "print(1)");
    const read = catalogReader(p),
      call = managedSessions(p, false, read);
    const found = call("search", { query: "calendar-export" }).result;
    if (!found.ok || !("stages" in found.data)) throw Error("search");
    expect(found.data.stages[0]!.candidates).toHaveLength(2);
    for (const [path, data] of [
      ["scripts/main.py", "print(123)"],
      ["assets/logo.png", "png"],
      ["agents/openai.yaml", "dependencies:\n  tools:\n    - type: mcp\n      value: tablet"],
    ] as const) {
      const input = args(read().skills.find((s) => s.root === local)!);
      expect(call("load", input, "t").result.ok).toBe(true);
      file(join(local, path), data);
      expect(call("load", input, "t").result).toMatchObject({ error: { code: "STALE_REVISION" } });
    }
  });
  it("keeps script packages native in compatibility mode and untrusted projects", () => {
    const f = skill(join(p.cwd, ".agents", "skills", "project-script"), "project-script", "never");
    file(join(f, "scripts", "make.sh"), "echo hidden");
    file(join(local, "scripts", "go.py"), "print(1)");
    expect(scan(p).skills.find((s) => s.root === local)?.loading).toBe("native");
    const inv = scan(p, true);
    const api = runtime(p, false, () => inv, true);
    expect(api.load(args(inv.skills.find((s) => s.root === f)!)).result).toMatchObject({
      error: { code: "NATIVE_ONLY" },
    });
    file(p.config, "[projects." + JSON.stringify(p.cwd) + "]\ntrust_level='trusted'");
    expect(scan(p, true).skills.find((s) => s.root === f)?.tier).toBe("资源");
  });
  it("limits the manifest and refuses hardlinked scripts and linked script directories", () => {
    for (let i = 0; i < 20; i++) file(join(local, "scripts", i + ".py"), "pass");
    const read = catalogReader(p);
    const s = read().skills.find((s) => s.root === local)!;
    expect(s.files).toHaveLength(16);
    expect(s.notices.join("")).toContain("截短");
    file(join(root, "other"), "hidden");
    linkSync(join(root, "other"), join(local, "scripts", "0-link.py"));
    symlinkSync(dirname(local), join(plugin, "scripts"), process.platform === "win32" ? "junction" : "dir");
    const inv = scan(p, true, undefined, snapshot(pluginRow()));
    expect(inv.skills.some((s) => s.root === local || s.root === plugin)).toBe(false);
  });
});

describe("0.3.1 project configuration isolation", () => {
  const grant = (dir: string, level = "trusted") =>
    "[projects." + JSON.stringify(dir) + "]\ntrust_level='" + level + "'\n";
  const deny =
    '[[skills.config]]\nname="class-talk"\nenabled=false\n[[skills.config]]\nname="calendar-export"\nenabled=false\n[features]\nplugins=false\n[skills.bundled]\nenabled=false';
  it.each(["untrusted", "unspecified"])("never opens a %s project configuration", (level) => {
    if (level === "untrusted") file(p.config, grant(p.cwd, level));
    const cfg = join(p.cwd, ".codex", "config.toml");
    for (const text of [deny, "[broken"]) {
      file(cfg, text);
      const watched: string[] = [];
      const inv = scan(p, true, (path) => watched.push(path), snapshot(pluginRow(), systemRow()));
      expect(watched).not.toContain(cfg);
      expect(inv.skills.map((s) => s.name)).toEqual(
        expect.arrayContaining(["class-talk", "calendar-export", "campus:invites", "imagegen"]),
      );
      expect(scan(p).skills.some((s) => s.name === "class-talk")).toBe(true);
    }
  });
  it("a trusted child cannot authorize ancestor rules or code", () => {
    const child = join(p.cwd, "child");
    mkdirSync(child);
    file(p.config, grant(child));
    file(join(p.cwd, ".codex", "config.toml"), deny);
    skill(join(p.cwd, ".agents", "skills", "above"), "above", "parent");
    skill(join(child, ".agents", "skills", "below"), "below", "child");
    const inv = scan({ ...p, cwd: child }, true);
    expect(inv.skills.find((s) => s.name === "above")?.loading).toBe("native");
    expect(inv.skills.find((s) => s.name === "below")?.loading).toBe("managed");
    expect(inv.skills.some((s) => s.name === "class-talk")).toBe(true);
  });
  it("keeps global discovery available when trusted TOML breaks and recovers after repair", () => {
    const cfg = join(p.cwd, ".codex", "config.toml");
    skill(join(p.cwd, ".agents", "skills", "team"), "team", "team");
    file(p.config, grant(p.cwd));
    file(cfg, deny);
    const read = catalogReader(p, () => snapshot(pluginRow(), systemRow()));
    expect(read().skills.some((s) => s.name === "class-talk")).toBe(false);
    expect(read().skills.some((s) => s.name === "team")).toBe(true);
    file(cfg, "[broken");
    expect(read().warning).toContain("项目配置");
    expect(read().skills.map((s) => s.name)).toEqual(
      expect.arrayContaining(["class-talk", "calendar-export"]),
    );
    expect(read().skills.some((s) => s.name === "team")).toBe(false);
    file(cfg, "# fixed");
    expect(read().skills.find((s) => s.name === "team")?.loading).toBe("managed");
    file(p.config, "[broken");
    expect(() => read()).toThrow(/无法解析/);
  });
  it("preserves denials in ambiguous rules, ignores malformed grants and accepts future fields", () => {
    const target = JSON.stringify(join(local, "SKILL.md"));
    file(
      p.config,
      [
        "[[skills.config]]",
        'name="class-talk"',
        "enabled=false",
        "future=1",
        "[[skills.config]]",
        'name="class-talk"',
        "path=" + target,
        "enabled=true",
        "[[skills.config]]",
        'name="source-map"',
        "path=" + target,
        "enabled=false",
        "[[skills.config]]",
        "enabled=true",
        "[[skills.config]]",
        'name="talk-review"',
        "enabled=false",
      ].join("\n"),
    );
    const inv = scan(p, true);
    for (const n of ["class-talk", "source-map", "calendar-export", "talk-review"])
      expect(inv.skills.some((s) => s.name === n)).toBe(false);
    expect(inv.skills.some((s) => s.name === "slide-layout")).toBe(true);
    expect(inv.issues.join(" ")).toContain("3 条技能规则异常");
  });
});
describe("0.3.1 skill parsing and files", () => {
  it("accepts specific code references without allowing quoted values, lookalikes or key signatures", () => {
    const base = join(p.home, "skills");
    skill(
      join(base, "code"),
      "code",
      'api_key = os.environ.get("OPENAI_API_KEY")\ntoken = response.access_token\napi_key = config.api_key',
    );
    for (const [index, text] of [
      'token="response.access_token"',
      "token = response.access_token_extra",
      "token = response.example_value",
      "password = abcdefghijkl",
      'api_key = os.environ.get_fake("KEY")',
      "token = response.access_token\n" + "sk-" + "c".repeat(24),
    ].entries())
      skill(join(base, "bad" + index), "bad" + index, text);
    expect(
      scan(p, true)
        .skills.filter((s) => s.source === "自定义")
        .map((s) => s.name),
    ).toEqual(["code"]);
  });
  it("keeps readable references when a sibling is not UTF-8 and preserves original paths", () => {
    file(join(local, "References", "valid.md"), "read this");
    const bad = join(local, "References", "legacy.txt");
    writeFileSync(bad, Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));
    file(join(local, "Scripts", "create.py"), "print(1)");
    file(join(local, "Assets", "logo.png"), "binary");
    const read = catalogReader(p),
      call = managedSessions(p, false, read);
    const input = args(read().skills.find((s) => s.root === local)!);
    const page = call("load", input, "t").result;
    expect(page).toMatchObject({
      data: {
        available_resources: expect.arrayContaining([
          { kind: "reference", path: "References/legacy.txt", readable_via_mcp: false },
          { kind: "script", path: "Scripts/create.py", readable_via_mcp: false },
          { kind: "asset", path: "Assets/logo.png", readable_via_mcp: false },
        ]),
        warnings: expect.arrayContaining([expect.stringContaining("UTF-8")]),
      },
    });
    expect(read().issues.join(" ")).toContain("UTF-8");
    expect(call("load", { ...input, resource: "References/legacy.txt" }).result).toMatchObject({
      error: { code: "INVALID_RESOURCE" },
    });
    expect(call("load", { ...input, resource: "References/valid.md" }).result).toMatchObject({
      data: { content: "read this" },
    });
    file(bad, "repaired");
    expect(call("load", input, "t").result).toMatchObject({ error: { code: "STALE_REVISION" } });
    file(bad, "token=abcdefghijklmnop");
    expect(read().skills.some((s) => s.root === local)).toBe(false);
  });
  it("surfaces unknown plugin and system declarations without exposing dependency details", () => {
    for (const folder of [system, plugin])
      file(
        join(folder, "agents", "openai.yaml"),
        "dependencies:\n  tools:\n    - type: future\n      value: HIDDEN_EXAMPLE",
      );
    const read = catalogReader(p, () => snapshot({ ...pluginRow(), name: "Campus:invites" }, systemRow()));
    const call = managedSessions(p, false, read);
    for (const folder of [system, plugin]) {
      const s = read().skills.find((s) => s.root === folder)!;
      expect(s.loading).toBe("managed");
      const result = call("load", args(s)).result;
      expect(result).toMatchObject({
        data: { warnings: expect.arrayContaining([expect.stringContaining("依赖声明无法识别")]) },
      });
      expect(JSON.stringify(result)).not.toContain("HIDDEN_EXAMPLE");
    }
    expect(read().issues.filter((i) => i.includes("依赖声明无法识别"))).toHaveLength(2);
    file(p.config, '[[skills.config]]\nname="campus:invites"\nenabled=false');
    expect(read().skills.some((s) => s.root === plugin)).toBe(false);
  });
  it("never splits a UTF-16 pair in summaries or diagnostics", () => {
    file(
      join(local, "SKILL.md"),
      "---\nname: calendar-export\ndescription: " + "x".repeat(239) + "🌱 end\n---\ntext",
    );
    mkdirSync(join(p.codex, "skills", "d".repeat(79) + "🌱"));
    const inv = scan(p, true);
    expect(inv.skills.find((s) => s.root === local)?.summary).toBe("x".repeat(239));
    expect(inv.issues.join(" ")).not.toMatch(/[\ud800-\udfff]/);
  });
});

describe("0.3.1 inventory overhead", () => {
  it("coalesces probes, backs off missing executables and allows explicit refresh", async () => {
    let now = 0,
      count = 0;
    const host = hostInventory(
      p,
      async () => {
        count++;
        return undefined;
      },
      () => now,
    );
    try {
      const probe = inventoryProbe(p, host);
      await Promise.all([host.list(), host.list()]);
      expect(count).toBe(1);
      await probe.prepare("search", { query: "class-talk" });
      await probe.prepare("load", args(scan(p, true).skills[0]!));
      await host.list();
      expect(count).toBe(1);
      await probe.prepare("search", { query: "class-talk", refresh: true });
      expect(count).toBe(2);
      now += 30001;
      await probe.prepare("search", { query: "class-talk" });
      expect(count).toBe(3);
    } finally {
      await host.close();
    }
  });
  it("validates input before probing, reuses local pages but rechecks plugin permissions", async () => {
    let calls = 0,
      current = snapshot(pluginRow());
    const probe = inventoryProbe(p, {
      list: async () => {
        calls++;
        return current;
      },
    });
    const read = catalogReader(p, probe.snapshot);
    const request = managedSessions(p, false, read);
    for (const q of [
      { query: "" },
      { query: "x", cwd: root },
      { query: "x", stage_queries: { review: "  " } },
    ])
      expect(await probe.prepare("search", q)).toBeTruthy();
    expect(await probe.prepare("load", {})).toBeTruthy();
    expect(calls).toBe(0);
    await probe.prepare("search", { query: "invites" });
    const built = args(read().skills.find((s) => s.name === "class-talk")!);
    await probe.prepare("load", built);
    await probe.prepare("load", built);
    expect(calls).toBe(1);
    await probe.prepare("load", { ...built, refresh: true });
    expect(calls).toBe(2);
    const hosted = args(read().skills.find((s) => s.root === plugin)!);
    await probe.prepare("load", hosted);
    expect(request("load", hosted, "t").result.ok).toBe(true);
    current = snapshot({ ...pluginRow(), enabled: false });
    await probe.prepare("load", hosted);
    expect(calls).toBe(4);
    expect(request("load", hosted, "t").result).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
  it.runIf(process.platform === "win32")(
    "finds hoisted npm binaries in a non-default prefix and rejects project copies",
    () => {
      const vendor = join(
        "node_modules",
        "@openai",
        "codex-win32-x64",
        "vendor",
        "x86_64-pc-windows-msvc",
        "codex",
        "codex.exe",
      );
      const prefix = join(root, "custom global");
      file(join(p.cwd, vendor), "project");
      file(join(prefix, vendor), "fixture");
      expect(codexExecutable(p, { PATH: [p.cwd, prefix].join(delimiter) })).toBe(join(prefix, vendor));
    },
  );
  it.runIf(process.platform === "win32")(
    "converts only ordinary extended drive paths for external tools",
    () => {
      const ext = "\\\\?\\";
      expect(skillRoot(ext + "C:\\My Folder\\SomeCase")).toBe("C:\\My Folder\\SomeCase");
      for (const suffix of [
        "UNC\\server\\share",
        "C:\\name.\\file",
        "C:\\" + "a".repeat(260),
        "GLOBALROOT\\Device",
      ])
        expect(skillRoot(ext + suffix)).toBe(ext + suffix);
    },
  );
});

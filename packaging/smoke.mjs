import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "smol-toml";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { appServer } from "../dist/adapters/codex/rpc.js";
import { version, sha } from "../dist/beta/files.js";

const slug = "Skill-Orchestrator-" + version + "-win-x64";
const zip = resolve("release", slug + ".zip");
const base = realpathSync.native("dist");
const temp = mkdtempSync(join(base, "smoke-"));
const user = join(temp, "学生 A"),
  cwd = join(user, "我的项目"),
  codex = join(user, ".codex");
const home = join(user, ".skill-doctor");
const config = join(codex, "config.toml"),
  agents = join(codex, "AGENTS.md");
const environment = {
  HOME: user,
  USERPROFILE: user,
  CODEX_HOME: codex,
  SKILL_DOCTOR_NO_OPEN: "1",
  GIT_ALLOW_PROTOCOL: "none",
  GIT_TERMINAL_PROMPT: "0",
  HTTP_PROXY: "http://127.0.0.1:1",
  HTTPS_PROXY: "http://127.0.0.1:1",
  ALL_PROXY: "http://127.0.0.1:1",
  TEMP: temp,
  TMP: temp,
  TMPDIR: temp,
};
for (const key of ["SystemRoot", "ComSpec", "WINDIR", "PATHEXT", "PATH", "LANG"]) {
  if (process.env[key]) environment[key] = process.env[key];
}
const pluginSkill = join(codex, "plugins", "cache", "campus-local", "campus", "1.0.0", "skills", "invites");
const scriptSkill = join(cwd, ".agents", "skills", "campus-export");
const pluginName = "campus:invites";
const useHost = process.argv.includes("--host");
function setupUnified() {
  const file = (folder, name, contents) => {
    const path = join(folder, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  file(
    dirname(dirname(pluginSkill)),
    ".codex-plugin/plugin.json",
    JSON.stringify({ name: "campus", version: "1.0.0", skills: "./skills/" }),
  );
  file(
    pluginSkill,
    "SKILL.md",
    "---\nname: invites\ndescription: campus invitations to guest lectures\n---\nCAMPUS_PLUGIN_MARKER",
  );
  file(pluginSkill, "references/format.md", "CAMPUS_REFERENCE_MARKER");
  file(
    scriptSkill,
    "SKILL.md",
    "---\nname: campus-export\ndescription: export campus registrations\n---\nCAMPUS_SCRIPT_MARKER\nUse scripts/export.cjs with assets/columns.txt.",
  );
  file(scriptSkill, "scripts/export.cjs", "process.stdout.write('HOST_ONLY_SCRIPT_OUTPUT')");
  file(scriptSkill, "assets/columns.txt", "HOST_ONLY_ASSET");
}
async function unified(call) {
  for (const [query, name, marker] of [
    ["guest lectures invitations", pluginName, "CAMPUS_PLUGIN_MARKER"],
    ["campus registrations export", "campus-export", "CAMPUS_SCRIPT_MARKER"],
    ["安装技能", "skill-installer", "skill-installer"],
  ]) {
    const search = await call("search_skills", { query });
    assert.ok(search.ok, search.error?.code);
    const group = search.data.stages.find((g) => g.candidates.some((c) => c.name === name));
    assert.ok(group, name + " missing. " + search.data.warnings.join(" "));
    if (marker.startsWith("CAMPUS")) assert.ok(!JSON.stringify(search).includes(marker));
    const hits = group.candidates.filter((c) => c.name === name);
    assert.equal(hits.length, 1);
    const { id, revision, loading } = hits[0];
    assert.equal(loading, "managed");
    const args = { id, revision, stage: group.stage };
    const loaded = await call("load_skill", args);
    assert.ok(loaded.ok && loaded.data.content.includes(marker), name + " body");
    assert.doesNotMatch(JSON.stringify(loaded), /HOST_ONLY_|CAMPUS_REFERENCE_MARKER/);
    const repeated = await call("load_skill", args);
    assert.ok(repeated.data.reused && !repeated.data.content);
    const size = (r) => Buffer.byteLength(JSON.stringify(r));
    console.log(name, "first / replay JSON bytes", size(loaded), size(repeated));
    if (name === pluginName) {
      assert.equal(resolve(loaded.data.skill_root), pluginSkill);
      const ref = await call("load_skill", { ...args, resource: "references/format.md" });
      assert.equal(ref.data.content, "CAMPUS_REFERENCE_MARKER");
      assert.deepEqual(ref.data.available_resources, []);
    } else if (name === "campus-export") {
      assert.equal(resolve(loaded.data.skill_root), scriptSkill);
      for (const resource of ["scripts/export.cjs", "assets/columns.txt"]) {
        assert.ok(loaded.data.available_resources.some((f) => f.path === resource && !f.readable_via_mcp));
        assert.equal((await call("load_skill", { ...args, resource })).error.code, "INVALID_RESOURCE");
      }
      // The test harness acts as the authorized host for this fixed, harmless fixture only.
      const scriptPath = join(scriptSkill, "scripts", "export.cjs");
      assert.equal(
        execFileSync(process.execPath, [scriptPath], {
          cwd,
          env: environment,
          encoding: "utf8",
          windowsHide: true,
        }),
        "HOST_ONLY_SCRIPT_OUTPUT",
      );
    } else {
      assert.equal(hits[0].scope, "system");
      assert.ok(loaded.data.available_resources.some((f) => f.kind === "script" && !f.readable_via_mcp));
    }
  }
}
const original = [
  'model_provider = "localprobe"',
  'model = "gpt-5.4"',
  'web_search = "disabled"',
  "[model_providers.localprobe]",
  'name = "offline"',
  'base_url = "http://127.0.0.1:1"',
  'wire_api = "responses"',
  "[features]",
  "memories = false",
  "apps = false",
  "plugins = " + useHost,
  ...(useHost ? ['[plugins."campus@campus-local"]', "enabled = true"] : []),
  "shell_tool = false",
  "[projects." + JSON.stringify("\\\\?\\" + cwd) + "]",
  'trust_level = "trusted"',
].join("\r\n");
const rules = "原有规则\r\n保留这段内容。";
const text = (path) => readFileSync(path, "utf8");
const unpacked = join(user, slug);
function run(name, approve = true, location = unpacked, expected = 0) {
  const result = spawnSync(process.env.ComSpec, ["/d", "/c", name + ".cmd"], {
    cwd: location,
    env: environment,
    encoding: "utf8",
    input: approve ? "Y\r\n" : "\r\n",
    windowsHide: true,
    timeout: 30000,
  });
  assert.equal(result.status, expected, result.error?.message || result.stdout + result.stderr);
  console.log(
    name +
      (name === "Restore-Native"
        ? " OK"
        : expected
          ? " refused as expected"
          : approve
            ? " OK"
            : " cancelled"),
  );
  return result.stdout + result.stderr;
}
function setup(args, expected = 0, env = environment, location = unpacked) {
  const folder = join(location, "runtime");
  const result = spawnSync(join(folder, "node.exe"), [join(folder, "doctor.mjs"), "setup", ...args], {
    cwd, env, encoding: "utf8", windowsHide: true, timeout: 20000, stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.status, expected, result.error?.message || result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  const json = JSON.parse(result.stdout);
  assert.equal(json.ok, expected === 0);
  return json;
}
function rejectAmbiguousDirectories() {
  for (const variable of ["CODEX_HOME", "SKILL_DOCTOR_HOME"]) {
    const path = variable === "CODEX_HOME" ? codex : home;
    assert.match(path, /^[a-z]:\\/i);
    for (const value of [path.slice(2), path.slice(2).replaceAll("\\", "/"), "C:relative"]) {
      const env = { ...environment, [variable]: value };
      for (const args of [["plan"], ["apply", "managed", "--confirm", "0".repeat(64)]]) {
        assert.match(setup(args, 1, env).error, /绝对路径/);
        assert.equal(text(config), original);
        assert.equal(text(agents), rules);
        assert.ok(!existsSync(home));
      }
    }
  }
  console.log("Ambiguous Windows paths rejected before preflight or writes");
}
function legacyPathCheck(location) {
  const previousHome = join(user, "旧安装 M03");
  const absolute = { ...environment, SKILL_DOCTOR_HOME: previousHome };
  const relative = { ...absolute, SKILL_DOCTOR_HOME: previousHome.slice(2), CODEX_HOME: codex.slice(2) };
  assert.equal(resolve(previousHome.slice(2)), previousHome);
  const plan = setup(["plan"], 0, relative, location);
  assert.equal(plan.version, "0.4.0");
  const id = plan.choices.find((choice) => choice.mode === "managed").plan_id;
  setup(["apply", "managed", "--confirm", id], 0, relative, location);
  const state = join(previousHome, "installation.json");
  const runtime = join(previousHome, "app");
  assert.equal(JSON.parse(text(state)).locations.home, previousHome);
  assert.ok(existsSync(join(runtime, "node.exe")));
  const personal = join(previousHome, "skills", "keep.txt");
  writeFileSync(personal, "keep");
  const folder = join(unpacked, "runtime");
  const uninstall = (env) => spawnSync(join(folder, "node.exe"), [
    join(folder, "doctor.mjs"), "uninstall", "--confirmed",
  ], { cwd, env, encoding: "utf8", windowsHide: true, timeout: 30000 });
  const refused = uninstall(relative);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /绝对路径/);
  assert.ok(existsSync(state) && existsSync(join(runtime, "node.exe")));
  assert.equal(parse(text(config)).skills.include_instructions, false);
  const result = uninstall(absolute);
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.match(result.stdout, /已卸载/);
  assert.ok(!existsSync(state) && !existsSync(runtime));
  assert.equal(text(personal), "keep");
  assert.equal(text(config), original);
  assert.equal(text(agents), rules);
  console.log("0.4.0 root-relative installation recovered using full paths; app removed, personal files kept");
}
function applySetup(mode, plan = setup(["plan"])) {
  const choice = plan.choices.find((item) => item.mode === mode);
  assert.ok(choice.available, choice.reason);
  const applied = setup(["apply", mode, "--confirm", choice.plan_id]);
  assert.deepEqual(applied, setup(["verify"]));
  assert.equal(applied.version, version);
  assert.equal(applied.mode, mode);
  assert.equal(applied.session, "not_checked");
  assert.equal(applied.activation, "restart_and_new_chat");
}
async function assistantCheck() {
  const host = useHost && appServer(cwd, environment);
  let threadId;
  try {
    if (host) {
      await host.request("initialize", {
        clientInfo: { name: "doctor_install", version }, capabilities: { experimentalApi: true },
      });
      host.initialized();
      const started = await host.request("thread/start", {
        cwd, ephemeral: true, approvalPolicy: "never", sandbox: "read-only",
        modelProvider: "localprobe", allowProviderModelFallback: false,
      });
      assert.equal(started.thread.modelProvider, "localprobe");
      threadId = started.thread.id;
      const mounts = await host.request("mcpServerStatus/list", { threadId, limit: 40 });
      assert.ok(!mounts.data.some((entry) => entry.name === "skill_doctor"));
    }
    const first = setup(["plan"]);
    assert.equal(first.current_mode, "absent");
    assert.deepEqual(first.choices.map((option) => option.native_list), [false, true]);
    assert.ok(!JSON.stringify(first).includes("localprobe"));
    const id = first.choices[0].plan_id;
    for (const args of [
      ["apply"], ["apply", "managed"], ["apply", "compatible", "--confirm", id],
      ["apply", "unknown", "--confirm", id], ["apply", "managed", "--confirm", id, "--open"],
      ["verify"],
    ]) setup(args, 1);
    assert.ok(!existsSync(home));
    writeFileSync(agents, rules + "edit");
    setup(["apply", "managed", "--confirm", id], 1);
    assert.equal(text(agents), rules + "edit");
    assert.equal(text(config), original);
    writeFileSync(agents, rules);
    applySetup("managed", first);
    assert.ok(!existsSync(join(home, "overview.html")));
    assert.equal(parse(text(config)).skills.include_instructions, false);
    if (host) {
      const after = await host.request("mcpServerStatus/list", { threadId, limit: 40 });
      assert.ok(Array.isArray(after.data));
      console.log("Existing Codex thread responds after live setup, without a restart or model call");
    }
  } finally {
    if (host) await host.close();
  }
  if (useHost) {
    promptCheck(false, true);
    await hostCheck(true);
  }
  const same = setup(["plan"]);
  assert.equal(same.choices[0].change, false);
  const state = text(join(home, "installation.json"));
  applySetup("managed", same);
  assert.equal(text(join(home, "installation.json")), state);
  applySetup("compatible");
  assert.equal(parse(text(config)).skills?.include_instructions, undefined);
  run("Restore-Native", false);
  assert.equal(text(config), original);
  assert.equal(text(agents), rules);
  applySetup("compatible");
  run("Uninstall");
  assert.equal(text(config), original);
  assert.equal(text(agents), rules);
  console.log("Assistant preflight, cancellation, stale plan, both modes, verification and restore OK");
}

async function upgradeCheck(from, folder) {
  run(from.startsWith("0.1.") ? "Install" : "Managed", true, folder);
  const old = parse(text(config)).mcp_servers.skill_doctor;
  const log = join(home, "events.jsonl");
  const custom = join(home, "skills", "custom.txt");
  const prior = text(join(home, "installation.json"));
  const running = from === "0.3.1" && new Client({ name: "previous", version: from });
  try {
    if (running) {
      await running.connect(new StdioClientTransport({ ...old, cwd, env: { ...environment, ...old.env } }));
      assert.equal((await running.listTools()).tools.length, 2);
    }
    writeFileSync(log, "previous events\n");
    writeFileSync(custom, "existing user content");
    const plan = setup(["plan"]);
    assert.equal(plan.current_version, from);
    applySetup("managed", plan);
    assert.equal(parse(text(config)).skills.include_instructions, false);
    assert.match(text(agents), /## Skill Orchestrator/);
    assert.doesNotMatch(text(agents), /## Skill Doctor/);
    assert.equal(text(log), "previous events\n");
    assert.equal(text(custom), "existing user content");
    assert.notEqual(text(join(home, "installation.json")), prior);
    if (running) {
      const result = await running.callTool({ name: "search_skills", arguments: { query: "table-check" } });
      assert.ok(result.isError, "Old connection must not serve after upgrade");
      console.log("Live 0.3.1 MCP process retained, old tools invalidated");
    }
  } finally {
    if (running) await running.close();
  }
  run("Restore-Native", false, home);
  assert.equal(text(config), original);
  assert.equal(text(agents), rules);
  run("Uninstall", true, home);
  assert.ok(!existsSync(join(home, "app")));
  assert.ok(!existsSync(join(home, "Uninstall.cmd")));
  assert.equal(text(custom), "existing user content");
  console.log(from, "in-place upgrade, logs, personal files and restore OK");
}

async function cancelInstalledUninstall() {
  const child = spawn(process.env.ComSpec, ["/d", "/c", "Uninstall.cmd"], {
    cwd: home,
    env: environment,
    windowsHide: true,
    timeout: 30000,
  });
  let output = "",
    beforeAnswer;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (s) => {
    output += s;
    if (beforeAnswer === undefined && output.includes("继续请输入")) {
      beforeAnswer = readdirSync(temp).filter((name) => name.startsWith("SkillDoctor-"));
      child.stdin.end("\r\n");
    }
  });
  const result = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(result, 0);
  assert.deepEqual(beforeAnswer, []);
  assert.match(output, /已取消/);
  console.log("Installed uninstall prompt and cancellation: no temporary runtime");
}

async function exercise(call, managed = false) {
  for (const query of [
    "Fix a Java class bug",
    "Edit this JSON config file",
    "Check git status",
    "Use a hash map in Python",
    "Code review for my pull request",
  ]) {
    assert.deepEqual((await call("search_skills", { query })).data.stages, []);
  }
  // The first-use example should work without naming a skill.
  const sales = await call("search_skills", { query: "请帮我核对这份销售报表。产品 A 卖出 12 件，单价 50 元。产品 B 卖出 8 件，单价 80 元。报表合计 1,340 元。请列出复算过程和差额。", cwd: cwd.toLowerCase() });
  assert.equal(sales.ok, true);
  const review = sales.data.stages.find((s) => s.stage === "review");
  assert.equal(review?.candidates[0]?.name, "table-check");
  const check = review.candidates[0];
  const guide = await call("load_skill", { id: check.id, revision: check.revision, stage: review.stage });
  assert.ok(guide.ok && guide.data.content.includes("独立路径复算"));
  assert.equal((await call("search_skills", { query: "PPT", cwd: user })).error.code, "ACCESS_DENIED");
  const found = await call("search_skills", { query: "课堂汇报 PPT 大纲 验收 这句话不写入日志" });
  assert.equal(found.ok, true);
  if (managed) {
    const same = await call("search_skills", { query: "PPT" });
    assert.ok(same.data.reused && !same.data.stages);
  }
  for (const [stage, expected] of [
    ["planning", "class-talk"],
    ["review", "talk-review"],
  ]) {
    const { id, revision, name } = found.data.stages.find((s) => s.stage === stage).candidates[0];
    assert.equal(name, expected);
    const loaded = await call("load_skill", { id, revision, stage });
    assert.ok(loaded.ok && loaded.data.content.includes(expected));
    if (stage === "planning") assert.ok(loaded.data.next_stage_hints.some((h) => h.stage === "review"));
  }
  const local = await call("search_skills", { query: "zebracampus" });
  const candidate = local.data.stages.flatMap((g) => g.candidates).find((s) => s.scope === "project");
  assert.equal(candidate?.loading, managed ? "managed" : "native");
  if (managed) {
    if (useHost) await unified(call);
    const args = {
      id: candidate.id,
      revision: candidate.revision,
      stage: local.data.stages.find((g) => g.candidates.includes(candidate)).stage,
    };
    const focused = await call("search_skills", {
      query: "find notes",
      stage_queries: { implementation: "notes" },
    });
    assert.ok(focused.data.stages[0].candidates.some((c) => c.name === "zebracampus"));
    const replay = await call("search_skills", { query: "  ZebraCampus " });
    assert.ok(replay.data.reused && !replay.data.stages);
    const loaded = await call("load_skill", args);
    assert.match(loaded.data.content, /Native skill/);
    const repeat = await call("load_skill", args);
    assert.ok(repeat.data.reused && !repeat.data.content);
    assert.ok(Buffer.byteLength(JSON.stringify(repeat)) < Buffer.byteLength(JSON.stringify(loaded)));
    assert.ok(Buffer.byteLength(JSON.stringify(replay)) < Buffer.byteLength(JSON.stringify(local)));
    const fresh = await call("load_skill", { ...args, refresh: true });
    assert.equal(fresh.data.content, loaded.data.content);
    assert.ok((await call("search_skills", { query: "zebracampus", refresh: true })).data.stages.length);
  }
}

// Render the actual CLI input offline. Only boolean checks leave this process.
function promptCheck(native, doctor) {
  const result = spawnSync("codex", ["debug", "prompt-input", "Hello"], {
    cwd,
    env: environment,
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(result.status, 0, "Unable to inspect the local CLI prompt");
  assert.equal(result.stdout.includes("<skills_instructions>"), native, "native catalog");
  assert.equal(result.stdout.includes("zebracampus"), native, "project skill visibility");
  assert.equal(result.stdout.includes("## Skill Orchestrator"), doctor, "Doctor guidance");
  console.log("Offline prompt: native catalog", native, "Doctor", doctor);
}

async function hostCheck(managed = false) {
  // No turn/start, no auth file, no inference. Only inspect and exercise the registered MCP tools.
  const host = appServer(cwd, environment);
  try {
    const hello = await host.request("initialize", {
      clientInfo: { name: "doctor_smoke", version },
      capabilities: { experimentalApi: true },
    });
    host.initialized();
    const thread = await host.request("thread/start", {
      cwd,
      ephemeral: true,
      approvalPolicy: "never",
      sandbox: "read-only",
      modelProvider: "localprobe",
      allowProviderModelFallback: false,
    });
    assert.equal(thread.modelProvider, "localprobe");
    assert.ok(
      thread.instructionSources?.some((p) => resolve(p) === agents),
      "Global instructions not discovered",
    );
    const threadId = thread.thread.id;
    const mounts = await host.request("mcpServerStatus/list", { threadId, limit: 40 });
    const entry = mounts.data.find((m) => m.name === "skill_doctor");
    assert.deepEqual(Object.keys(entry?.tools ?? {}).sort(), ["load_skill", "search_skills"]);
    await exercise(
      async (tool, args) =>
        (
          await host.request("mcpServer/tool/call", {
            threadId,
            server: "skill_doctor",
            tool,
            arguments: args,
          })
        ).structuredContent.result,
      managed,
    );
    console.log("Codex", hello.userAgent.match(/\d+\.\d+\.\d+[^ ]*/)?.[0], "tools and scope OK");
  } finally {
    await host.close();
  }
}

async function uiCheck(managed = false) {
  const { launch } = await import("./browser.mjs");
  const browser = await launch();
  try {
    for (const width of [1280, 375]) {
      const ctx = await browser.newContext({ viewport: { width, height: 850 }, offline: true });
      const page = await ctx.newPage();
      page.setDefaultTimeout(3000);
      await page.goto(pathToFileURL(join(home, "overview.html")).href);
      if (managed && useHost) {
        const entries = await page.locator("article:visible b").allTextContents();
        assert.ok(entries.includes("skill-installer") && entries.includes(pluginName));
      } else assert.ok((await page.locator("article:visible").count()) >= 6);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.screenshot({ path: join(base, "panel-" + width + ".png") });
      await page.locator("input").fill("table-check");
      assert.equal(await page.locator("article:visible").count(), 1);
      await page.locator("nav button").nth(1).click();
      assert.ok(
        (await page.locator("article:visible").allTextContents()).some((t) => t.includes("正文已返回")),
      );
      await page.locator("nav button").nth(2).click();
      if (!managed || useHost) assert.match(await page.locator("section:visible").innerText(), /未发现/);
      await ctx.close();
    }
    console.log("Offline overview OK");
  } finally {
    await browser.close();
  }
}

try {
  assert.equal(sha(readFileSync(zip)), text(zip + ".sha256").split(" ")[0]);
  mkdirSync(codex, { recursive: true });
  mkdirSync(join(cwd, ".git"), { recursive: true });
  if (useHost) setupUnified();
  const project = join(cwd, ".agents", "skills", "zebracampus");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "SKILL.md"),
    "---\nname: zebracampus\ndescription: local notes\n---\nNative skill",
  );
  writeFileSync(config, original);
  writeFileSync(agents, rules);
  execFileSync("tar.exe", ["-xf", zip, "-C", user]);
  rejectAmbiguousDirectories();
  assert.doesNotMatch(run("Restore-Native", false), /请重启/);
  assert.doesNotMatch(run("Disable"), /请重启/);
  run("Install", false);
  assert.ok(!existsSync(home));
  const incomplete = join(temp, "partial");
  mkdirSync(incomplete);
  writeFileSync(join(incomplete, "Install.cmd"), text(join(unpacked, "Install.cmd")));
  assert.match(run("Install", true, incomplete, 1), /完整解压/);
  await assistantCheck();
  if (process.argv.includes("--legacy")) {
    const archives = process.env.SKILL_DOCTOR_TEST_ARCHIVES || "release";
    const oldSlug = "Skill-Doctor-0.1.0-win-x64";
    const oldZip = resolve(archives, oldSlug + ".zip");
    assert.equal(
      sha(readFileSync(oldZip)),
      "f3fcabee0ae826785823f7731c223dc98f804fcb86ef4b4d3fe0102be77e3e53",
    );
    execFileSync("tar.exe", ["-xf", oldZip, "-C", user]);
    writeFileSync(agents, "");
    run("Install", true, join(user, oldSlug));
    renameSync(join(user, oldSlug), join(temp, "old-unpacked"));
    writeFileSync(agents, text(agents).trim() + "\r\n新内容\r\n");
    writeFileSync(config, text(config) + "[history]\npersistence = 'none'\n");
    run("Uninstall");
    assert.equal(text(agents), "新内容\r\n");
    assert.equal(text(config), original + "\r\n[history]\npersistence = 'none'\n");
    assert.ok(!existsSync(join(home, "app")));
    writeFileSync(config, original);
    writeFileSync(agents, rules);
    console.log("0.1.0 removal using new package only, mixed EOL and trimmed markers OK");
    const previous = "Skill-Doctor-0.1.1-win-x64";
    const previousZip = resolve(archives, previous + ".zip");
    assert.equal(
      sha(readFileSync(previousZip)),
      "2211b4b85075171aaf909cbdf5db2e4ceb8a943ad6075cddb1b923cdcbf1d35b",
    );
    execFileSync("tar.exe", ["-xf", previousZip, "-C", user]);
    run("Install", true, join(user, previous));
    renameSync(join(user, previous), join(temp, "previous-unpacked"));
    run("Uninstall");
    assert.equal(text(config), original);
    assert.equal(text(agents), rules);
    assert.ok(!existsSync(join(home, "Open.cmd")));
    assert.ok(!existsSync(join(home, "app")));
    console.log("0.1.1 removal using new package only OK");
    const managedSlug = "Skill-Doctor-0.2.0-win-x64";
    const managedZip = resolve(archives, managedSlug + ".zip");
    assert.equal(
      sha(readFileSync(managedZip)),
      "8b6efa222852b1556dd26d5c9a1a392c432b8a23871c521ed1266138fa494f3e",
    );
    execFileSync("tar.exe", ["-xf", managedZip, "-C", user]);
    run("Managed", true, join(user, managedSlug));
    renameSync(join(user, managedSlug), join(temp, "managed-old"));
    assert.match(text(config), /# skill-doctor:catalog/);
    writeFileSync(config, text(config).replace(" # skill-doctor:catalog", ""));
    run("Restore-Native", false);
    assert.equal(text(config), original);
    assert.equal(text(agents), rules);
    run("Uninstall");
    assert.ok(!existsSync(join(home, "Uninstall.cmd")));
    assert.ok(!existsSync(join(home, "app")));
    console.log("0.2.0 recovery without catalog comment, old launchers removed");
    const priorSlug = "Skill-Doctor-0.2.1-win-x64";
    const priorZip = resolve(archives, priorSlug + ".zip");
    assert.equal(
      sha(readFileSync(priorZip)),
      "ec01c449a317e773e02d9c3120913edf520299f35374595592d499026d1cddca",
    );
    execFileSync("tar.exe", ["-xf", priorZip, "-C", user]);
    const explicit = "skills.include_instructions = true # keep\r\n" + original;
    writeFileSync(config, explicit);
    run("Managed", true, join(user, priorSlug));
    assert.equal(parse(text(config)).skills.include_instructions, false);
    writeFileSync(config, text(config).replace("false # keep", "true # keep"));
    run("Restore-Native", false);
    assert.equal(text(config), explicit);
    assert.equal(text(agents), rules);
    run("Uninstall");
    assert.ok(!existsSync(join(home, "Uninstall.cmd")));
    assert.ok(!existsSync(join(home, "app")));
    writeFileSync(config, original);
    console.log("0.2.1 manual true restored by new package, old launchers removed");
    const last = "Skill-Doctor-0.2.2-win-x64";
    const lastZip = resolve(archives, last + ".zip");
    assert.equal(
      sha(readFileSync(lastZip)),
      "ba0bf12ec028684705cb2ab521201c89aabb145b25b4eb9495a9599a8ff58c66",
    );
    execFileSync("tar.exe", ["-xf", lastZip, "-C", user]);
    run("Managed", true, join(user, last));
    run("Uninstall");
    assert.equal(text(agents), rules);
    assert.equal(text(config), original);
    assert.ok(!existsSync(join(home, "app")));
    console.log("0.2.2 managed protocol removed and original config preserved");
    const unifiedSlug = "Skill-Doctor-0.3.0-win-x64";
    const unifiedZip = resolve(archives, unifiedSlug + ".zip");
    assert.equal(
      sha(readFileSync(unifiedZip)),
      "0ad842b547fb9bf3074b317be11c17022ade376196c87cd8953023d08c9fb9de",
    );
    execFileSync("tar.exe", ["-xf", unifiedZip, "-C", user]);
    run("Managed", true, join(user, unifiedSlug));
    run("Restore-Native", false);
    assert.equal(text(agents), rules);
    assert.equal(text(config), original);
    run("Uninstall");
    assert.ok(!existsSync(join(home, "Uninstall.cmd")));
    assert.ok(!existsSync(join(home, "app")));
    console.log("0.3.0 managed routing and launcher removal verified");
    const lastRelease = "Skill-Doctor-0.3.1-win-x64";
    const published = resolve(archives, lastRelease + ".zip");
    assert.equal(sha(readFileSync(published)), "6f995c529170ecb8a2367fb6c1273bef8de6929e199e21478893db92f258d000");
    execFileSync("tar.exe", ["-xf", published, "-C", user]);
    run("Managed", true, join(user, lastRelease));
    run("Uninstall");
    assert.equal(text(config), original);
    assert.equal(text(agents), rules);
    assert.ok(!existsSync(join(home, "Uninstall.cmd")));
    const previousAssistant = "Skill-Doctor-0.4.0-win-x64";
    const previousAssistantZip = resolve(archives, previousAssistant + ".zip");
    assert.equal(sha(readFileSync(previousAssistantZip)), "f8ef5b9489bb3229b127e93d7761c50cc44f553576dc66f7b708d6c1e4484f33");
    execFileSync("tar.exe", ["-xf", previousAssistantZip, "-C", user]);
    legacyPathCheck(join(user, previousAssistant));
    for (const [from, folder] of [
      ["0.1.0", join(temp, "old-unpacked")],
      ["0.1.1", join(temp, "previous-unpacked")],
      ["0.2.0", join(temp, "managed-old")],
      ["0.2.1", join(user, priorSlug)],
      ["0.2.2", join(user, last)],
      ["0.3.0", join(user, unifiedSlug)],
      ["0.3.1", join(user, lastRelease)],
      ["0.4.0", join(user, previousAssistant)],
    ]) await upgradeCheck(from, folder);
  }
  run("Managed");
  assert.equal(parse(text(config)).skills.include_instructions, false);
  assert.match(text(agents), /独立托管/);
  run("Uninstall");
  assert.equal(text(config), original);
  assert.equal(text(agents), rules);
  assert.ok(!existsSync(join(home, "Restore-Native.cmd")));
  run("Install");
  assert.ok(existsSync(join(home, "skills")));
  const installed = text(config);
  const mcp = parse(installed).mcp_servers.skill_doctor;
  assert.equal(mcp.command, join(home, "app", "node.exe"));
  assert.deepEqual({ ...mcp.env }, { NODE_OPTIONS: "", NODE_PATH: "" });
  assert.match(text(agents), /## Skill Orchestrator/);
  run("Install");
  assert.equal(text(config), installed);
  const client = new Client({ name: "student", version });
  try {
    await client.connect(new StdioClientTransport({ ...mcp, cwd, env: { ...environment, ...mcp.env } }));
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
      "load_skill",
      "search_skills",
    ]);
    await exercise(
      async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent.result,
    );
    console.log("Packaged stdio client, search, load, hints and project discovery OK");
  } finally {
    await client.close();
  }
  if (process.argv.includes("--host")) await hostCheck();
  run("Open");
  assert.ok(!text(join(home, "events.jsonl")).includes("这句话不写入日志"));
  if (process.argv.includes("--ui")) await uiCheck();
  renameSync(unpacked, join(temp, "moved"));
  run("Managed", false, home);
  assert.equal(text(config), installed);
  if (process.argv.includes("--host")) promptCheck(true, true);
  run("Managed", true, home);
  assert.equal(parse(text(config)).skills.include_instructions, false);
  assert.match(text(join(home, "overview.html")), /独立托管/);
  const standalone = text(config);
  if (process.argv.includes("--host")) {
    promptCheck(false, true);
    await hostCheck(true);
  }
  if (process.argv.includes("--ui")) await uiCheck(true);
  const attached = new Client({ name: "student-managed", version });
  try {
    const current = parse(standalone).mcp_servers.skill_doctor;
    await attached.connect(
      new StdioClientTransport({ ...current, cwd, env: { ...environment, ...current.env } }),
    );
    const tool = async (name, args, thread = "test-thread") =>
      (await attached.callTool({ name, arguments: args, ...(thread ? { _meta: { threadId: thread } } : {}) }))
        .structuredContent.result;
    for (const spec of (await attached.listTools()).tools) {
      assert.match(spec.description, /refresh=true/);
      assert.match(spec.description, /Omit cwd/);
    }
    await exercise(tool, true);
    for (const thread of [null, null, "second-thread"]) {
      const hit = await tool("search_skills", { query: "zebracampus" }, thread);
      assert.ok(hit.data.stages.length);
      const { id, revision } = hit.data.stages[0].candidates[0];
      assert.match(
        (await tool("load_skill", { id, revision, stage: hit.data.stages[0].stage }, thread)).data.content,
        /Native skill/,
      );
    }
    if (useHost) {
      const find = async () =>
        (await tool("search_skills", { query: pluginName, refresh: true })).data.stages;
      const before = await find();
      const row = before.find((g) => g.candidates.some((c) => c.name === pluginName));
      const { id, revision } = row.candidates.find((c) => c.name === pluginName);
      writeFileSync(config, standalone.replace("enabled = true", "enabled = false"));
      assert.equal((await tool("load_skill", { id, revision, stage: row.stage })).error.code, "NOT_FOUND");
      assert.ok(!(await find()).flatMap((g) => g.candidates).some((c) => c.name === pluginName));
      writeFileSync(config, standalone);
      assert.ok((await find()).flatMap((g) => g.candidates).some((c) => c.name === pluginName));
      console.log("Live plugin disable, stale ID rejection and re-enable OK");
    }
    console.log("Thread isolation and full responses without threadId OK");
    const projectCfg = join(cwd, ".codex", "config.toml");
    mkdirSync(dirname(projectCfg), { recursive: true });
    const isolated = standalone.replace('trust_level = "trusted"', 'trust_level = "untrusted"');
    assert.notEqual(isolated, standalone);
    writeFileSync(config, isolated);
    for (const contents of ['[[skills.config]]\nname="class-talk"\nenabled=false', "[broken"]) {
      writeFileSync(projectCfg, contents);
      const hits = await tool("search_skills", { query: "class-talk", refresh: true });
      assert.ok(
        hits.ok && hits.data.stages.flatMap((g) => g.candidates).some((c) => c.name === "class-talk"),
      );
    }
    writeFileSync(projectCfg, "# restored fixture");
    writeFileSync(config, standalone);
    console.log("Packaged MCP ignores disabled skills and malformed config in an untrusted project");
    run("Restore-Native", false, home);
    assert.equal(text(config), original);
    assert.equal(text(agents), rules);
    assert.match(text(join(home, "overview.html")), /原生模式/);
    assert.equal((await tool("search_skills", { query: "PPT" })).error.code, "ACCESS_DENIED");
    if (process.argv.includes("--host")) promptCheck(true, false);
    run("Managed", true, home);
    assert.equal(text(config), standalone);
    assert.equal((await tool("search_skills", { query: "PPT" })).error.code, "ACCESS_DENIED");
  } finally {
    await attached.close();
  }
  run("Enable", true, home);
  assert.equal(text(config), installed);
  console.log("Managed mode, duplicate suppression, recovery, native restore and stale client isolation OK");
  const log = join(home, "events.jsonl");
  writeFileSync(log, text(log) + '{}\n{"broken":');
  const validRules = text(agents);
  writeFileSync(agents, validRules.replace("search_skills", "personal change"));
  run("Open", true, home);
  assert.match(text(join(home, "overview.html")), /配置需检查/);
  assert.match(text(join(home, "overview.html")), /正文已返回/);
  run("Disable", true, home, 1);
  run("Uninstall", true, home, 1);
  assert.equal(text(config), installed);
  writeFileSync(agents, validRules);
  run("Disable", true, home);
  assert.match(text(join(home, "overview.html")), /Enable\.cmd/);
  assert.equal(text(config), original);
  assert.equal(text(agents), rules);
  run("Enable", true, home);
  assert.equal(text(config), installed);
  await cancelInstalledUninstall();
  assert.equal(text(config), installed);
  const done = run("Uninstall", true, home);
  assert.doesNotMatch(done, /。。|batch file cannot be found/i);
  assert.match(done, /已卸载/);
  assert.ok(!readdirSync(temp).some((name) => name.startsWith("SkillDoctor-")));
  assert.equal(text(config), original);
  assert.equal(text(agents), rules);
  for (const file of [
    "app",
    "events.jsonl",
    "overview.html",
    "installation.json",
    "Managed.cmd",
    "Restore-Native.cmd",
    "Uninstall.cmd",
    "Disable.cmd",
    "Enable.cmd",
    "Open.cmd",
  ])
    assert.ok(!existsSync(join(home, file)));
  assert.ok(existsSync(join(project, "SKILL.md")));
  assert.ok(existsSync(join(home, "skills")));
  console.log("Installed launchers work without an unpacked ZIP. Restored originals byte-for-byte.");
} finally {
  if (dirname(temp) === base && temp.startsWith(join(base, "smoke-")))
    rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}

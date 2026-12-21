import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { hostInventory } from "./host.js";
import { scan } from "./catalog.js";
import { dir, info, optional, paths, replace, version, type Paths } from "./files.js";
import { manage, registration, status } from "./install.js";
import { overview } from "./panel.js";
import { history, runtime, serve } from "./runtime.js";

async function inventory(p: Paths, managed = false) {
  if (!managed) return scan(p);
  const host = hostInventory(p);
  try {
    return scan(p, true, undefined, await host.list());
  } finally {
    await host.close();
  }
}

async function panel(p: Paths, open: boolean) {
  if (!dir(p.home) || !dir(p.codex)) throw Error("请检查本机安装和 Codex 目录。");
  const warnings: string[] = [];
  const state = status(p, warnings);
  if (state === "未安装") throw Error("请先解压并运行 Install.cmd。");
  let inv;
  try {
    inv = await inventory(p, state === "独立托管");
  } catch {
    // Never bypass exclusions when a configuration file cannot be read.
    inv = { skills: [], issues: ["无法核对禁用项，本次已跳过扫描。请检查 Codex 配置。"], generation: "" };
  }
  inv.issues.unshift(...warnings);
  let events: ReturnType<typeof history> = [];
  try {
    events = history(p);
  } catch {
    inv.issues.push("无法读取调用记录，请检查 events.jsonl 的大小、编码和权限。");
  }
  const html = overview(state, inv, events);
  replace(p.panel, optional(p.panel), html);
  console.log(
    "配置" + state + " · " + inv.skills.length + " 个技能 · " + inv.issues.length + " 条提示\n" + p.panel,
  );
  if (open && process.platform === "win32") {
    const child = spawn(join(process.env.SystemRoot ?? "C:\\Windows", "explorer.exe"), [p.panel], {
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => console.log("请在浏览器中打开上方 HTML 文件。"));
    child.unref();
  }
}

async function confirm(action: string, p: Paths) {
  console.log("\nSkill Doctor  " + version + "   ·   Windows 内测版\n");
  console.log("Codex 目录     " + p.codex + "\n本机数据       " + p.home);
  if (action === "managed") {
    console.log("\n将安装或切换至独立托管，备份 Codex 配置和指令，关闭当前用户的自动技能列表。");
    console.log(
      "按需提供个人、受信项目、已启用插件和系统技能。将启动本机 codex.exe 核对技能清单，相关内容和路径会进入模型上下文。",
    );
    console.log(
      "保留原文件和最近 200 条推荐与读取记录。脚本和工具由 Codex 按权限使用。清单不可用时跳过插件和系统技能。",
    );
    console.log("退出 Codex 后运行 Restore-Native.cmd 可撤掉集成并恢复原设置。");
  } else if (action === "install" || action === "enable") {
    console.log("\n将备份并追加 Codex MCP 配置和全局指令，保留原有技能。");
    console.log("在本机索引技能，记录最近 200 条推荐和读取结果。不会记录任务原文。");
    console.log("使用时，Codex 会将相关技能信息发给所选模型。请仅安装可信来源的包。");
  } else if (action === "disable") {
    console.log("\n将恢复原生模式，撤掉 Doctor 配置和指令，恢复原有技能列表设置，保留程序与记录。");
  } else {
    console.log("\n将卸载 Skill Doctor 并清除本机概览和调用记录，保留个人技能与配置备份。");
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test(
      (await rl.question("\n请先退出 Codex。继续请输入 Y 并回车，直接回车取消  ")).trim(),
    );
  } finally {
    rl.close();
  }
}

async function main() {
  const [request, ...args] = process.argv.slice(2);
  const cmd = request === "restore" ? "disable" : request;
  if (cmd === "serve") {
    if (args.length !== 3) throw Error("请使用 Install.cmd 注册服务。");
    return serve(paths(args[0], args[1], args[2]));
  }
  const local = paths();
  const admin = { ...local, cwd: local.user };
  if (request === "confirm-uninstall") {
    if (await confirm("uninstall", admin)) process.exitCode = 10;
    else console.log("已取消，未修改设置。");
    return;
  }
  if (
    cmd === "install" ||
    cmd === "managed" ||
    cmd === "enable" ||
    cmd === "disable" ||
    cmd === "uninstall"
  ) {
    if (!import.meta.filename.endsWith(".mjs")) throw Error("请从完整的 Windows 安装包启动管理操作。");
    const confirmed = request === "restore" || (cmd === "uninstall" && args.includes("--confirmed"));
    if (!confirmed && !(await confirm(cmd, admin))) {
      console.log("已取消，未修改设置。");
      return;
    }
    const result = manage(admin, cmd);
    if (result === "未安装") return console.log("未安装，无需操作。");
    console.log(
      "\n" +
        (cmd === "disable" && result === "已停用" ? "已恢复原生模式" : result) +
        "。请重启 Codex 并使用新对话。",
    );
    if (cmd !== "uninstall" && info(admin.state)) {
      try {
        await panel(admin, args.includes("--open") && cmd !== "disable");
      } catch {
        console.warn("配置已保存，但概览生成失败。请运行 Open.cmd 检查。");
      }
    }
    return;
  }
  if (cmd === "overview") return panel(admin, args.includes("--open"));
  if (cmd === "status") return console.log(status(admin));
  if (cmd === "history") return console.log(JSON.stringify(history(admin), null, 2));
  if (cmd === "search") {
    const managed = registration(local)?.managed;
    const inv = await inventory(local, managed);
    const out = runtime(local, false, () => inv, managed).search({ query: args.join(" ") });
    if (!out.result.ok) throw Error(out.result.error.message);
    return console.log(JSON.stringify(out.result.data, null, 2));
  }
  if (cmd === "audit" || cmd === "list") {
    const { skills, issues } = await inventory(local, registration(local)?.managed);
    console.log(
      JSON.stringify(
        {
          skills: skills.map(({ name, stage, source, loading, tier }) => ({
            name,
            stage,
            source,
            loading,
            tier,
          })),
          issues,
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log("Skill Doctor " + version + "  |  audit · search <关键词> · status · history · overview");
  if (cmd) process.exitCode = 1;
}

main().catch((e: unknown) => {
  const message =
    e instanceof Error &&
    /^[\u4e00-\u9fffA-Za-z_.]+[ \u4e00-\u9fff]/u.test(e.message) &&
    !("code" in e) &&
    e.name === "Error"
      ? e.message
      : "操作未完成，请检查文件是否被占用、目录权限和安装包完整性。";
  console.error("Skill Doctor · " + message);
  process.exitCode = 1;
});

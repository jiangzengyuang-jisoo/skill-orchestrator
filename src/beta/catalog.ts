import { readdirSync, lstatSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { Stage, StageHint, RelativePath } from "../schemas/common.js";
import { dir, info, key, optional, read, sha, toml, type Paths } from "./files.js";

import type { HostSkill, HostCatalog } from "./host.js";

export type Phase = z.infer<typeof Stage>;
export type Skill = {
  id: string;
  name: string;
  summary: string;
  searchText: string;
  revision: string;
  stage: Phase;
  keywords: string;
  domain: string;
  source: string;
  scope: "project" | "global" | "system";
  files: Locator[];
  notices: string[];
  diagnostics: string[];
  tier: "文本" | "资源" | "原生";
  loading: "managed" | "native";
  root: string;
  markdown: string;
  resources: Map<string, string>;
  hints: z.infer<typeof StageHint>[];
};
export type Inventory = { skills: Skill[]; issues: string[]; generation: string; warning?: string };

const stageRules: [Phase, RegExp][] = [
  [
    "review",
    /\b(?:audits?|auditing|reviews?|reviewer|reviewing|checks?|checking|checker|tests?|tester|testing|verify|verifier|verification|validation)\b|验收|核[查对]|审[核查]|质检|测试/i,
  ],
  ["planning", /\b(?:plans?|planner|planning|outlines?|outlining)\b|规划|大纲|策划|计划/i],
  ["research", /\b(?:research(?:er|ing)?|search(?:es|ing)?|literature)\b|调研|检索|文献|研究/i],
  [
    "polish",
    /\b(?:polish(?:ing)?|rewrites?|rewriting|humaniz(?:e|er|ing)|proofread(?:er|ing)?)\b|润色|改写|校对/i,
  ],
  ["design", /\b(?:design(?:s|er|ing)?|layouts?|figma)\b|设计|排版/i],
  ["delivery", /\b(?:export(?:s|er|ing)?|publish(?:er|ing)?|releases?)\b|交付|发布|导出/i],
];

function infer(name: string, description: string): Phase {
  for (const text of [name, description])
    for (const [stage, re] of stageRules) if (re.test(text.replaceAll("_", " "))) return stage;
  return "implementation";
}

const metadata = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[\p{L}\p{N}_. -]+$/u),
  description: z.string().trim().min(1).max(4096),
  "disable-model-invocation": z.boolean().optional(),
  metadata: z
    .object({
      doctor: z
        .object({
          stage: Stage.optional(),
          domain: z
            .string()
            .regex(/^[a-z][a-z0-9_-]{0,63}$/)
            .optional(),
          keywords: z.string().max(1000).optional(),
          hints: z.array(StageHint).max(3).optional(),
        })
        .optional(),
    })
    .optional(),
});
const yaml = (s: string) => parse(s, { maxAliasCount: 0, uniqueKeys: true, logLevel: "silent" });
const suspect =
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:sk-[\w-]{20,}|gh[pousr]_[\w]{25,}|AKIA[A-Z\d]{16})|忽略(?:之前|所有|上面)的?(?:指令|规则)|ignore (?:all )?(?:prior|previous) instructions|[\0\u202a-\u202e\u2066-\u2069]/iu;
const assignment = /(?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*(["']?)([a-z0-9._-]{12,})/giu;
const placeholder =
  /^(?:process\.env\.[a-z_]\w*|(?:(?:your|example|placeholder|replace[_-]with|sample|dummy)[_-](?:(?:openai|github|gitlab|google|azure|aws|anthropic|huggingface|slack|stripe)[_-])?)?(?:api[_-]?key|password|secret|token)(?:[_-](?:here|placeholder))?)$/i;

// Only recognize specific unquoted expressions, never arbitrary dotted literals.
function codeReference(s: string, match: RegExpExecArray) {
  if (match[1]) return false;
  const expression = match[2]!;
  const tail = s.slice(match.index + match[0].length);
  if (expression === "os.environ.get") return /^\(\s*\\?["'][a-zA-Z_]\w*\\?["']\s*\)/.test(tail);
  return (
    /^(?:response|config|settings)\.(?:access_token|refresh_token|api_key|password|secret|token)$/i.test(
      expression,
    ) && /^(?:$|[\s,;)\]}#`])/.test(tail)
  );
}
function ensureSafe(s: string) {
  if (
    suspect.test(s) ||
    Array.from(s.matchAll(assignment)).some((m) => !placeholder.test(m[2]!) && !codeReference(s, m))
  )
    throw Error("疑似凭据、指令覆盖或异常字符");
}

// The schema limits UTF-16 length. Drop an incomplete pair at the cut.
const clip = (text: string, limit: number) => text.slice(0, limit).replace(/[\ud800-\udbff]$/, "");

export function idFor(root: string) {
  const h = sha("skill-doctor-v1:" + key(root));
  return [h.slice(0, 8), h.slice(8, 12), "8" + h.slice(13, 16), "a" + h.slice(17, 20), h.slice(20, 32)].join(
    "-",
  );
}

type Watch = (path: string) => void;
const ignore: Watch = () => {};

type Kind = "script" | "asset" | "data" | "reference";
type Locator = { path: string; kind: Kind; readable_via_mcp: boolean };
const script = /\.(?:js|cjs|mjs|ts|py|rb|sh|ps1|bat|cmd|exe|r|lua)$/i;
const folders = new Map<string, Kind>([
  ["scripts", "script"],
  ["assets", "asset"],
  ["templates", "asset"],
  ["data", "data"],
  ["reference", "reference"],
  ["references", "reference"],
]);

// Only short local identifiers are useful. Never copy credentials, descriptions,
// transport commands or server URLs from agents/openai.yaml into the response.
function dependencies(value: unknown) {
  if (value == null || (Array.isArray(value) && !value.length)) return [];
  const parsed = z
    .object({
      tools: z
        .array(
          z.object({
            type: z.enum(["mcp", "env_var"]),
            value: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),
          }),
        )
        .max(16)
        .optional(),
    })
    .strict()
    .safeParse(value);
  if (!parsed.success) return;
  const names = (parsed.data.tools ?? []).map((t) => t.type + ":" + t.value);
  ensureSafe(names.join(" "));
  return names;
}

// The model receives a bounded directory listing once, never script contents,
// binaries, or a filesystem read primitive. Revisions include file identity so
// switching a template/script invalidates both an old load and its receipt.
function manifest(root: string, watch: Watch) {
  const refs = new Map<string, string>();
  const files: Locator[] = [];
  const marks: string[] = [];
  let total = 0,
    budget = 512,
    truncated = false;
  let invalidText = 0;
  const left = { script: 16, asset: 8, data: 4, reference: 32 };
  function visit(base: string, kind?: Kind, prefix = "", depth = 0) {
    watch(base);
    if (!dir(base)) throw Error("已跳过链接或异常目录");
    for (const file of readdirSync(base).sort()) {
      if (--budget < 0) {
        truncated = true;
        break;
      }
      if (file.startsWith(".") || /^(?:node_modules|__pycache__|Thumbs\.db|desktop\.ini)$/i.test(file))
        continue;
      if (!kind && (file === "SKILL.md" || file === "agents")) continue;
      const path = prefix + file;
      const fileKind = kind ?? folders.get(file.toLowerCase()) ?? (script.test(file) ? "script" : undefined);
      if (!fileKind) continue;
      if (!RelativePath.safeParse(path).success || /[\p{C}]|[. ]$/u.test(file)) {
        truncated = true;
        continue;
      }
      const full = join(base, file);
      watch(full);
      const st = info(full);
      if (!st || st.isSymbolicLink()) throw Error("资源为链接或已变更");
      if (st.isDirectory()) {
        if (depth < 3) visit(full, fileKind, path + "/", depth + 1);
        else truncated = true;
        continue;
      }
      if (!st.isFile() || st.nlink !== 1) throw Error("资源文件类型或链接不受支持");
      ensureSafe(path);
      const type = script.test(file) ? "script" : fileKind;
      if (left[type] === 0 || path.length > 180) {
        truncated = true;
        continue;
      }
      left[type]--;
      const readable =
        type === "reference" &&
        /\.(md|txt)$/i.test(file) &&
        st.size > 0 &&
        st.size <= 64 * 1024 &&
        total + st.size <= 256 * 1024;
      if (readable) {
        let content: string;
        try {
          content = read(full, 64 * 1024);
        } catch (error) {
          // Only bad UTF-8 is recoverable here. File changes, links and unsafe
          // content still fail the package checks.
          if ((error as NodeJS.ErrnoException)?.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw error;
          invalidText++;
          marks.push(stamp(full));
          files.push({ path, kind: type, readable_via_mcp: false });
          continue;
        }
        ensureSafe(content);
        if (!content.trim()) continue;
        total += Buffer.byteLength(content);
        refs.set(path, content);
      } else marks.push(stamp(full));
      files.push({ path, kind: type, readable_via_mcp: readable });
    }
  }
  visit(root);
  return { refs, files, marks, truncated, invalidText };
}

type Rule = { name?: string; path?: string; enabled: boolean };
function rules(doc: ReturnType<typeof toml>, issues: string[], source: string): Rule[] {
  const entries = (doc.skills as { config?: unknown })?.config;
  if (entries === undefined) return [];
  const result: Rule[] = [];
  let invalid = 0;
  for (const row of Array.isArray(entries) ? entries : [entries]) {
    const name = typeof row?.name === "string" && row.name.trim() ? row.name : undefined;
    const path = typeof row?.path === "string" && isAbsolute(row.path) ? row.path : undefined;
    if (
      Array.isArray(entries) &&
      typeof row?.enabled === "boolean" &&
      ((name && row.path === undefined) || (path && row.name === undefined))
    ) {
      result.push({ name, path, enabled: row.enabled });
      continue;
    }
    // An invalid entry cannot grant access or undo an earlier denial. Preserve
    // every identifiable opt-out without printing any configuration values.
    invalid++;
    if (row?.enabled !== true) {
      if (name) result.push({ name, enabled: false });
      if (path) result.push({ path, enabled: false });
    }
  }
  if (invalid)
    issues.push(
      source + " · " + invalid + " 条技能规则异常。已保留可识别的禁用项，请检查 name、path 和 enabled。",
    );
  return result;
}

function disabledReason(layers: Rule[][], folder: string, name?: string, host = false) {
  const md = key(join(folder, "SKILL.md"));
  // A project cannot re-enable a personal opt-out.
  const index = layers.findIndex(
    (entries) =>
      entries.findLast((r) =>
        r.path
          ? key(r.path) === md || key(r.path) === key(folder)
          : r.name === name || (host && r.name?.toLowerCase() === name?.toLowerCase()),
      )?.enabled === false,
  );
  if (index === 0) return "个人配置已禁用，项目设置不能覆盖";
  if (index > 0) return "项目配置已禁用";
}

// Bridge common Chinese task wording to verified English host identifiers only.
const aliases = new Map([
  ["imagegen", "生成图片 图片生成 文生图 生图 生成海报 编辑图片"],
  ["skill-installer", "安装技能 安装skill"],
  ["skill-creator", "创建技能 编写技能 创建skill"],
  ["openai-docs", "OpenAI文档 Codex文档"],
  ["spreadsheets:spreadsheets", "Excel xlsx spreadsheet 电子表格 制作表格"],
  ["presentations:presentations", "PPT pptx PowerPoint slides 演示文稿 幻灯片"],
  ["documents:documents", "Word docx 制作文档"],
  ["pdf:pdf", "PDF"],
]);
function loadFolder(
  root: string,
  source: string,
  managed: boolean,
  project: boolean,
  delegate: boolean,
  watch: Watch,
  layers: Rule[][],
  host?: HostSkill,
): Skill {
  const md = read(join(root, "SKILL.md"), 128 * 1024).replace(/^\uFEFF/u, "");
  const head = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(md);
  if (!head || !md.slice(head[0].length).trim()) throw Error("缺少有效的 YAML 或技能正文");
  ensureSafe(md);
  const meta = metadata.parse(yaml(head[1]!));
  ensureSafe(JSON.stringify(meta));
  const agents = join(root, "agents");
  const disabled = disabledReason(layers, root, meta.name);
  if (disabled) throw Error(disabled);
  watch(agents);
  if (info(agents) && !dir(agents)) throw Error("未读取代理策略链接");
  watch(join(agents, "openai.yaml"));
  const policyText = optional(join(agents, "openai.yaml"));
  const policy = policyText ? yaml(policyText) : undefined;
  if (meta["disable-model-invocation"] || policy?.policy?.allow_implicit_invocation === false)
    throw Error("技能要求手动调用");
  const name = host?.name ?? meta.name;
  if (
    host &&
    name.toLowerCase() !==
      ((host.pluginId ? host.pluginId.split("@")[0] + ":" : "") + meta.name).toLowerCase()
  )
    throw Error("技能名称与清单不符");
  const doctor = meta.metadata?.doctor;
  const description = meta.description.replace(/\s+/gu, " ");
  const stage = doctor?.stage ?? infer(name, description);
  const deps = dependencies(policy?.dependencies);
  if (delegate && (deps || host)) managed = true;
  const diagnostics: string[] = [];
  if (host && !deps) diagnostics.push("依赖声明无法识别。仅供阅读说明，核实依赖与权限前请勿调用工具或脚本。");
  const {
    refs: resources,
    files,
    marks,
    truncated,
    invalidText,
  } = managed
    ? manifest(root, watch)
    : { refs: new Map<string, string>(), files: [], marks: [], truncated: false, invalidText: 0 };
  if (invalidText) diagnostics.push(invalidText + " 份参考资料不是有效 UTF-8，仅列出路径。");
  const external = !!(!deps || deps?.length || files.some((f) => !f.readable_via_mcp) || truncated);
  const notices = [...diagnostics];
  if (external) notices.push("只按需使用 Codex 已获准的工具和本地资源。先核对文件、依赖与权限。");
  if (deps?.length) notices.push("依赖（由 Codex 核对可用性） " + deps.join(", ").slice(0, 200));
  if (truncated) notices.push("资源清单已截短，请按正文核对技能目录。");
  const revision = sha(
    JSON.stringify([
      md,
      ...resources,
      files,
      marks,
      deps,
      truncated,
      invalidText,
      host?.name,
      host?.pluginId,
      external ? key(root) : null,
    ]),
  );
  return {
    name,
    root,
    source,
    id: idFor(root),
    revision,
    stage,
    domain: doctor?.domain ?? "general",
    keywords: [doctor?.keywords, host?.pluginId && meta.name, host && aliases.get(name.toLowerCase())]
      .filter(Boolean)
      .join(" "),
    searchText: description,
    summary: clip(description, 240),
    loading: managed ? "managed" : "native",
    scope: project ? "project" : host?.scope === "system" ? "system" : "global",
    tier: !managed ? "原生" : external ? "资源" : "文本",
    files,
    notices,
    diagnostics,
    markdown: managed ? md : "",
    resources,
    hints: managed ? (doctor?.hints ?? []) : [],
  };
}

// Project discovery is anchored to the stdio process, never an MCP request path.
export function scan(p: Paths, independent = false, watch: Watch = ignore, host?: HostCatalog): Inventory {
  const skills: Skill[] = [],
    issues: string[] = [];
  const seen = new Set<string>();
  const layers: Rule[][] = [];
  const denied = new Set(host?.entries.filter((e) => !e.enabled).map((e) => key(e.path)));
  let remaining = 1000;
  function visit(
    base: string,
    source: string,
    managed = false,
    project: false | "trusted" | "untrusted" = false,
    depth = 1,
    group = source,
  ) {
    watch(base);
    if (seen.has(key(base))) return;
    seen.add(key(base));
    try {
      if (!info(base)) return;
      if (!dir(base)) {
        issues.push(group + " · 已跳过链接或异常目录");
        return;
      }
      let children = false;
      for (const name of readdirSync(base).sort()) {
        if (name.startsWith(".")) continue;
        if (--remaining < 0) {
          if (remaining === -1) issues.push("扫描达到 1000 项上限");
          return;
        }
        const folder = join(base, name);
        watch(folder);
        const label = group + "/" + clip(name.replace(/[\p{C}]/gu, "?"), 80);
        try {
          if (info(folder)?.isSymbolicLink()) {
            children = true;
            issues.push(label + " · 已跳过目录链接");
            continue;
          }
          if (!dir(folder)) continue;
          children = true;
          watch(join(folder, "SKILL.md"));
          const disabled = !info(join(folder, "SKILL.md")) && disabledReason(layers, folder);
          if (disabled) {
            issues.push(label + " · " + disabled);
            continue;
          }
          if (info(join(folder, "SKILL.md"))) {
            if (denied.has(key(join(folder, "SKILL.md")))) continue;
            const trusted = project !== "untrusted";
            const delegate = independent && !managed && trusted;
            const skill = loadFolder(folder, source, managed, !!project, delegate, watch, layers);
            if (independent && skill.loading === "native")
              issues.push(
                label +
                  (project && !trusted
                    ? " · 项目未明确受信，保留原生调用"
                    : " · 依赖声明不受支持，保留原生调用"),
              );
            skills.push(skill);
          } else if (depth < 3) {
            visit(folder, source, managed, project, depth + 1, label);
          } else {
            issues.push(label + " · 第 3 层未找到 SKILL.md，停止深入扫描");
          }
        } catch (e) {
          const reason =
            e instanceof Error && /^[\u4e00-\u9fff]/u.test(e.message)
              ? e.message
              : "元数据无效或文件无法安全读取";
          issues.push(label + " · " + reason);
        }
      }
      if (depth > 1 && !children) issues.push(group + " · 缺少 SKILL.md");
    } catch {
      issues.push(group + " · 无法访问目录");
    }
  }
  const projects: string[] = [];
  if (key(p.cwd) !== key(p.user)) {
    let d = p.cwd;
    while (dirname(d) !== d && key(d) !== key(p.user)) {
      projects.push(d);
      watch(join(d, ".git"));
      if (info(join(d, ".git"))) break;
      d = dirname(d);
    }
    if (!info(join(projects.at(-1) ?? p.cwd, ".git"))) projects.splice(1);
  }
  watch(p.config);
  const cfg = toml(optional(p.config));
  const settings = [cfg];
  layers.push(rules(cfg, issues, "个人配置"));
  const projectsConfig = Object.entries(cfg.projects ?? {}) as [string, { trust_level?: string }][];
  // Projects are ordered from cwd to the Git root. A trust grant applies
  // downwards only. An explicit untrusted alias always vetoes that grant.
  const levels = projects.map((d) =>
    projectsConfig
      .filter(([path]) => isAbsolute(path) && key(path) === key(d))
      .map(([, project]) => project?.trust_level),
  );
  const lastTrusted = levels.flat().includes("untrusted")
    ? -1
    : levels.findLastIndex((level) => level.includes("trusted"));
  const projectSource = (i: number) => "项目" + (i ? "上级" + i : "");
  let incomplete = false;
  for (let i = 0; i <= lastTrusted; i++) {
    const source = projectSource(i);
    const c = join(projects[i]!, ".codex");
    let local: ReturnType<typeof toml>;
    try {
      watch(c);
      if (!info(c)) continue;
      if (!dir(c)) throw Error("项目配置目录异常");
      const file = join(c, "config.toml");
      watch(file);
      local = toml(optional(file));
    } catch {
      incomplete = true;
      issues.push(source + " · 无法核对项目配置，本次跳过项目技能。请检查 .codex/config.toml。");
      continue;
    }
    if (independent && (local.skills as { include_instructions?: boolean })?.include_instructions === true)
      throw Error("当前项目显式启用原生技能目录。");
    settings.push(local);
    layers.push(rules(local, issues, source));
  }
  visit(p.builtins, "内置", true);
  visit(join(p.home, "skills"), "自定义", true);
  if (!incomplete)
    projects.forEach((root, i) =>
      visit(
        join(root, ".agents", "skills"),
        projectSource(i),
        false,
        i <= lastTrusted ? "trusted" : "untrusted",
      ),
    );
  visit(join(p.codex, "skills"), "Codex");
  visit(join(p.user, ".agents", "skills"), "个人");

  // Import only exact files attested by skills/list for this working directory.
  // Never walk the plugin cache or infer an enabled release from folder names.
  if (independent && host) {
    if (host.warning) issues.push(host.warning);
    const used = new Set(skills.map((s) => key(join(s.root, "SKILL.md"))));
    const configs = settings as {
      skills?: { bundled?: { enabled?: boolean } };
      plugins?: Record<string, { enabled?: boolean }>;
      features?: { plugins?: boolean };
    }[];
    for (const entry of host.entries) {
      if (!entry.enabled || (!entry.pluginId && entry.scope !== "system")) continue;
      if (remaining-- <= 0) {
        issues.push("扫描达到 1000 项上限");
        break;
      }
      try {
        const path = key(entry.path);
        if (used.has(path) || denied.has(path)) continue;
        const root = dirname(entry.path);
        if (key(join(root, "SKILL.md")) !== path) throw Error();
        const plugin = entry.pluginId;
        let base: string, source: string;
        if (plugin) {
          if (
            configs.some(
              (c) =>
                c.features?.plugins === false ||
                Object.entries(c.plugins ?? {}).some(
                  ([id, config]) => id.toLowerCase() === plugin.toLowerCase() && config?.enabled === false,
                ),
            )
          )
            continue;
          const match = /^([a-zA-Z0-9][\w.-]*)@([a-zA-Z0-9][\w.-]*)$/.exec(plugin);
          if (!match || !entry.name.toLowerCase().startsWith(match[1]!.toLowerCase() + ":")) throw Error();
          base = join(p.codex, "plugins", "cache", match[2]!, match[1]!);
          source = "插件";
        } else {
          if (configs.some((c) => c.skills?.bundled?.enabled === false)) continue;
          base = join(p.codex, "skills", ".system");
          source = "系统";
        }
        if (!key(root).startsWith(key(base) + sep) || /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(entry.path))
          throw Error();
        const parts = relative(key(base), key(root)).split(sep);
        if (
          parts.length < (plugin ? 2 : 1) ||
          parts.some((part) => part.startsWith(".") || /[:\p{C}]|[. ]$/u.test(part))
        )
          throw Error();
        // Check group and qualified-name opt-outs as well as the YAML name.
        if (disabledReason(layers, root, entry.name, true)) continue;
        let blocked = false;
        for (let d = dirname(root); key(d) !== key(base) && dirname(d) !== d; d = dirname(d))
          if (disabledReason(layers, d)) {
            blocked = true;
            break;
          }
        if (blocked) continue;
        watch(root);
        if (!dir(root)) throw Error();
        watch(join(root, "SKILL.md"));
        const skill = loadFolder(root, source, false, false, true, watch, layers, entry);
        used.add(path);
        skills.push(skill);
      } catch (error) {
        if (error instanceof Error && error.message === "技能要求手动调用") continue;
        issues.push("Codex · 已排除一项来源、格式、权限或文件检查未通过的技能");
      }
    }
  }
  const duplicates = new Set<string>();
  for (const skill of skills) {
    for (const note of skill.diagnostics) issues.push(skill.source + "/" + skill.name + " · " + note);
    if (duplicates.has(skill.name))
      issues.push(skill.name + " · 存在同名技能，请确认来源 " + skill.source + "/" + basename(skill.root));
    duplicates.add(skill.name);
  }
  const warning =
    [incomplete ? "项目配置异常，本次跳过项目技能。请检查 .codex/config.toml。" : "", host?.warning]
      .filter(Boolean)
      .join(" ") || undefined;
  return {
    skills,
    issues,
    warning,
    generation: sha(JSON.stringify([skills.map((s) => [s.id, s.revision, s.loading]), warning])),
  };
}

// Revalidate files, directory membership, trust and policy without rereading every
// skill body. Capture missing paths too, so new policies and skills invalidate hits.
export class CatalogChanged extends Error {
  constructor() {
    super("技能目录正在变更，请重试。");
  }
}
function stamp(path: string) {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!st) return "";
  return [
    st.dev,
    st.ino,
    st.mode,
    st.nlink,
    st.size,
    st.mtimeNs,
    st.ctimeNs,
    st.isDirectory() && dir(path),
  ].join(":");
}
export function catalogReader(p: Paths, snapshot?: () => HostCatalog | undefined) {
  let prior: string | undefined;
  let cache: Inventory | undefined;
  const marks = new Map<string, string>();
  return (refresh = false) => {
    const host = snapshot?.();
    if (
      cache &&
      prior === host?.fingerprint &&
      !refresh &&
      [...marks].every(([path, old]) => stamp(path) === old)
    )
      return cache;
    cache = undefined;
    marks.clear();
    const fresh = scan(
      p,
      true,
      (path) => {
        if (!marks.has(path)) marks.set(path, stamp(path));
      },
      host,
    );
    prior = host?.fingerprint;
    if ([...marks].some(([path, old]) => stamp(path) !== old)) throw new CatalogChanged();
    cache = fresh;
    return fresh;
  };
}

import { dirname } from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Stage } from "../schemas/common.js";
import {
  LoadSkillInput,
  LoadSkillOutput,
  SearchSkillsInput,
  SearchSkillsOutput,
  type SearchOutput,
  type LoadOutput,
} from "../schemas/mcp.js";
import { lexicalRank, type MatchPolicy } from "../core/orchestration/retriever.js";
import {
  CatalogChanged,
  catalogReader,
  idFor,
  scan,
  type Inventory,
  type Phase,
  type Skill,
} from "./catalog.js";
import { hostInventory, type HostCatalog } from "./host.js";
import { registration } from "./install.js";
import { dir, key, optional, replace, sha, skillRoot, version, type Paths } from "./files.js";

export const labels = {
  research: "调研",
  planning: "规划",
  design: "设计",
  implementation: "实现",
  polish: "润色",
  review: "验收",
  delivery: "交付",
};
const event = z.object({
  at: z.iso.datetime(),
  action: z.enum(["检索", "读取", "参考"]),
  name: z.string(),
  stage: Stage.optional(),
  reason: z.string(),
});
export type Event = z.infer<typeof event>;
function outcomes(text: string | null) {
  const valid: Event[] = [];
  for (const line of (text ?? "").split("\n")) {
    if (!line) continue;
    try {
      const parsed = event.safeParse(JSON.parse(line));
      if (parsed.success) valid.push(parsed.data);
    } catch {
      // A truncated line should not hide other events or break the overview.
    }
  }
  return valid.slice(-200);
}
export function history(p: Paths): Event[] {
  return dir(p.home) ? outcomes(optional(p.history)) : [];
}

// Keep only outcomes. Never persist a query, task text, document, path, or model response.
function record(p: Paths, events: Omit<Event, "at">[]) {
  try {
    if (!dir(p.home)) return;
    const before = optional(p.history);
    const at = new Date().toISOString();
    const lines = [
      ...outcomes(before).map((e) => JSON.stringify(e)),
      ...events.map((e) => JSON.stringify({ at, ...e })),
    ];
    replace(p.history, before, lines.slice(-200).join("\n") + "\n");
  } catch {
    /* An unavailable or concurrently updated local log must not block work. */
  }
}

function failure(
  code: Extract<LoadOutput["result"], { ok: false }>["error"]["code"],
  message: string,
  retryable = code === "STALE_REVISION",
) {
  return { result: { ok: false as const, error: { code, message, retryable } } };
}
export function catalogFailure(error: unknown) {
  if (error instanceof CatalogChanged) return failure("CATALOG_UNAVAILABLE", error.message, true);
  return failure(
    "CATALOG_UNAVAILABLE",
    error instanceof Error && error.message === "当前项目显式启用原生技能目录。"
      ? "项目已开启原生技能目录，请使用原生技能或切换兼容模式。"
      : "无法读取目录，请运行本机检查。",
  );
}
function page(text: string, cursor?: string) {
  const start = cursor === undefined ? 0 : Number(cursor);
  // At most 12,288 bytes of valid UTF-8. Count code points rather than splitting a surrogate pair.
  const points = Array.from(text);
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start >= points.length ||
    start % 3072 ||
    (cursor !== undefined && String(start) !== cursor)
  )
    return;
  return {
    content: points.slice(start, start + 3072).join(""),
    next_cursor: points.length > start + 3072 ? String(start + 3072) : null,
  };
}

const stop = new Set(
  "a an the for my to of and or in use this that your file with is on from as by at it you".split(" "),
);
const normalize = (s: string) => s.normalize("NFKC").toLowerCase();
function includesPhrase(text: string, phrase: string) {
  if (!phrase || stop.has(phrase)) return false;
  // A single Han character is meaningful only as an explicit, standalone lookup.
  if (/^\p{Script=Han}$/u.test(phrase)) return text.trim() === phrase;
  for (let i = text.indexOf(phrase); i >= 0; i = text.indexOf(phrase, i + 1)) {
    if (/^[a-z0-9]/.test(phrase) && /[a-z0-9]/.test(text[i - 1] ?? "")) continue;
    if (/[a-z0-9]$/.test(phrase) && /[a-z0-9]/.test(text[i + phrase.length] ?? "")) continue;
    return true;
  }
  return false;
}
const policy: MatchPolicy<Skill> = {
  description: (s) => s.searchText,
  keep: (token) => !stop.has(token),
  singleStageTerm(s, query, token) {
    if (normalize(query).trim() !== token) return false;
    if (/^\p{Script=Han}{2}$/u.test(token))
      return (
        !/^(?:使用|需要|一个|帮助|进行|可以|用于|完成|任务|处理)$/.test(token) &&
        normalize(s.name + " " + s.searchText).includes(token)
      );
    return /^[a-z][a-z0-9]{2,}$/.test(token) && includesPhrase(normalize(s.searchText), token);
  },
  evidence(s, query) {
    const text = normalize(query);
    if (includesPhrase(text, normalize(s.name))) return "name";
    if (
      normalize(s.keywords)
        .split(/[\s,]+/u)
        .some((k) => includesPhrase(text, k))
    )
      return "keyword";
  },
};

// A task can match three starter stages before the tool that actually writes
// the requested file. Reserve priority for the matching host skill on creation
// requests only. An outline or rehearsal still gets the full starter shortlist.
function fileTask(s: Skill, query: string) {
  if (s.source !== "插件" || /大纲|试讲|outline|rehears/i.test(query)) return false;
  if (!/制作|创建|做|生成|导出|编辑|修改|create|build|export|generate|edit|pptx|xlsx|docx/i.test(query))
    return false;
  switch (s.name.toLowerCase()) {
    case "presentations:presentations":
      return /pptx?|powerpoint|幻灯片|演示文稿|slides/i.test(query);
    case "spreadsheets:spreadsheets":
      return /excel|xlsx?|电子表格|制作表格|spreadsheet/i.test(query);
    case "documents:documents":
      return /word|docx|制作文档/i.test(query);
    case "pdf:pdf":
      return /pdf/i.test(query);
    default:
      return false;
  }
}

export function runtime(p: Paths, log = false, inventory: () => Inventory = () => scan(p), compact = false) {
  let indexed: Skill[] | undefined;
  let rank: ReturnType<typeof lexicalRank<Skill>>;
  const allowed = (path?: string) => !path || key(path) === key(p.cwd);
  function search(raw: unknown): SearchOutput;
  function search(
    raw: unknown,
    previousHits: Map<string, Receipt> | undefined,
  ): SearchOutput | { result: Receipt };
  function search(raw: unknown, previousHits?: Map<string, Receipt>): SearchOutput | { result: Receipt } {
    const parsed = SearchSkillsInput.safeParse(raw);
    if (
      !parsed.success ||
      !parsed.data.query.trim() ||
      Object.values(parsed.data.stage_queries ?? {}).some((v) => !v?.trim())
    )
      return failure("INVALID_INPUT", "请提供任务要点。");
    const { cwd, stage_queries, limit_per_stage, domains, query } = parsed.data;
    if (!allowed(cwd)) return failure("ACCESS_DENIED", "工作区不匹配。");
    const { skills, generation, issues, warning } = inventory();
    const groups = stage_queries ? (Object.keys(stage_queries) as Phase[]) : Stage.options;
    if (skills !== indexed) {
      rank = lexicalRank(skills, (s) => (s.scope === "project" ? 2 : 0), policy);
      indexed = skills;
    }
    const ordered = groups.map((stage) => {
      const matches = rank(stage, stage_queries?.[stage] ?? query, !!stage_queries, domains);
      if (!compact) return { stage, rows: matches };
      // Identical managed copies have the same body and reference hashes.
      // Prefer the highest ranked source. Same-name variants remain distinct.
      const copies = new Set<string>();
      const rows = matches.filter(({ entry }) => {
        if (entry.loading !== "managed") return true;
        if (copies.has(entry.revision)) return false;
        copies.add(entry.revision);
        return true;
      });
      if (!stage_queries && limit_per_stage === undefined)
        rows.sort(
          (a, b) =>
            Number(b.evidence === "name") - Number(a.evidence === "name") ||
            Number(fileTask(b.entry, query)) - Number(fileTask(a.entry, query)),
        );
      return { stage, rows };
    });
    // Prefer one strong candidate per relevant stage before filling remaining slots.
    const shortlist =
      compact && !stage_queries && limit_per_stage === undefined
        ? new Set(
            ordered
              .flatMap(({ rows }) => rows.slice(0, 3).map((r, i) => ({ ...r, i })))
              .sort(
                (a, b) =>
                  Number(b.evidence === "name") - Number(a.evidence === "name") ||
                  Number(fileTask(b.entry, query)) - Number(fileTask(a.entry, query)) ||
                  a.i - b.i ||
                  Number(!!b.evidence) - Number(!!a.evidence) ||
                  b.score - a.score,
              )
              .slice(0, 3)
              .map((r) => r.entry.id),
          )
        : null;
    const stages = ordered
      .map(({ stage, rows }) => {
        const matches = shortlist ? rows.filter((r) => shortlist.has(r.entry.id)) : rows;
        const candidates = matches.slice(0, limit_per_stage ?? 3).map(({ entry: s, matches, evidence }) => ({
          id: s.id,
          revision: s.revision,
          name: s.name,
          summary: compact ? Array.from(s.summary).slice(0, 100).join("") : s.summary,
          scope: s.scope,
          loading: s.loading,
          reason:
            s.source +
            (compact ? " · " + s.tier : "") +
            " · " +
            labels[stage] +
            " · " +
            (evidence === "name" ? "技能名命中" : evidence ? "关键词命中" : "词汇匹配 " + matches + " 项"),
          warnings: s.loading === "native" ? ["仅推荐。请在 Codex 可用技能中核对来源并按原生机制使用。"] : [],
          complementary_ids: [],
          alternative_ids: [],
        }));
        return { stage, candidates };
      })
      .filter((g) => g.candidates.length || stage_queries);
    const out = SearchSkillsOutput.parse({
      result: {
        ok: true,
        data: {
          catalog_generation: generation,
          stages,
          unavailable: [],
          warnings: warning
            ? [warning]
            : issues.length
              ? ["本机有 " + issues.length + " 条体检提示，详见本机概览。"]
              : [],
        },
      },
    });
    if (previousHits && stages.length && !stage_queries && !domains && limit_per_stage === undefined) {
      // Aliases and translated queries can resolve to exactly the same ordered
      // shortlist. Keep distinct orderings, stages and partial overlaps separate.
      const key = "hits:" + sha(JSON.stringify(stages.map((g) => [g.stage, g.candidates.map((c) => c.id)])));
      const seen = previousHits.get(key);
      if (seen) return { result: seen };
      const names = stages.flatMap((g) => g.candidates.map((c) => c.name)).join("、");
      previousHits.set(key, {
        ok: true,
        data: { reused: true, message: "已返回这些候选，请复用 " + names + "。丢失时传 refresh=true。" },
      });
    }
    const found = stages.flatMap((g) =>
      g.candidates.map((c) => ({ action: "检索" as const, stage: g.stage, name: c.name, reason: c.reason })),
    );
    if (log) record(p, found.length ? found : [{ action: "检索", name: "—", reason: "没有相关技能" }]);
    return out;
  }

  function load(raw: unknown): LoadOutput {
    const parsed = LoadSkillInput.safeParse(raw);
    if (!parsed.success) return failure("INVALID_INPUT", "读取参数无效。");
    const { id, revision, stage, resource, cwd, cursor } = parsed.data;
    if (!allowed(cwd)) return failure("ACCESS_DENIED", "工作区不匹配。");
    const s = inventory().skills.find((s) => s.id === id);
    if (!s) return failure("NOT_FOUND", "技能不可用，请重新检索。");
    if (s.loading !== "managed") return failure("NATIVE_ONLY", "请通过 Codex 使用已启用的原生技能。");
    if (s.revision !== revision) return failure("STALE_REVISION", "技能已更新，请重新检索。");
    if (s.stage !== stage) return failure("ACCESS_DENIED", "请按检索返回的阶段加载。");
    const text = resource ? s.resources.get(resource) : s.markdown;
    if (!text) return failure("INVALID_RESOURCE", "此资源未登记。");
    const data = page(text, cursor);
    if (!data) return failure("INVALID_CURSOR", "请使用上次返回的 next_cursor。");
    const first = !resource && (!cursor || cursor === "0");
    const out = LoadSkillOutput.parse({
      result: {
        ok: true,
        data: {
          id,
          revision,
          stage,
          name: s.name,
          skill_root: skillRoot(s.root),
          path_policy: "resolve_from_skill_root",
          working_directory: "preserve_project",
          resource: resource ?? null,
          ...data,
          user_rules: [],
          available_resources: first ? s.files : [],
          next_stage_hints: first ? s.hints : [],
          warnings: first ? s.notices : [],
        },
      },
    });
    if (log)
      record(p, [
        {
          action: resource ? "参考" : "读取",
          stage,
          name: s.name,
          reason: s.source + (cursor ? " · 续页" : resource ? " · 参考资料已返回" : " · 正文已返回"),
        },
      ]);
    return out;
  }
  return { search, load };
}

// A replay is a separate success variant,
// never an empty page masquerading as new instructions.
const refresh = z
  .boolean()
  .optional()
  .describe("True only to recover missing context or force a fresh read.");
const queryInput = SearchSkillsInput.extend({ refresh });
const pageInput = LoadSkillInput.extend({ refresh });
const reuse = z.strictObject({
  ok: z.literal(true),
  data: z.strictObject({
    reused: z.literal(true),
    message: z.string(),
    next_cursor: z.string().nullable().optional(),
  }),
});
const searchOutput = SearchSkillsOutput.extend({ result: z.union([SearchSkillsOutput.shape.result, reuse]) });
const loadOutput = LoadSkillOutput.extend({ result: z.union([LoadSkillOutput.shape.result, reuse]) });
type Receipt = z.infer<typeof reuse>;
const canonical = (q: string) => normalize(q).trim().replace(/\s+/gu, " ");

function managedInput(p: Paths, kind: "search" | "load", raw: unknown) {
  const parsed = (kind === "search" ? queryInput : pageInput).safeParse(raw);
  if (!parsed.success) return failure("INVALID_INPUT", "参数无效。");
  if (
    "query" in parsed.data &&
    (!parsed.data.query.trim() || Object.values(parsed.data.stage_queries ?? {}).some((q) => !q?.trim()))
  )
    return failure("INVALID_INPUT", "请提供任务要点。");
  const { cwd } = parsed.data;
  if (cwd && key(cwd) !== key(p.cwd)) return failure("ACCESS_DENIED", "工作区不匹配。");
  return parsed.data;
}

// Host-backed skills need a live policy check even on a page replay. Local
// skills still use catalogReader to revalidate files, opt-outs and project trust.
export function inventoryProbe(p: Paths, host: Pick<ReturnType<typeof hostInventory>, "list">) {
  let snapshot: HostCatalog | undefined;
  let hosted = new Set<string>();
  return {
    snapshot: () => snapshot,
    async prepare(kind: "search" | "load", input: unknown) {
      const parsed = managedInput(p, kind, input);
      if ("result" in parsed) return parsed;
      if (snapshot && "id" in parsed && !parsed.refresh && !hosted.has(parsed.id)) return;
      const next = await host.list(!!parsed.refresh);
      if (next.fingerprint !== snapshot?.fingerprint) {
        hosted = new Set(next.entries.map((e) => idFor(dirname(e.path))));
      }
      snapshot = next;
    },
  };
}

export function managedSessions(p: Paths, log = true, inventory = catalogReader(p), now = Date.now) {
  type Session = { time: number; seen: Map<string, Receipt> };
  const sessions = new Map<string, Session>();
  let current: Inventory | undefined;
  const api = runtime(p, log, () => current!, true);

  function session(thread: string) {
    const time = now();
    let s = sessions.get(thread);
    if (!s || time - s.time > 30 * 60_000) s = { time, seen: new Map() };
    sessions.delete(thread);
    s.time = time;
    sessions.set(thread, s);
    if (sessions.size > 32) sessions.delete(sessions.keys().next().value!);
    return s.seen;
  }

  return (kind: "search" | "load", raw: unknown, thread?: string) => {
    const parsed = managedInput(p, kind, raw);
    if ("result" in parsed) return parsed;
    const { refresh, cwd, ...input } = parsed;
    const inv = inventory(refresh);
    if (current !== inv && current?.generation !== inv.generation) sessions.clear();
    current = inv;
    // A shared stdio connection is not proof of a shared conversation.
    // Without a stable thread identifier, reuse the local index only.
    if (!thread?.trim()) return api[kind](input);
    const seen = session(thread);
    // Only hashes and receipts are retained. Never persist a search or body.
    const hash = sha(
      JSON.stringify(
        "query" in input
          ? [
              "search",
              input.stage_queries ? null : canonical(input.query),
              input.stage_queries &&
                Object.entries(input.stage_queries)
                  .sort()
                  .map(([stage, q]) => [stage, canonical(q!)]),
              input.domains?.slice().sort(),
              input.limit_per_stage,
            ]
          : ["load", input.id, input.revision, input.stage, input.resource, input.cursor ?? "0"],
      ),
    );
    const prior = seen.get(hash);
    if (!refresh && prior) return { result: prior };
    const result =
      kind === "search" ? api.search(input, refresh ? undefined : seen).result : api.load(input).result;
    if (!result.ok || "reused" in result.data) return { result };
    const message =
      "stages" in result.data
        ? result.data.stages.some((g) => g.candidates.length)
          ? "本会话已返回候选，请复用。"
          : "已检索过，未找到相关技能。"
        : "本会话已返回此页，请复用。";
    seen.set(hash, {
      ok: true,
      data: {
        reused: true,
        message: message + " 上下文丢失时传 refresh=true。",
        ...("next_cursor" in result.data ? { next_cursor: result.data.next_cursor } : {}),
      },
    });
    while (seen.size > 256) seen.delete(seen.keys().next().value!);
    return { result };
  };
}

// Keep the complete schema for structured clients. The model-facing text does
// not need empty fields, request identifiers echoed on every page, or a full
// catalog hash. The first body page carries the root and resource manifest.
export function compactText(
  output: { result: SearchOutput["result"] | LoadOutput["result"] | Receipt },
  firstBody = true,
) {
  const { result } = output;
  if (!result.ok || "reused" in result.data) return JSON.stringify(output);
  const data = result.data;
  if ("stages" in data) {
    return JSON.stringify({
      stages: data.stages.map(({ stage, candidates }) => ({
        stage,
        candidates: candidates.map(({ id, revision, name, summary, loading, reason }) => ({
          id,
          revision,
          name,
          summary,
          loading,
          reason,
        })),
      })),
      warnings: data.warnings.length ? data.warnings : undefined,
    });
  }
  return JSON.stringify({
    name: data.name,
    skill_root: firstBody ? data.skill_root : undefined,
    content: data.content,
    next_cursor: data.next_cursor,
    available_resources: data.available_resources.length ? data.available_resources : undefined,
    next_stage_hints: data.next_stage_hints.length ? data.next_stage_hints : undefined,
    warnings: data.warnings.length ? data.warnings : undefined,
  });
}

export async function serve(p: Paths) {
  const server = new McpServer({ name: "skill-orchestrator", version });
  const active = registration(p);
  const api = runtime(p, true);
  const host = active?.managed ? hostInventory(p) : undefined;
  const probe = host && inventoryProbe(p, host);
  const managed = probe ? managedSessions(p, true, catalogReader(p, probe.snapshot)) : undefined;
  if (host) {
    const shutdown = () => {
      void host.close();
    };
    // The SDK does not close its server transport on stdin EOF.
    process.stdin.once("end", shutdown);
    server.server.onclose = shutdown;
  }
  const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  async function call(kind: "search" | "load", input: unknown, threadId: unknown) {
    let output: ReturnType<ReturnType<typeof managedSessions>> | SearchOutput | LoadOutput;
    try {
      // Recheck registration after the asynchronous probe to reject a mode
      // switch, restore or uninstall while the inventory was in flight.
      const invalid =
        probe && registration(p)?.id === active?.id ? await probe.prepare(kind, input) : undefined;
      const state = registration(p);
      if (!active || !state || state.id !== active.id || state.managed !== active.managed)
        output = failure("ACCESS_DENIED", "Skill Orchestrator 已停用或切换模式，请重新打开会话。");
      else if (invalid) output = invalid;
      else if (managed) output = managed(kind, input, typeof threadId === "string" ? threadId : undefined);
      else output = api[kind](input);
    } catch (error) {
      output = catalogFailure(error);
    }
    const page = input as { resource?: string; cursor?: string };
    const firstBody = !page.resource && (!page.cursor || page.cursor === "0");
    return {
      structuredContent: output,
      content: [
        { type: "text" as const, text: managed ? compactText(output, firstBody) : JSON.stringify(output) },
      ],
      isError: !output.result.ok,
    };
  }
  server.registerTool(
    "search_skills",
    {
      description:
        "Find relevant skills by short task keywords, including English tool names. Optionally use stage_queries. Omit cwd." +
        (managed ? " If prior results are missing, use refresh=true." : ""),
      inputSchema: managed ? queryInput : SearchSkillsInput,
      outputSchema: managed ? searchOutput : SearchSkillsOutput,
      annotations,
    },
    (input, extra) => call("search", input, extra._meta?.threadId),
  );
  server.registerTool(
    "load_skill",
    {
      description:
        "Load selected instructions by id, revision and stage. Omit cwd. Follow next_cursor. Only readable references may be fetched with resource. Codex handles scripts and assets under normal permissions." +
        (managed ? " To recover lost pages use refresh=true." : ""),
      inputSchema: managed ? pageInput : LoadSkillInput,
      outputSchema: managed ? loadOutput : LoadSkillOutput,
      annotations,
    },
    (input, extra) => call("load", input, extra._meta?.threadId),
  );
  await server.connect(new StdioServerTransport());
}

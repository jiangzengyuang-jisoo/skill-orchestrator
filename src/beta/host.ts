import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpathSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { appServer } from "../adapters/codex/rpc.js";
import { info, key, sha, version, type Paths } from "./files.js";

// Only accept local, explicitly enabled Codex entries. Do not keep server descriptions,
// OAuth details, tool URLs or any narrative supplied by a plugin in the snapshot.
const entry = z.object({
  name: z.string().min(1).max(128),
  path: z.string().max(2048).refine(isAbsolute),
  scope: z.string(),
  enabled: z.boolean(),
  pluginId: z.string().nullish(),
  policy: z.object({ allowImplicitInvocation: z.boolean().optional() }).nullish(),
});
export type HostSkill = z.infer<typeof entry>;
export type HostCatalog = { entries: HostSkill[]; fingerprint: string; warning?: string };
const response = z.object({
  data: z.array(
    z.object({ cwd: z.string(), skills: z.array(z.unknown()), errors: z.array(z.unknown()).optional() }),
  ),
});
export function parseHostInventory(p: Paths, data: unknown): HostCatalog {
  const row = response.parse(data).data.find((r) => isAbsolute(r.cwd) && key(r.cwd) === key(p.cwd));
  if (!row) throw Error("HOST_SCOPE");
  const entries: HostSkill[] = [];
  let partial = !!row.errors?.length;
  for (const item of row.skills) {
    const parsed = entry.safeParse(item);
    if (!parsed.success) {
      partial = true;
      continue;
    }
    const e = parsed.data;
    if (e.policy?.allowImplicitInvocation === false) e.enabled = false;
    entries.push(e);
  }
  entries.sort((a, b) => a.path.localeCompare(b.path) || a.name.localeCompare(b.name));
  const warning = partial ? "Codex 未能完整列出技能，已跳过异常项。" : undefined;
  return { entries, warning, fingerprint: sha(JSON.stringify([entries, warning])) };
}

export function unavailable(): HostCatalog {
  return {
    entries: [],
    fingerprint: "unavailable",
    warning: "无法核对 Codex 清单，本次跳过插件与系统技能。请检查 codex.exe 或用 Enable.cmd 切换兼容模式。",
  };
}

// Never use the Windows current-directory executable search order, .cmd wrappers,
// relative PATH components or a binary from the active project.
export function codexExecutable(p: Paths, env: NodeJS.ProcessEnv = process.env) {
  const bin = process.platform === "win32" ? "codex.exe" : "codex";
  let project = p.cwd;
  for (let d = p.cwd; key(d) !== key(p.user) && dirname(d) !== d; d = dirname(d)) {
    if (info(join(d, ".git"))) {
      project = d;
      break;
    }
  }
  const candidates = [env.CODEX_APP_RUNTIME_CLI_PATH];
  for (const folder of (env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    candidates.push(join(folder, bin));
  }
  // npm prefixes can have any name. Prefer direct installed binaries over
  // vendor packages and never invoke the .cmd shim.
  if (process.platform === "win32") {
    for (const folder of (env.PATH ?? "").split(delimiter)) {
      if (!isAbsolute(folder)) continue;
      const packages = join(folder, "node_modules", "@openai");
      const base = join(packages, "codex");
      for (const root of [
        base,
        join(packages, "codex-win32-x64"),
        join(base, "node_modules", "@openai", "codex-win32-x64"),
      ])
        candidates.push(join(root, "vendor", "x86_64-pc-windows-msvc", "codex", bin));
    }
  }
  for (const file of candidates) {
    if (!file || !isAbsolute(file) || basename(file).toLowerCase() !== bin) continue;
    try {
      if (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(file)) continue;
      const target = realpathSync.native(resolve(file));
      if (basename(target).toLowerCase() !== bin || !info(target)?.isFile()) continue;
      if (key(project) !== key(p.user) && key(target).startsWith(key(project) + sep)) continue;
      if (key(dirname(target)) === key(p.cwd)) continue;
      return target;
    } catch {
      /* inaccessible executable or stale PATH entry */
    }
  }
}

// Explorer may launch a .cmd without the desktop app's private PATH. Ask
// Windows for the installed package location, never search arbitrary folders.
export async function desktopCodex(p: Paths) {
  if (process.platform !== "win32") return;
  const system = process.env.SystemRoot;
  if (!system || !isAbsolute(system)) return;
  const ps = join(system, "System32", "WindowsPowerShell", "v1.0");
  try {
    const { stdout } = await promisify(execFile)(
      join(ps, "powershell.exe"),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation",
      ],
      {
        windowsHide: true,
        encoding: "utf8",
        timeout: 4000,
        cwd: ps,
        maxBuffer: 16384,
        env: {
          SystemRoot: system,
          WINDIR: system,
          PSModulePath: join(ps, "Modules"),
          PATH: join(system, "System32"),
        },
      },
    );
    const location = stdout.trim();
    if (!isAbsolute(location) || !/^OpenAI\.Codex_[\d.]+_x64__2p2nqsd0c76g0$/i.test(basename(location)))
      return;
    return codexExecutable(p, {
      CODEX_APP_RUNTIME_CLI_PATH: join(location, "app", "resources", "codex.exe"),
    });
  } catch {
    return;
  }
}

// No thread, turn, plugin install, login or tool execution. Keep a single local
// stdio helper for a burst of calls. Coalesce concurrent calls and back off
// failed launches. Never serve a previously successful list after a failure.
export function hostInventory(
  p: Paths,
  resolveCli = async () => codexExecutable(p) ?? (await desktopCodex(p)),
  now = Date.now,
) {
  let retryAfter = 0;
  let host: ReturnType<typeof appServer> | undefined;
  let pending: Promise<HostCatalog> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let resolved: string | undefined;
  function release() {
    clearTimeout(timer);
    const old = host;
    host = undefined;
    return old?.close();
  }
  async function read() {
    clearTimeout(timer);
    try {
      if (!host) {
        const executable = (resolved ??= await resolveCli());
        if (!executable || stopped) return unavailable();
        // A stock app-server can start a marketplace Git refresh on initialize.
        // This helper only needs local state. Isolate Git and HTTP in its own environment.
        const env: NodeJS.ProcessEnv = {
          CODEX_HOME: p.codex,
          USERPROFILE: p.user,
          HOME: p.user,
          GIT_ALLOW_PROTOCOL: "none",
          GIT_TERMINAL_PROMPT: "0",
          HTTP_PROXY: "http://127.0.0.1:1",
          HTTPS_PROXY: "http://127.0.0.1:1",
          ALL_PROXY: "http://127.0.0.1:1",
        };
        for (const k of [
          "PATH",
          "SystemRoot",
          "ComSpec",
          "WINDIR",
          "PATHEXT",
          "TEMP",
          "TMP",
          "TMPDIR",
          "LANG",
          "APPDATA",
          "LOCALAPPDATA",
          "ProgramData",
        ])
          if (process.env[k]) env[k] = process.env[k];
        host = appServer(p.user, env, {
          executable,
          initializeTimeoutMs: 20000,
          timeoutMs: 6000,
          retainNotices: false,
          config: ["analytics.enabled=false", "check_for_update_on_startup=false"],
        });
        await host.request("initialize", {
          clientInfo: { name: "skill_doctor_inventory", version },
          capabilities: { experimentalApi: true },
        });
        host.initialized();
      }
      const data = await host.request("skills/list", { cwds: [p.cwd], forceReload: true });
      return parseHostInventory(p, data);
    } catch {
      resolved = undefined;
      void release();
      return unavailable();
    } finally {
      if (host) {
        timer = setTimeout(() => {
          void release();
        }, 30000);
        timer.unref();
      }
    }
  }
  return {
    list(refresh = false) {
      if (stopped || (!pending && !refresh && now() < retryAfter)) return Promise.resolve(unavailable());
      pending ??= read()
        .then((result) => {
          retryAfter = result.fingerprint === "unavailable" ? now() + 30000 : 0;
          return result;
        })
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
    async close() {
      stopped = true;
      await release();
    },
  };
}

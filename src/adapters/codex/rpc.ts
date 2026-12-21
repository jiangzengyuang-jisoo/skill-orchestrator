import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";

const envelope = z.object({
  method: z.string().optional(),
  id: z.union([z.string(), z.number()]).optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
  params: z.unknown().optional(),
});

export interface RpcOptions {
  config?: string[];
  executable?: string;
  timeoutMs?: number;
  initializeTimeoutMs?: number;
  retainNotices?: boolean;
  tool?: (params: unknown) => Promise<unknown>;
  onNotice?: (method: string, params: unknown, ms: number) => void;
}
export function appServer(cwd: string, env: NodeJS.ProcessEnv, options: RpcOptions = {}) {
  const flags = (options.config ?? []).flatMap((c) => ["-c", c]);
  const child = spawn(options.executable ?? "codex", ["app-server", "--stdio", "--strict-config", ...flags], {
    cwd,
    env,
    windowsHide: true,
  });
  child.stderr.resume(); // Never persist host stderr, raw messages or user paths.
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let next = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const notices: { method: string; params: unknown; ms: number }[] = [];
  let failure: Error | undefined;
  function fail(code: string) {
    failure ??= new Error(code);
    for (const call of pending.values()) call.reject(failure);
    pending.clear();
  }
  child.on("error", () => fail("CODEX_UNAVAILABLE"));
  child.stdin.on("error", () => fail("HOST_PIPE"));
  child.on("exit", () => fail("HOST_EXIT"));
  function send(data: unknown) {
    child.stdin.write(JSON.stringify(data) + "\n");
  }
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const msg = envelope.parse(JSON.parse(line));
      if (msg.method === "item/tool/call" && msg.id !== undefined && options.tool) {
        void options
          .tool(msg.params)
          .then((result) => send({ id: msg.id, result }))
          .catch(() => fail("TOOL_HANDLER_FAILED"));
      } else if (msg.method && msg.id !== undefined) {
        // This transport has no approval or credential handler.
        send({ id: msg.id, error: { code: -32601, message: "Disabled in preflight" } });
        fail("UNEXPECTED_SERVER_REQUEST");
      } else if (msg.method) {
        const ms = performance.now();
        options.onNotice?.(msg.method, msg.params, ms);
        if (options.retainNotices !== false) notices.push({ method: msg.method, params: msg.params, ms });
      } else if (typeof msg.id === "number") {
        const call = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) call?.reject(new Error("HOST_RPC_" + msg.id));
        else call?.resolve(msg.result);
      }
    } catch {
      fail("HOST_INVALID_MESSAGE");
    }
  });

  async function request(method: string, params: unknown) {
    if (failure) throw failure;
    const id = ++next;
    const timer = setTimeout(
      () => fail("HOST_TIMEOUT"),
      method === "initialize"
        ? (options.initializeTimeoutMs ?? options.timeoutMs ?? 45000)
        : (options.timeoutMs ?? 20000),
    );
    try {
      return await new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ method, params, id });
      });
    } finally {
      clearTimeout(timer);
    }
  }
  async function until(predicate: (entry: (typeof notices)[number]) => boolean, from = 0, timeout = 15000) {
    const start = performance.now();
    while (performance.now() - start < timeout) {
      const match = notices.slice(from).find(predicate);
      if (match) return match;
      if (failure) throw failure;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error("HOST_NOTIFICATION_TIMEOUT");
  }
  async function close() {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 1500);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  }
  return { request, until, notices, close, initialized: () => send({ method: "initialized", params: {} }) };
}

import path from "node:path";
import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
import { buildApp, type BuildResult, type ResolvedReoraConfig } from "@reora/compiler";

export const LIVE_RELOAD_PATH = "/_reora/live";

interface DevSession {
  getBuild(): Promise<BuildResult>;
  createLiveReloadResponse(): Response;
  close(): void;
}

interface LiveReloadClient {
  controller: ReadableStreamDefaultController<Uint8Array>;
  heartbeat: ReturnType<typeof setInterval>;
}

interface WatchTarget {
  path: string;
  recursive: boolean;
}

const devSessions = new Map<string, Promise<DevSession>>();
const encoder = new TextEncoder();
const HEARTBEAT_INTERVAL_MS = 15_000;

function toSseMessage(event: string, payload: Record<string, unknown>): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function toHeartbeat(): Uint8Array {
  return encoder.encode(": ping\n\n");
}

function shouldIgnoreChange(filename: string | null): boolean {
  if (!filename) {
    return false;
  }

  const normalized = filename.replaceAll("\\", "/");
  return normalized === ".reora"
    || normalized.startsWith(".reora/")
    || normalized.includes("/.reora/")
    || normalized === "dist"
    || normalized.startsWith("dist/")
    || normalized.includes("/dist/")
    || normalized === "node_modules"
    || normalized.startsWith("node_modules/")
    || normalized.includes("/node_modules/")
    || normalized === ".git"
    || normalized.startsWith(".git/")
    || normalized.includes("/.git/");
}

function resolveWatchTargets(config: ResolvedReoraConfig): WatchTarget[] {
  const candidates = [
    config.srcDir,
    ...config.styles.map(style => style.sourcePath),
    path.join(config.workspaceRoot, "packages", "compiler", "src"),
    path.join(config.workspaceRoot, "packages", "runtime", "src"),
    path.join(config.workspaceRoot, "packages", "protocol", "src"),
    path.join(config.workspaceRoot, "packages", "reora", "src"),
  ];

  const targets = new Map<string, WatchTarget>();
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }

    const stat = statSync(candidate);
    const targetPath = stat.isDirectory() ? candidate : path.dirname(candidate);
    targets.set(targetPath, {
      path: targetPath,
      recursive: true,
    });
  }

  const configPath = path.join(config.rootDir, "reora.config.ts");
  if (existsSync(configPath)) {
    targets.set(configPath, {
      path: configPath,
      recursive: false,
    });
  }

  return [...targets.values()].toSorted((left, right) => left.path.localeCompare(right.path));
}

function createWatcher(target: WatchTarget, onChange: (filename: string | null) => void): FSWatcher {
  const listener = (_eventType: string, filename: string | Buffer | null) => {
    onChange(typeof filename === "string" ? filename : filename?.toString("utf8") ?? null);
  };

  try {
    return watch(target.path, { recursive: target.recursive }, listener);
  } catch {
    return watch(target.path, listener);
  }
}

async function createDevSession(rootDir: string): Promise<DevSession> {
  let currentBuild: BuildResult | null = null;
  let inFlightBuild: Promise<BuildResult> | null = null;
  let pendingRebuild = false;
  let rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  let watchers: FSWatcher[] = [];
  let watcherKey = "";
  let closed = false;
  const clients = new Set<LiveReloadClient>();

  const closeWatchers = (): void => {
    for (const watcher of watchers) {
      watcher.close();
    }
    watchers = [];
    watcherKey = "";
  };

  const detachClient = (client: LiveReloadClient): void => {
    clearInterval(client.heartbeat);
    clients.delete(client);
  };

  const broadcast = (event: string, payload: Record<string, unknown>): void => {
    for (const client of [...clients]) {
      try {
        client.controller.enqueue(toSseMessage(event, payload));
      } catch {
        detachClient(client);
      }
    }
  };

  const refreshWatchers = (config: ResolvedReoraConfig): void => {
    const targets = resolveWatchTargets(config);
    const nextKey = targets.map(target => `${target.path}:${target.recursive ? "r" : "s"}`).join("|");
    if (nextKey === watcherKey) {
      return;
    }

    closeWatchers();
    watchers = targets.map(target => createWatcher(target, (filename) => {
      if (closed || shouldIgnoreChange(filename)) {
        return;
      }

      if (rebuildTimer) {
        clearTimeout(rebuildTimer);
      }

      rebuildTimer = setTimeout(() => {
        rebuildTimer = null;
        if (inFlightBuild) {
          pendingRebuild = true;
          return;
        }
        void runBuild("change");
      }, config.dev.debounceMs);
    }));
    watcherKey = nextKey;
  };

  const runBuild = async (reason: "initial" | "change"): Promise<BuildResult> => {
    if (closed) {
      throw new Error("Dev session is closed.");
    }

    if (inFlightBuild) {
      return inFlightBuild;
    }

    const pending = (async () => {
      const previousBuildId = currentBuild?.buildId ?? null;
      const build = await buildApp({ rootDir });
      currentBuild = build;
      refreshWatchers(build.config);

      if (
        reason === "change"
        && previousBuildId
        && previousBuildId !== build.buildId
        && build.config.dev.liveReload
      ) {
        broadcast("reload", { buildId: build.buildId });
      }

      return build;
    })().catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      currentBuild?.config.logger.error("development rebuild failed", { error: message });
      broadcast("build-error", { message });
      if (currentBuild) {
        return currentBuild;
      }
      throw error;
    }).finally(() => {
      if (inFlightBuild === pending) {
        inFlightBuild = null;
      }
      if (pendingRebuild && !closed) {
        pendingRebuild = false;
        void runBuild("change");
      }
    });

    inFlightBuild = pending;
    return pending;
  };

  const initialBuild = await runBuild("initial");
  refreshWatchers(initialBuild.config);

  return {
    async getBuild(): Promise<BuildResult> {
      if (currentBuild) {
        return currentBuild;
      }
      return runBuild("initial");
    },
    createLiveReloadResponse(): Response {
      if (!currentBuild) {
        return new Response("Build unavailable", { status: 503 });
      }

      let client: LiveReloadClient | null = null;
      const cleanup = (): void => {
        if (!client) {
          return;
        }
        detachClient(client);
        client = null;
      };

      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          client = {
            controller,
            heartbeat: setInterval(() => {
              try {
                controller.enqueue(toHeartbeat());
              } catch {
                cleanup();
              }
            }, HEARTBEAT_INTERVAL_MS),
          };
          clients.add(client);
          controller.enqueue(toSseMessage("ready", { buildId: currentBuild?.buildId ?? null }));
        },
        cancel() {
          cleanup();
        },
      }), {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
        },
      });
    },
    close(): void {
      closed = true;
      if (rebuildTimer) {
        clearTimeout(rebuildTimer);
        rebuildTimer = null;
      }
      closeWatchers();
      for (const client of [...clients]) {
        detachClient(client);
      }
    },
  };
}

export async function getDevSession(rootDir: string): Promise<DevSession> {
  const normalizedRoot = path.resolve(rootDir);
  const existing = devSessions.get(normalizedRoot);
  if (existing) {
    return existing;
  }

  const pending = createDevSession(normalizedRoot).catch((error) => {
    devSessions.delete(normalizedRoot);
    throw error;
  });
  devSessions.set(normalizedRoot, pending);
  return pending;
}

export async function closeDevSession(rootDir: string): Promise<void> {
  const normalizedRoot = path.resolve(rootDir);
  const existing = devSessions.get(normalizedRoot);
  devSessions.delete(normalizedRoot);
  if (!existing) {
    return;
  }

  const session = await existing;
  session.close();
}

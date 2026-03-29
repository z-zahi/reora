import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildApp, type ApiRoute, type BuildResult } from "@reora/compiler";
import { handleActionRequest } from "./actions";
import { serveStaticAsset } from "./assets";
import { loadBuildArtifacts } from "./build-artifacts";
import { configureCacheRuntime } from "./cache";
import { closeDevSession, getDevSession, LIVE_RELOAD_PATH } from "./dev-session";
import { withRequestFields } from "./logger";
import { renderFlightResponse, renderPageResponse } from "./render";
import { createRouteMatcherIndex, matchApiRoute, matchPage, type RouteMatcherIndex } from "./router";
import { resolveRequestOrigin, withRequestResponseContext } from "./request-context";

export type ServerMode = "development" | "production";

interface CreateRequestHandlerOptions {
  rootDir?: string;
  mode?: ServerMode;
  port?: number;
  hostname?: string;
  build?: BuildResult | Promise<BuildResult>;
}

const routeMatcherCache = new Map<string, RouteMatcherIndex>();
let readinessState = true;

function normalizeError(error: unknown, context: Record<string, unknown>): Error & Record<string, unknown> {
  const normalized = (error instanceof Error ? error : new Error(String(error))) as Error & Record<string, unknown>;
  for (const [key, value] of Object.entries(context)) {
    normalized[key] = value;
  }
  return normalized;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderDevelopmentErrorPage(error: unknown): string {
  const normalized = (error instanceof Error ? error : new Error(String(error))) as Error & Record<string, unknown>;
  const message = normalized.message || "Unknown server error.";
  const stack = normalized.stack ?? message;
  const requestId = typeof normalized.requestId === "string" ? normalized.requestId : "unknown";
  const pathname = typeof normalized.pathname === "string" ? normalized.pathname : "unknown";

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charSet="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Reora Development Error</title>
    <style>
      :root {
        color-scheme: light;
        --bg: #f7f1e7;
        --panel: #fffaf2;
        --ink: #1f1b16;
        --muted: #6a5f52;
        --accent: #b44819;
        --border: #eadcc9;
      }
      body {
        margin: 0;
        font-family: "SF Mono", Menlo, monospace;
        background: linear-gradient(180deg, #fff9ee 0%, var(--bg) 100%);
        color: var(--ink);
      }
      main {
        max-width: 960px;
        margin: 0 auto;
        padding: 32px 20px 48px;
      }
      h1 {
        margin: 0 0 10px;
        font-size: 28px;
      }
      p {
        margin: 0 0 20px;
        color: var(--muted);
      }
      .panel {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 16px;
        padding: 16px 18px;
        margin-bottom: 16px;
      }
      .label {
        color: var(--accent);
        font-weight: 700;
        margin-bottom: 8px;
      }
      pre {
        margin: 0;
        white-space: pre-wrap;
        word-break: break-word;
        overflow: auto;
        line-height: 1.55;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Reora development error</h1>
      <p>Bun caught an uncaught request failure and surfaced it through the development error handler.</p>
      <section class="panel">
        <div class="label">Request</div>
        <pre>${escapeHtml(JSON.stringify({ requestId, pathname }, null, 2))}</pre>
      </section>
      <section class="panel">
        <div class="label">Message</div>
        <pre>${escapeHtml(message)}</pre>
      </section>
      <section class="panel">
        <div class="label">Stack</div>
        <pre>${escapeHtml(stack)}</pre>
      </section>
    </main>
  </body>
</html>`;
}

async function importModule<T = Record<string, unknown>>(modulePath: string): Promise<T> {
  return import(pathToFileURL(modulePath).href) as Promise<T>;
}

async function getBuild(rootDir: string, mode: ServerMode): Promise<BuildResult> {
  if (mode === "production") {
    return loadBuildArtifacts(rootDir);
  }
  return buildApp({ rootDir });
}

function getRouteMatcherIndex(build: BuildResult): RouteMatcherIndex {
  const cacheKey = `${build.rootDir}:${build.buildId}`;
  const existing = routeMatcherCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  const created = createRouteMatcherIndex(build.manifests.routes);
  routeMatcherCache.set(cacheKey, created);
  return created;
}

function createInternalErrorResponse(error: unknown, mode: ServerMode): Response {
  const message = mode === "production"
    ? "Internal server error."
    : error instanceof Error ? error.message : "Internal server error.";

  return new Response(message, {
    status: 500,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function handleApiRequest(
  request: Request,
  build: BuildResult,
  apiMatch: { route: ApiRoute; params: Record<string, string> },
): Promise<Response> {
  const modulePath = path.join(build.generatedDir, "server", apiMatch.route.file);
  const routeModule = await importModule(modulePath);
  const method = request.method.toUpperCase();
  const handler = routeModule[method];
  if (typeof handler !== "function") {
    return new Response("Method not allowed", { status: 405 });
  }

  const response = await handler(request, { params: apiMatch.params });
  return response instanceof Response ? response : Response.json(response);
}

function withRequestHeaders(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Request-ID", requestId);
  if (!headers.has("Cache-Control") && response.status >= 400) {
    headers.set("Cache-Control", "no-store");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function resolveClientAssetPath(build: BuildResult, urlPath: string): string | null {
  const prefix = build.config.build.assetPrefix.replace(/\/+$/, "");
  if (!urlPath.startsWith(prefix)) {
    return null;
  }
  const relative = urlPath.slice(prefix.length).replace(/^\/+/, "");
  return path.join(build.config.build.clientDir, relative);
}

function resolveStyleAssetPath(build: BuildResult, urlPath: string): string | null {
  const style = build.manifests.runtime.styles.find(item => item.href === urlPath);
  return style?.outputPath ?? null;
}

export function createRequestHandler(options: CreateRequestHandlerOptions = {}): (request: Request) => Promise<Response> {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const mode = options.mode ?? (process.env.NODE_ENV === "production" ? "production" : "development");
  const fixedBuild = options.build;
  const devSessionPromise = !fixedBuild && mode === "development"
    ? getDevSession(rootDir)
    : null;

  return async (request: Request) => {
    const requestId = crypto.randomUUID();
    const pathname = new URL(request.url).pathname;
    try {
      const build = fixedBuild
        ? await fixedBuild
        : devSessionPromise
          ? await (await devSessionPromise).getBuild()
          : await getBuild(rootDir, mode);
      const logger = withRequestFields(build.config.logger, requestId);
      configureCacheRuntime(build.config.cache.adapter);

      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      const origin = resolveRequestOrigin(request, build.config.server.trustProxyHeaders);
      const routeIndex = getRouteMatcherIndex(build);

      if (url.pathname === build.config.server.healthPath) {
        return withRequestHeaders(Response.json({ ok: true, mode }), requestId);
      }

      if (url.pathname === build.config.server.readyPath) {
        return withRequestHeaders(Response.json({ ok: readinessState }), requestId);
      }

      const response = await withRequestResponseContext(
        {
          request,
          requestId,
          origin,
          pathname: url.pathname,
        },
        async () => {
          if (url.pathname === "/_reora/actions") {
            if (method !== "POST") {
              return new Response("Method not allowed", { status: 405 });
            }
            return handleActionRequest(request, build.manifests.actions, build.config);
          }

          if (url.pathname === "/_reora/flight") {
            if (method !== "GET") {
              return new Response("Method not allowed", { status: 405 });
            }

            const href = url.searchParams.get("href") ?? "/";
            const parsed = new URL(href, origin);
            const match = matchPage(routeIndex, parsed.pathname);
            if (!match) {
              return new Response("Not found", { status: 404 });
            }
            return renderFlightResponse(
              new Request(parsed.toString(), {
                headers: request.headers,
                method: request.method,
              }),
              build,
              match,
            );
          }

          if (url.pathname === LIVE_RELOAD_PATH && devSessionPromise && build.config.dev.liveReload) {
            if (method !== "GET") {
              return new Response("Method not allowed", { status: 405 });
            }
            const session = await devSessionPromise;
            return session.createLiveReloadResponse();
          }

          const clientAssetPath = resolveClientAssetPath(build, url.pathname);
          if (clientAssetPath) {
            return serveStaticAsset(clientAssetPath, url.pathname);
          }

          const styleAssetPath = resolveStyleAssetPath(build, url.pathname);
          if (styleAssetPath) {
            return serveStaticAsset(styleAssetPath, url.pathname);
          }

          const apiMatch = matchApiRoute(routeIndex, url.pathname, method);
          if (apiMatch) {
            return handleApiRequest(request, build, apiMatch);
          }

          const pageMatch = matchPage(routeIndex, url.pathname);
          if (pageMatch) {
            return renderPageResponse(request, build, pageMatch, {
              liveReloadPath: devSessionPromise && build.config.dev.liveReload ? LIVE_RELOAD_PATH : undefined,
            });
          }

          return new Response("Not found", { status: 404 });
        },
      );

      if (response.status >= 500) {
        logger.error("request failed", {
          method,
          pathname: url.pathname,
          status: response.status,
        });
      }

      return withRequestHeaders(response, requestId);
    } catch (error) {
      const build = mode === "production" ? await loadBuildArtifacts(rootDir) : null;
      build?.config.logger.error("request handler failed", {
        requestId,
        error: error instanceof Error ? error.message : String(error),
      });
      if (mode === "development") {
        throw normalizeError(error, {
          requestId,
          pathname,
        });
      }
      return withRequestHeaders(createInternalErrorResponse(error, mode), requestId);
    }
  };
}

export function startServer(options: CreateRequestHandlerOptions = {}): Bun.Server<unknown> {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const mode = options.mode ?? (process.env.NODE_ENV === "production" ? "production" : "development");
  readinessState = true;
  const devSessionPromise = !options.build && mode === "development"
    ? getDevSession(rootDir)
    : null;

  void devSessionPromise?.catch((error) => {
    console.error("[reora] failed to start development session", error);
  });

  const server = Bun.serve({
    development: mode === "development",
    port: options.port ?? Number(process.env.PORT ?? 3000),
    hostname: options.hostname ?? process.env.HOST ?? "0.0.0.0",
    fetch: createRequestHandler({ rootDir, mode, build: options.build }),
    error(error) {
      if (mode !== "development") {
        return createInternalErrorResponse(error, mode);
      }

      return new Response(renderDevelopmentErrorPage(error), {
        status: 500,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    },
  });

  const shutdown = () => {
    readinessState = false;
    void devSessionPromise?.then(() => closeDevSession(rootDir));
    server.stop(true);
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return server;
}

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
import { resolveRequestOrigin, withRequestContext } from "./request-context";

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

      const response = await withRequestContext(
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
    port: options.port ?? Number(process.env.PORT ?? 3000),
    hostname: options.hostname ?? process.env.HOST ?? "0.0.0.0",
    fetch: createRequestHandler({ rootDir, mode, build: options.build }),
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

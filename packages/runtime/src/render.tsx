import path from "node:path";
import { pathToFileURL } from "node:url";
import React from "react";
import { renderToReadableStream } from "react-dom/server";
import type { BuildResult, PageRoute } from "@reora/compiler";
import { REORA_PROTOCOL_HEADER, decodeFlightStreamToReact, renderFlightStream } from "@reora/protocol";
import { createCsrfToken } from "./actions";
import { withRequestCache } from "./cache";
import { Document } from "./document";
import { isNotFoundError, isRedirectError } from "./navigation";
import { setRequestCsrfToken } from "./request-state";

interface RouteComponentProps {
  params: Record<string, string> | Promise<Record<string, string>>;
  searchParams: Record<string, string> | Promise<Record<string, string>>;
  children?: React.ReactNode;
}

interface RouteComponentModule {
  default: React.ComponentType<RouteComponentProps>;
}

interface ErrorRouteComponentModule {
  default: React.ComponentType<RouteComponentProps & { error?: Error; reset?: () => void }>;
}

function toAsyncRouteProp<T extends Record<string, string>>(value: T): Promise<T> & T {
  return Object.assign(Promise.resolve(value), value);
}

async function importModule<T>(modulePath: string): Promise<T> {
  return import(pathToFileURL(modulePath).href) as Promise<T>;
}

async function buildRouteElementFromLeaf(
  build: BuildResult,
  route: PageRoute,
  leafModuleId: string,
  params: Record<string, string>,
  searchParams: Record<string, string>,
  extraProps: Record<string, unknown> = {},
): Promise<React.ReactNode> {
  const asyncParams = toAsyncRouteProp(params);
  const asyncSearchParams = toAsyncRouteProp(searchParams);
  const pageModule = await importModule<RouteComponentModule | ErrorRouteComponentModule>(path.join(build.generatedDir, "rsc", leafModuleId));
  let element = React.createElement(pageModule.default, {
    params: asyncParams,
    searchParams: asyncSearchParams,
    ...extraProps,
  });

  for (const layoutId of [...route.layouts].reverse()) {
    const layoutModule = await importModule<RouteComponentModule>(path.join(build.generatedDir, "rsc", layoutId));
    element = React.createElement(layoutModule.default, { params: asyncParams, searchParams: asyncSearchParams }, element);
  }

  return element;
}

export async function buildRouteElement(
  build: BuildResult,
  route: PageRoute,
  params: Record<string, string>,
  searchParams: Record<string, string>,
): Promise<React.ReactNode> {
  return buildRouteElementFromLeaf(build, route, route.page, params, searchParams);
}

async function resolveRouteElement(
  build: BuildResult,
  route: PageRoute,
  params: Record<string, string>,
  searchParams: Record<string, string>,
): Promise<{
  element: React.ReactNode | null;
  status: number;
}> {
  try {
    return {
      element: await buildRouteElement(build, route, params, searchParams),
      status: 200,
    };
  } catch (error) {
    if (isNotFoundError(error)) {
      if (!route.notFound) {
        return {
          element: null,
          status: 404,
        };
      }

      return {
        element: await buildRouteElementFromLeaf(build, route, route.notFound, params, searchParams),
        status: 404,
      };
    }

    if (!route.error) {
      throw error;
    }

    return {
      element: await buildRouteElementFromLeaf(build, route, route.error, params, searchParams, {
        error: error instanceof Error ? error : new Error(String(error)),
        reset() {},
      }),
      status: 500,
    };
  }
}

async function resolveRenderedRoute(
  build: BuildResult,
  route: PageRoute,
  params: Record<string, string>,
  searchParams: Record<string, string>,
): Promise<{
  flightStream: ReadableStream<Uint8Array> | null;
  status: number;
}> {
  try {
    const routeElement = await resolveRouteElement(build, route, params, searchParams);
    if (!routeElement.element) {
      return {
        flightStream: null,
        status: routeElement.status,
      };
    }
    return {
      flightStream: await renderFlightStream(routeElement.element, build.manifests.client),
      status: routeElement.status,
    };
  } catch (error) {
    if (isNotFoundError(error)) {
      if (!route.notFound) {
        return {
          flightStream: null,
          status: 404,
        };
      }

      const notFoundElement = await buildRouteElementFromLeaf(build, route, route.notFound, params, searchParams);
      return {
        flightStream: await renderFlightStream(notFoundElement, build.manifests.client),
        status: 404,
      };
    }

    if (!route.error) {
      throw error;
    }

    const errorElement = await buildRouteElementFromLeaf(build, route, route.error, params, searchParams, {
      error: error instanceof Error ? error : new Error(String(error)),
      reset() {},
    });
    return {
      flightStream: await renderFlightStream(errorElement, build.manifests.client),
      status: 500,
    };
  }
}

export async function renderPageResponse(
  request: Request,
  build: BuildResult,
  match: { route: PageRoute; params: Record<string, string> },
  options: {
    liveReloadPath?: string;
  } = {},
): Promise<Response> {
  const url = new URL(request.url);
  const searchParams = Object.fromEntries(url.searchParams.entries());
  let resolvedRoute;
  try {
    resolvedRoute = await withRequestCache(url.pathname, async () => {
      return resolveRenderedRoute(build, match.route, match.params, searchParams);
    });
  } catch (error) {
    if (isRedirectError(error)) {
      return Response.redirect(error.location, error.status);
    }
    throw error;
  }
  if (!resolvedRoute.flightStream) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const [decodeStream, bootStream] = resolvedRoute.flightStream.tee();
  const decodedApp = await decodeFlightStreamToReact(decodeStream, build.manifests.client, "server");
  const bootFlight = await new Response(bootStream).text();
  const csrfToken = createCsrfToken();
  setRequestCsrfToken(csrfToken);
  const htmlStream = await renderToReadableStream(
    React.createElement(Document, {
      app: decodedApp,
      csrfToken,
      href: `${url.pathname}${url.search}`,
      flight: bootFlight,
      liveReloadPath: options.liveReloadPath,
      clientManifest: build.manifests.client,
      runtimeManifest: build.manifests.runtime,
    }),
  );

  const response = new Response(htmlStream, {
    status: resolvedRoute.status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      [REORA_PROTOCOL_HEADER]: String(build.manifests.client.protocolVersion),
      "Set-Cookie": `reora.csrf=${csrfToken}; Path=/; SameSite=Lax; HttpOnly${build.config.server.secureCookies ? "; Secure" : ""}`,
    },
  });
  return response;
}

export async function renderFlightResponse(
  request: Request,
  build: BuildResult,
  match: { route: PageRoute; params: Record<string, string> },
): Promise<Response> {
  const url = new URL(request.url);
  const searchParams = Object.fromEntries(url.searchParams.entries());
  let resolvedRoute;
  try {
    resolvedRoute = await withRequestCache(url.pathname, async () => {
      return resolveRenderedRoute(build, match.route, match.params, searchParams);
    });
  } catch (error) {
    if (isRedirectError(error)) {
      return Response.redirect(error.location, error.status);
    }
    throw error;
  }
  if (!resolvedRoute.flightStream) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  return new Response(resolvedRoute.flightStream, {
    headers: {
      "Content-Type": "text/x-component; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Reora-Route-Status": String(resolvedRoute.status),
      [REORA_PROTOCOL_HEADER]: String(build.manifests.client.protocolVersion),
    },
  });
}

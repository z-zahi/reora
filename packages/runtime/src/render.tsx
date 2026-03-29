import path from "node:path";
import { pathToFileURL } from "node:url";
import React from "react";
import { renderToReadableStream } from "react-dom/server";
import type { BuildResult, PageRoute } from "@reora/compiler";
import { REORA_PROTOCOL_HEADER, decodeFlightStreamToReact, renderFlightStream } from "@reora/protocol";
import { createCsrfToken } from "./actions";
import { withRequestCache } from "./cache";
import { Document } from "./document";

interface RouteComponentProps {
  params: Record<string, string>;
  searchParams: Record<string, string>;
  children?: React.ReactNode;
}

interface RouteComponentModule {
  default: React.ComponentType<RouteComponentProps>;
}

async function importModule<T>(modulePath: string): Promise<T> {
  return import(pathToFileURL(modulePath).href) as Promise<T>;
}

export async function buildRouteElement(
  build: BuildResult,
  route: PageRoute,
  params: Record<string, string>,
  searchParams: Record<string, string>,
): Promise<React.ReactNode> {
  const pageModule = await importModule<RouteComponentModule>(path.join(build.generatedDir, "rsc", route.page));
  let element = React.createElement(pageModule.default, {
    params,
    searchParams,
  });

  for (const layoutId of [...route.layouts].reverse()) {
    const layoutModule = await importModule<RouteComponentModule>(path.join(build.generatedDir, "rsc", layoutId));
    element = React.createElement(layoutModule.default, { params, searchParams }, element);
  }

  return element;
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
  const routeElement = await withRequestCache(url.pathname, async () => {
    return buildRouteElement(build, match.route, match.params, searchParams);
  });

  const flightStream = await renderFlightStream(routeElement, build.manifests.client);
  const [decodeStream, bootStream] = flightStream.tee();
  const decodedApp = await decodeFlightStreamToReact(decodeStream, build.manifests.client, "server");
  const bootFlight = await new Response(bootStream).text();
  const csrfToken = createCsrfToken();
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
  const routeElement = await withRequestCache(url.pathname, async () => {
    return buildRouteElement(build, match.route, match.params, searchParams);
  });

  const stream = await renderFlightStream(routeElement, build.manifests.client);
  return new Response(stream, {
    headers: {
      "Content-Type": "text/x-component; charset=utf-8",
      "Cache-Control": "no-store",
      [REORA_PROTOCOL_HEADER]: String(build.manifests.client.protocolVersion),
    },
  });
}

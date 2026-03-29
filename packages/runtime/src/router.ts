import type { ApiRoute, PageRoute, RouteManifest } from "@reora/compiler";

interface CompiledMatcher {
  route: PageRoute | ApiRoute;
  regex: RegExp;
  params: string[];
}

export interface RouteMatcherIndex {
  pages: CompiledMatcher[];
  apiRoutes: CompiledMatcher[];
}

export function createRouteMatcherIndex(routeManifest: RouteManifest): RouteMatcherIndex {
  return {
    pages: routeManifest.pages.map(route => ({
      route,
      regex: new RegExp(route.matcher.pattern),
      params: route.matcher.params,
    })),
    apiRoutes: routeManifest.apiRoutes.map(route => ({
      route,
      regex: new RegExp(route.matcher.pattern),
      params: route.matcher.params,
    })),
  };
}

function decodeMatchedParams(params: string[], match: RegExpMatchArray): Record<string, string> {
  const values: Record<string, string> = {};
  params.forEach((name, index) => {
    values[name] = decodeURIComponent(match[index + 1] ?? "");
  });
  return values;
}

export function matchPage(index: RouteMatcherIndex, pathname: string): { route: PageRoute; params: Record<string, string> } | null {
  for (const compiled of index.pages) {
    const match = pathname.match(compiled.regex);
    if (!match) {
      continue;
    }

    return {
      route: compiled.route as PageRoute,
      params: decodeMatchedParams(compiled.params, match),
    };
  }

  return null;
}

export function matchApiRoute(
  index: RouteMatcherIndex,
  pathname: string,
  method: string,
): { route: ApiRoute; params: Record<string, string> } | null {
  for (const compiled of index.apiRoutes) {
    const route = compiled.route as ApiRoute;
    if (!route.methods.includes(method)) {
      continue;
    }

    const match = pathname.match(compiled.regex);
    if (!match) {
      continue;
    }

    return {
      route,
      params: decodeMatchedParams(compiled.params, match),
    };
  }

  return null;
}

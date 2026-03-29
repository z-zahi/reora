import path from "node:path";
import type { GraphSplit, ModuleMeta, RouteManifest } from "./types";

const FORBIDDEN_CLIENT_IMPORTS = new Set([
  "bun:ffi",
  "bun:jsc",
  "bun:sqlite",
  "bun",
  "node:fs",
  "node:fs/promises",
  "node:path",
  "node:process",
  "fs",
  "fs/promises",
  "path",
  "process",
]);

function collectEntryPaths(routeManifest: RouteManifest, modules: Record<string, ModuleMeta>, rootDir: string): string[] {
  const entryIds = new Set<string>();

  for (const page of routeManifest.pages) {
    entryIds.add(path.join(rootDir, page.page));
    for (const layout of page.layouts) {
      entryIds.add(path.join(rootDir, layout));
    }
    if (page.loading) {
      entryIds.add(path.join(rootDir, page.loading));
    }
    if (page.error) {
      entryIds.add(path.join(rootDir, page.error));
    }
    if (page.notFound) {
      entryIds.add(path.join(rootDir, page.notFound));
    }
  }

  for (const apiRoute of routeManifest.apiRoutes) {
    entryIds.add(path.join(rootDir, apiRoute.file));
  }

  for (const module of Object.values(modules)) {
    if (module.isActionFile && module.directive === "server") {
      entryIds.add(module.absPath);
    }
  }

  return [...entryIds].filter(filePath => filePath in modules);
}

function assertClientSafety(module: ModuleMeta, modules: Record<string, ModuleMeta>): void {
  for (const specifier of module.externalImports) {
    if (specifier.startsWith("node:") || specifier.startsWith("bun:") || FORBIDDEN_CLIENT_IMPORTS.has(specifier)) {
      throw new Error(`Client module ${module.moduleId} imports forbidden runtime dependency "${specifier}".`);
    }
  }

  for (const imported of module.localImports) {
    const target = modules[imported.resolvedPath];
    if (!target) {
      continue;
    }
    if (target.directive === "server" && target.actionExports.length === 0) {
      throw new Error(`Client module ${module.moduleId} imports server-only module ${target.moduleId}.`);
    }
  }
}

export function splitGraph(routeManifest: RouteManifest, modules: Record<string, ModuleMeta>, rootDir: string): GraphSplit {
  const serverModules = new Set<string>();
  const clientModules = new Set<string>();
  const clientEntries = new Set<string>();

  const serverQueue = collectEntryPaths(routeManifest, modules, rootDir);
  const clientQueue: string[] = [];

  while (serverQueue.length > 0) {
    const currentPath = serverQueue.pop();
    if (!currentPath || serverModules.has(currentPath)) {
      continue;
    }

    const current = modules[currentPath];
    if (!current) {
      continue;
    }

    if (current.directive === "client") {
      clientEntries.add(currentPath);
      clientQueue.push(currentPath);
      continue;
    }

    serverModules.add(currentPath);
    for (const imported of current.localImports) {
      const target = modules[imported.resolvedPath];
      if (!target) {
        continue;
      }
      if (target.directive === "client") {
        clientEntries.add(target.absPath);
        clientQueue.push(target.absPath);
      } else {
        serverQueue.push(target.absPath);
      }
    }
  }

  while (clientQueue.length > 0) {
    const currentPath = clientQueue.pop();
    if (!currentPath || clientModules.has(currentPath)) {
      continue;
    }

    const current = modules[currentPath];
    if (!current) {
      continue;
    }

    assertClientSafety(current, modules);
    clientModules.add(currentPath);
    for (const imported of current.localImports) {
      const target = modules[imported.resolvedPath];
      if (!target) {
        continue;
      }
      if (target.directive === "server" && target.actionExports.length > 0) {
        continue;
      }
      clientQueue.push(target.absPath);
    }
  }

  return { serverModules, clientModules, clientEntries };
}

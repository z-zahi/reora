import path from "node:path";
import { readFile } from "node:fs/promises";
import type { ActionManifest, GraphSplit, ModuleMeta, ScannedProject } from "./types";
import { buildGeneratedPath, ensureCleanDir, ensureDir, posixRelative, slugifyModuleId } from "./utils";
import { transformModuleSource } from "./transform";

export interface ClientEntryWrapper {
  moduleId: string;
  entryFile: string;
  modulePath: string;
  sourcePath: string;
}

export interface GeneratedSourceArtifacts {
  generatedDir: string;
  entriesDir: string;
  runtimeEntry: string;
  clientEntries: ClientEntryWrapper[];
  actionManifest: ActionManifest;
}

function proxyModulePath(generatedDir: string, absPath: string): string {
  return path.join(generatedDir, "rsc", "__reora__", "client-proxies", `${slugifyModuleId(absPath)}.ts`);
}

function actionStubModulePath(generatedDir: string, absPath: string): string {
  return path.join(generatedDir, "client", "__reora__", "action-stubs", `${slugifyModuleId(absPath)}.ts`);
}

function moduleBuildPath(generatedDir: string, project: ScannedProject, absPath: string, mode: "server" | "rsc" | "client"): string {
  return buildGeneratedPath(generatedDir, mode, absPath, project.config.rootDir);
}

function runtimePackageFile(project: ScannedProject, relativePath: string): string {
  return path.join(project.config.workspaceRoot, "packages", "runtime", "src", relativePath);
}

function protocolPackageFile(project: ScannedProject, relativePath: string): string {
  return path.join(project.config.workspaceRoot, "packages", "protocol", "src", relativePath);
}

async function emitProxyModule(project: ScannedProject, target: ModuleMeta, filePath: string): Promise<void> {
  const lines: string[] = [`import { registerClientReference } from ${JSON.stringify(posixRelative(filePath, protocolPackageFile(project, "codec.ts")))};`];

  for (const exportName of target.exports) {
    if (exportName === "default") {
      lines.push(
        `const __default__ = registerClientReference(function() { throw new Error(${JSON.stringify(`Attempted to call the default export of ${target.moduleId} from the server, but it is a client module.`)}); }, ${JSON.stringify(target.moduleId)}, "default");`,
        "export default __default__;",
      );
      continue;
    }

    lines.push(`export const ${exportName} = registerClientReference(function() { throw new Error(${JSON.stringify(`Attempted to call ${exportName}() from the server, but it is a client module.`)}); }, ${JSON.stringify(target.moduleId)}, ${JSON.stringify(exportName)});`);
  }

  await ensureDir(path.dirname(filePath));
  await Bun.write(filePath, `${lines.join("\n")}\n`);
}

async function emitActionStubModule(project: ScannedProject, target: ModuleMeta, generatedDir: string): Promise<void> {
  const filePath = actionStubModulePath(generatedDir, target.absPath);
  const moduleActions = project.actionManifest.byModule[target.moduleId] ?? {};
  const statements = [
    `import { createServerReference } from ${JSON.stringify(posixRelative(filePath, runtimePackageFile(project, "server-reference.ts")))};`,
  ];

  for (const exportName of target.exports) {
    const actionId = moduleActions[exportName];
    if (!actionId) {
      continue;
    }

    const localName = exportName === "default" ? "__defaultAction" : exportName;
    statements.push(
      `const ${localName} = createServerReference(${JSON.stringify(actionId)});`,
      `${localName}.actionId = ${JSON.stringify(actionId)};`,
    );
    if (exportName === "default") {
      statements.push(`export default ${localName};`);
    } else {
      statements.push(`export { ${localName} as ${exportName} };`);
    }
  }

  await ensureDir(path.dirname(filePath));
  await Bun.write(filePath, `${statements.join("\n")}\n`);
}

async function emitClientEntryWrapper(
  project: ScannedProject,
  module: ModuleMeta,
  generatedDir: string,
  entriesDir: string,
): Promise<ClientEntryWrapper> {
  const filePath = path.join(entriesDir, `client-${slugifyModuleId(module.moduleId)}.tsx`);
  const targetModulePath = moduleBuildPath(generatedDir, project, module.absPath, "client");
  const relativeImportPath = posixRelative(filePath, targetModulePath);
  const statements = [`export * from ${JSON.stringify(relativeImportPath)};`];
  if (module.hasDefaultExport) {
    statements.push(`export { default } from ${JSON.stringify(relativeImportPath)};`);
  }

  await ensureDir(path.dirname(filePath));
  await Bun.write(filePath, `${statements.join("\n")}\n`);
  return {
    moduleId: module.moduleId,
    entryFile: filePath,
    modulePath: module.absPath,
    sourcePath: targetModulePath,
  };
}

async function emitRuntimeEntryWrapper(project: ScannedProject, entriesDir: string): Promise<string> {
  const filePath = path.join(entriesDir, "runtime-client.tsx");
  const runtimeEntryPath = runtimePackageFile(project, "client-entry.tsx");
  await ensureDir(path.dirname(filePath));
  await Bun.write(filePath, `import ${JSON.stringify(posixRelative(filePath, runtimeEntryPath))};\n`);
  return filePath;
}

function modulePathFromId(project: ScannedProject, moduleId: string): string {
  return path.join(project.config.rootDir, moduleId);
}

function collectRscRoots(project: ScannedProject): Set<string> {
  const roots = new Set<string>();

  for (const page of project.routeManifest.pages) {
    roots.add(modulePathFromId(project, page.page));
    for (const layout of page.layouts) {
      roots.add(modulePathFromId(project, layout));
    }
    if (page.loading) {
      roots.add(modulePathFromId(project, page.loading));
    }
    if (page.error) {
      roots.add(modulePathFromId(project, page.error));
    }
    if (page.notFound) {
      roots.add(modulePathFromId(project, page.notFound));
    }
  }

  return roots;
}

function collectServerRoots(project: ScannedProject): Set<string> {
  const roots = new Set<string>();

  for (const route of project.routeManifest.apiRoutes) {
    roots.add(modulePathFromId(project, route.file));
  }

  for (const module of Object.values(project.modules)) {
    if (module.isActionFile && module.directive === "server") {
      roots.add(module.absPath);
    }
  }

  return roots;
}

function collectReachableModules(
  project: ScannedProject,
  roots: Iterable<string>,
  options: {
    stopAtClientBoundaries?: boolean;
    forbidClientImports?: boolean;
  } = {},
): Set<string> {
  const reachable = new Set<string>();
  const queue = [...roots];

  while (queue.length > 0) {
    const currentPath = queue.pop();
    if (!currentPath || reachable.has(currentPath)) {
      continue;
    }

    const current = project.modules[currentPath];
    if (!current) {
      continue;
    }

    reachable.add(currentPath);
    if (options.stopAtClientBoundaries && current.directive === "client") {
      continue;
    }

    for (const imported of current.localImports) {
      const target = project.modules[imported.resolvedPath];
      if (!target) {
        continue;
      }
      if (options.forbidClientImports && target.directive === "client") {
        throw new Error(`Server runtime module ${current.moduleId} imports client module ${target.moduleId}.`);
      }
      queue.push(target.absPath);
    }
  }

  return reachable;
}

async function emitModeSources(
  project: ScannedProject,
  graph: GraphSplit,
  generatedDir: string,
  mode: "server" | "rsc" | "client",
): Promise<void> {
  const reachable = mode === "client"
    ? new Set(graph.clientModules)
    : mode === "rsc"
      ? collectReachableModules(project, collectRscRoots(project), { stopAtClientBoundaries: true })
      : collectReachableModules(project, collectServerRoots(project), { forbidClientImports: true });

  for (const absPath of [...reachable].toSorted()) {
    const module = project.modules[absPath];
    if (!module) {
      continue;
    }

    const targetPath = moduleBuildPath(generatedDir, project, module.absPath, mode);
    await ensureDir(path.dirname(targetPath));

    if (mode === "rsc" && module.directive === "client") {
      await emitProxyModule(project, module, targetPath);
      continue;
    }

    const source = await readFile(module.absPath, "utf8");
    const transformed = transformModuleSource(source, {
      currentFile: targetPath,
      currentMeta: module,
      graph,
      modules: project.modules,
      mode,
      cacheRuntimePath: runtimePackageFile(project, "cache.ts"),
      generatedPathFor(absPath, currentMode) {
        return moduleBuildPath(generatedDir, project, absPath, currentMode);
      },
      proxyPathFor(absPath) {
        return proxyModulePath(generatedDir, absPath);
      },
      actionStubPathFor(absPath) {
        return actionStubModulePath(generatedDir, absPath);
      },
    });

    await Bun.write(targetPath, `${transformed}\n`);
  }

  if (mode === "rsc") {
    for (const absPath of [...graph.clientModules].toSorted()) {
      const module = project.modules[absPath];
      if (module?.directive === "client") {
        await emitProxyModule(project, module, proxyModulePath(generatedDir, module.absPath));
      }
    }
  }

  if (mode === "client") {
    for (const module of Object.values(project.modules)) {
      if (module.directive === "server") {
        await emitActionStubModule(project, module, generatedDir);
      }
    }
  }
}

export async function emitGeneratedSources(
  project: ScannedProject,
  graph: GraphSplit,
  buildId: string,
): Promise<GeneratedSourceArtifacts> {
  const generatedDir = path.join(project.config.build.generatedDir, buildId);
  const entriesDir = path.join(project.config.build.entriesDir, buildId);
  await ensureCleanDir(generatedDir);
  await ensureCleanDir(entriesDir);

  await emitModeSources(project, graph, generatedDir, "server");
  await emitModeSources(project, graph, generatedDir, "rsc");
  await emitModeSources(project, graph, generatedDir, "client");

  const clientEntries: ClientEntryWrapper[] = [];
  for (const absPath of graph.clientEntries) {
    const module = project.modules[absPath];
    if (!module) {
      continue;
    }
    clientEntries.push(await emitClientEntryWrapper(project, module, generatedDir, entriesDir));
  }

  const runtimeEntry = await emitRuntimeEntryWrapper(project, entriesDir);
  const actionManifest: ActionManifest = {
    ...project.actionManifest,
    actions: Object.fromEntries(
      Object.entries(project.actionManifest.actions).map(([id, entry]) => [
        id,
        {
          ...entry,
          modulePath: moduleBuildPath(generatedDir, project, modulePathFromId(project, entry.moduleId), "server"),
        },
      ]),
    ),
  };

  return {
    generatedDir,
    entriesDir,
    runtimeEntry,
    clientEntries,
    actionManifest,
  };
}

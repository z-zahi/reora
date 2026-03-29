import path from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import type { File, FunctionDeclaration, FunctionExpression, Program, Statement, VariableDeclarator } from "@babel/types";
import {
  type ActionManifest,
  type CacheManifest,
  type CacheManifestEntry,
  type CachedExport,
  type LocalImport,
  type ModuleDirective,
  type ModuleMeta,
  type RouteManifest,
  type ScannedProject,
} from "./types";
import { MANIFEST_VERSION, loadReoraConfig, type ResolvedReoraConfig } from "./config";
import {
  appRelativePath,
  collectSourceFiles,
  normalizeSlashes,
  parseRouteParams,
  pathToRegex,
  routePathFromSegments,
  toModuleId,
} from "./utils";

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

function parseModule(source: string, absPath: string): File {
  return parse(source, {
    sourceType: "module",
    sourceFilename: absPath,
    plugins: ["jsx", "typescript"],
  });
}

function parseDirectivePrologue(program: Program): { directive: ModuleDirective; fileUseCache: boolean } {
  let directive: ModuleDirective = "neutral";
  let fileUseCache = false;

  for (const item of program.directives) {
    if (item.value.value === "use client") {
      directive = "client";
    } else if (item.value.value === "use server") {
      directive = "server";
    } else if (item.value.value === "use cache") {
      fileUseCache = true;
    }
  }

  return { directive, fileUseCache };
}

function resolveLocalImport(fromAbsPath: string, specifier: string, config: ResolvedReoraConfig): LocalImport | null {
  const kind = specifier.startsWith("@/") ? "alias" : specifier.startsWith(".") ? "relative" : null;
  if (!kind) {
    return null;
  }

  const basePath = kind === "alias"
    ? path.join(config.srcDir, specifier.slice(2))
    : path.resolve(path.dirname(fromAbsPath), specifier);

  const candidates = [
    basePath,
    `${basePath}.tsx`,
    `${basePath}.ts`,
    `${basePath}.jsx`,
    `${basePath}.js`,
    path.join(basePath, "index.tsx"),
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.jsx"),
    path.join(basePath, "index.js"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return {
        kind,
        specifier,
        resolvedPath: candidate,
      };
    }
  }

  return null;
}

function collectDeclaredNames(declarator: VariableDeclarator): string[] {
  if (declarator.id.type === "Identifier") {
    return [declarator.id.name];
  }
  return [];
}

function hasUseDirectiveInBlock(
  block: { directives?: Array<{ value: { value: string } }>; body: Statement[] },
  directive: string,
): boolean {
  if (block.directives?.some(item => item.value.value === directive)) {
    return true;
  }

  const first = block.body[0];
  return Boolean(
    first
      && first.type === "ExpressionStatement"
      && first.expression.type === "StringLiteral"
      && first.expression.value === directive,
  );
}

function isAsyncExpression(value: VariableDeclarator["init"]): boolean {
  return Boolean(
    value
      && ((value.type === "ArrowFunctionExpression" && value.async) || (value.type === "FunctionExpression" && value.async)),
  );
}

function registerExport(
  exportName: string,
  asyncExport: boolean,
  exports: Set<string>,
  asyncExports: Set<string>,
): void {
  exports.add(exportName);
  if (asyncExport) {
    asyncExports.add(exportName);
  }
}

function analyzeExports(ast: File, moduleId: string): {
  exports: string[];
  asyncExports: string[];
  cachedExports: CachedExport[];
  hasDefaultExport: boolean;
} {
  const exports = new Set<string>();
  const asyncExports = new Set<string>();
  const cachedExports: CachedExport[] = [];
  let hasDefaultExport = false;

  for (const statement of ast.program.body) {
    if (statement.type === "ExportNamedDeclaration") {
      if (statement.declaration?.type === "FunctionDeclaration" && statement.declaration.id) {
        const exportName = statement.declaration.id.name;
        registerExport(exportName, statement.declaration.async, exports, asyncExports);
        if (statement.declaration.async && hasUseDirectiveInBlock(statement.declaration.body, "use cache")) {
          cachedExports.push({ exportName, id: `${moduleId}#${exportName}` });
        }
      } else if (statement.declaration?.type === "VariableDeclaration") {
        for (const declaration of statement.declaration.declarations) {
          for (const name of collectDeclaredNames(declaration)) {
            registerExport(name, isAsyncExpression(declaration.init), exports, asyncExports);
            if (
              isAsyncExpression(declaration.init)
              && (declaration.init?.type === "ArrowFunctionExpression" || declaration.init?.type === "FunctionExpression")
              && declaration.init.body.type === "BlockStatement"
              && hasUseDirectiveInBlock(declaration.init.body, "use cache")
            ) {
              cachedExports.push({ exportName: name, id: `${moduleId}#${name}` });
            }
          }
        }
      }

      for (const specifier of statement.specifiers) {
        if (specifier.exported.type === "Identifier") {
          registerExport(specifier.exported.name, false, exports, asyncExports);
        }
      }
    }

    if (statement.type === "ExportDefaultDeclaration") {
      hasDefaultExport = true;
      registerExport("default", statement.declaration.type === "FunctionDeclaration" && statement.declaration.async, exports, asyncExports);

      if (statement.declaration.type === "FunctionDeclaration" && statement.declaration.async) {
        if (hasUseDirectiveInBlock(statement.declaration.body, "use cache")) {
          cachedExports.push({ exportName: "default", id: `${moduleId}#default` });
        }
      }
    }
  }

  return {
    exports: [...exports],
    asyncExports: [...asyncExports],
    cachedExports,
    hasDefaultExport,
  };
}

function buildActionManifest(modules: Record<string, ModuleMeta>): ActionManifest {
  const actions: ActionManifest["actions"] = {};
  const byModule: ActionManifest["byModule"] = {};

  for (const module of Object.values(modules)) {
    if (module.directive !== "server") {
      continue;
    }

    const actionMap: Record<string, string> = {};
    for (const exportName of module.actionExports) {
      const id = `${module.moduleId}#${exportName}`;
      actionMap[exportName] = id;
      actions[id] = {
        id,
        moduleId: module.moduleId,
        modulePath: module.absPath,
        exportName,
      };
    }

    if (Object.keys(actionMap).length > 0) {
      byModule[module.moduleId] = actionMap;
    }
  }

  return {
    version: MANIFEST_VERSION,
    actions,
    byModule,
  };
}

function buildCacheManifest(modules: Record<string, ModuleMeta>): CacheManifest {
  const entries: Record<string, CacheManifestEntry> = {};

  for (const module of Object.values(modules)) {
    for (const cached of module.cachedExports) {
      entries[cached.id] = {
        id: cached.id,
        moduleId: module.moduleId,
        modulePath: module.absPath,
        exportName: cached.exportName,
      };
    }
  }

  return {
    version: MANIFEST_VERSION,
    entries,
  };
}

function buildRouteManifest(config: ResolvedReoraConfig, modules: Record<string, ModuleMeta>): RouteManifest {
  const appDir = config.appDir;
  const pages: RouteManifest["pages"] = [];
  const apiRoutes: RouteManifest["apiRoutes"] = [];

  const byDir = new Map<string, ModuleMeta[]>();
  for (const module of Object.values(modules)) {
    if (!module.absPath.startsWith(appDir)) {
      continue;
    }
    const dirPath = path.dirname(module.absPath);
    const existing = byDir.get(dirPath) ?? [];
    existing.push(module);
    byDir.set(dirPath, existing);
  }

  for (const module of Object.values(modules)) {
    if (!module.absPath.startsWith(appDir)) {
      continue;
    }

    const relativeDir = normalizeSlashes(path.relative(appDir, path.dirname(module.absPath)));
    const segments = relativeDir === "" ? [] : relativeDir.split("/");
    const routePath = routePathFromSegments(segments);
    const params = parseRouteParams(routePath);
    const matcher = {
      pattern: pathToRegex(routePath),
      params,
    };

    if (module.isPage) {
      const layouts: string[] = [];
      let currentDir = path.dirname(module.absPath);
      while (currentDir.startsWith(appDir)) {
        const maybeLayout = (byDir.get(currentDir) ?? []).find(item => item.isLayout);
        if (maybeLayout) {
          layouts.unshift(maybeLayout.moduleId);
        }
        if (currentDir === appDir) {
          break;
        }
        currentDir = path.dirname(currentDir);
      }

      const siblings = byDir.get(path.dirname(module.absPath)) ?? [];
      pages.push({
        id: module.moduleId,
        path: routePath,
        matcher,
        page: module.moduleId,
        layouts,
        loading: siblings.find(item => item.isLoading)?.moduleId,
        error: siblings.find(item => item.isError)?.moduleId,
        notFound: siblings.find(item => item.isNotFound)?.moduleId,
        params,
      });
    }

    if (module.isRouteHandler) {
      apiRoutes.push({
        id: module.moduleId,
        path: routePath,
        matcher,
        file: module.moduleId,
        methods: module.exports.filter(name => HTTP_METHODS.includes(name as (typeof HTTP_METHODS)[number])),
        params,
      });
    }
  }

  pages.sort((left, right) => left.path.localeCompare(right.path));
  apiRoutes.sort((left, right) => left.path.localeCompare(right.path));

  return {
    version: MANIFEST_VERSION,
    appDir: appRelativePath(config.srcDir, appDir),
    pages,
    apiRoutes,
  };
}

export async function scanProject(rootDir: string = process.cwd()): Promise<ScannedProject> {
  const config = await loadReoraConfig(rootDir);
  const sourceFiles = await collectSourceFiles(config.srcDir);
  const modules: Record<string, ModuleMeta> = {};

  for (const absPath of sourceFiles) {
    const source = await readFile(absPath, "utf8");
    const ast = parseModule(source, absPath);
    const directive = parseDirectivePrologue(ast.program);
    const moduleId = toModuleId(config.rootDir, absPath);
    const localImports: LocalImport[] = [];
    const externalImports = new Set<string>();
    const exportInfo = analyzeExports(ast, moduleId);

    traverse(ast, {
      ImportDeclaration(pathRef) {
        const specifier = pathRef.node.source.value;
        const resolved = resolveLocalImport(absPath, specifier, config);
        if (resolved) {
          localImports.push(resolved);
        } else {
          externalImports.add(specifier);
        }
      },
      ExportNamedDeclaration(pathRef) {
        if (!pathRef.node.source) {
          return;
        }
        const specifier = pathRef.node.source.value;
        const resolved = resolveLocalImport(absPath, specifier, config);
        if (resolved) {
          localImports.push(resolved);
        } else {
          externalImports.add(specifier);
        }
      },
      ExportAllDeclaration(pathRef) {
        const specifier = pathRef.node.source.value;
        const resolved = resolveLocalImport(absPath, specifier, config);
        if (resolved) {
          localImports.push(resolved);
        } else {
          externalImports.add(specifier);
        }
      },
      CallExpression(pathRef) {
        if (pathRef.node.callee.type !== "Import") {
          return;
        }
        const argument = pathRef.node.arguments[0];
        if (!argument || argument.type !== "StringLiteral") {
          return;
        }
        const resolved = resolveLocalImport(absPath, argument.value, config);
        if (resolved) {
          localImports.push(resolved);
        } else {
          externalImports.add(argument.value);
        }
      },
    });

    const asyncExports = exportInfo.asyncExports;
    const cachedExports = [...exportInfo.cachedExports];
    if (directive.fileUseCache) {
      for (const exportName of asyncExports) {
        const id = `${moduleId}#${exportName}`;
        if (!cachedExports.some(entry => entry.id === id)) {
          cachedExports.push({ exportName, id });
        }
      }
    }

    const fileName = path.basename(absPath);
    const nameWithoutExtension = fileName.slice(0, fileName.length - path.extname(fileName).length);

    modules[absPath] = {
      absPath,
      moduleId,
      relPath: normalizeSlashes(path.relative(config.srcDir, absPath)),
      directive: directive.directive,
      fileUseCache: directive.fileUseCache,
      exports: exportInfo.exports,
      asyncExports,
      actionExports: directive.directive === "server" ? asyncExports : [],
      cachedExports,
      localImports,
      externalImports: [...externalImports],
      hasDefaultExport: exportInfo.hasDefaultExport,
      isPage: nameWithoutExtension === "page",
      isLayout: nameWithoutExtension === "layout",
      isLoading: nameWithoutExtension === "loading",
      isError: nameWithoutExtension === "error",
      isNotFound: nameWithoutExtension === "not-found",
      isRouteHandler: nameWithoutExtension === "route",
      isActionFile: nameWithoutExtension === "actions",
    };
  }

  const routeManifest = buildRouteManifest(config, modules);
  const actionManifest = buildActionManifest(modules);
  const cacheManifest = buildCacheManifest(modules);

  return {
    config,
    modules,
    routeManifest,
    actionManifest,
    cacheManifest,
  };
}

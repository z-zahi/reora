import { parse } from "@babel/parser";
import traverse from "@babel/traverse";
import generate from "@babel/generator";
import * as t from "@babel/types";
import type { CompilationTarget, GraphSplit, ModuleMeta } from "./types";
import { posixRelative } from "./utils";

function parseModule(source: string, filePath: string) {
  return parse(source, {
    sourceType: "module",
    sourceFilename: filePath,
    plugins: ["jsx", "typescript"],
  });
}

function hasUseCacheDirective(body: t.BlockStatement): boolean {
  if (body.directives?.some(item => item.value.value === "use cache")) {
    return true;
  }
  const first = body.body[0];
  return Boolean(
    first
      && t.isExpressionStatement(first)
      && t.isStringLiteral(first.expression)
      && first.expression.value === "use cache",
  );
}

function stripUseCacheDirective(body: t.BlockStatement): t.Statement[] {
  body.directives = body.directives?.filter(item => item.value.value !== "use cache") ?? [];
  const [first, ...rest] = body.body;
  if (
    first
    && t.isExpressionStatement(first)
    && t.isStringLiteral(first.expression)
    && first.expression.value === "use cache"
  ) {
    return rest;
  }
  return body.body;
}

function paramsToArgsExpression(params: Array<t.Identifier | t.Pattern | t.RestElement>): t.ArrayExpression {
  return t.arrayExpression(
    params.map((param) => {
      if (t.isIdentifier(param)) {
        return t.identifier(param.name);
      }
      if (t.isRestElement(param) && t.isIdentifier(param.argument)) {
        return t.spreadElement(t.identifier(param.argument.name));
      }
      if (t.isAssignmentPattern(param) && t.isIdentifier(param.left)) {
        return t.identifier(param.left.name);
      }
      return t.unaryExpression("void", t.numericLiteral(0));
    }),
  );
}

function wrapFunctionWithCache(
  node: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression,
  cacheId: string,
): void {
  const body = t.isBlockStatement(node.body)
    ? node.body
    : t.blockStatement([t.returnStatement(node.body)]);
  const statements = stripUseCacheDirective(body);
  const args = t.isArrowFunctionExpression(node)
    ? paramsToArgsExpression(node.params)
    : t.callExpression(
        t.memberExpression(t.identifier("Array"), t.identifier("from")),
        [t.identifier("arguments")],
      );

  node.body = t.blockStatement([
    t.returnStatement(
      t.callExpression(t.identifier("__reoraWrapCache"), [
        t.objectExpression([
          t.objectProperty(t.identifier("id"), t.stringLiteral(cacheId)),
          t.objectProperty(t.identifier("args"), args),
          t.objectProperty(
            t.identifier("compute"),
            t.arrowFunctionExpression([], t.blockStatement(statements), true),
          ),
        ]),
      ]),
    ),
  ]);
}

function shouldCacheExport(module: ModuleMeta, exportName: string): boolean {
  return module.cachedExports.some(entry => entry.exportName === exportName);
}

function rewriteModuleSpecifiers(
  ast: ReturnType<typeof parseModule>,
  specifierMap: Map<string, string>,
): void {
  traverse(ast, {
    ImportDeclaration(pathRef) {
      const replacement = specifierMap.get(pathRef.node.source.value);
      if (replacement) {
        pathRef.node.source = t.stringLiteral(replacement);
      }
    },
    ExportNamedDeclaration(pathRef) {
      if (!pathRef.node.source) {
        return;
      }
      const replacement = specifierMap.get(pathRef.node.source.value);
      if (replacement) {
        pathRef.node.source = t.stringLiteral(replacement);
      }
    },
    ExportAllDeclaration(pathRef) {
      const replacement = specifierMap.get(pathRef.node.source.value);
      if (replacement) {
        pathRef.node.source = t.stringLiteral(replacement);
      }
    },
    CallExpression(pathRef) {
      if (!t.isImport(pathRef.node.callee)) {
        return;
      }
      const argument = pathRef.node.arguments[0];
      if (!argument || !t.isStringLiteral(argument)) {
        return;
      }
      const replacement = specifierMap.get(argument.value);
      if (replacement) {
        pathRef.node.arguments[0] = t.stringLiteral(replacement);
      }
    },
  });
}

function applyCacheTransforms(
  ast: ReturnType<typeof parseModule>,
  module: ModuleMeta,
  cacheImportSpecifier: string,
): boolean {
  let transformed = false;

  ast.program.directives = ast.program.directives.filter(item => item.value.value !== "use cache");

  traverse(ast, {
    ExportNamedDeclaration(pathRef) {
      const declaration = pathRef.node.declaration;
      if (!declaration) {
        return;
      }

      if (t.isFunctionDeclaration(declaration) && declaration.async && declaration.body && shouldCacheExport(module, declaration.id?.name ?? "")) {
        wrapFunctionWithCache(declaration, `${module.moduleId}#${declaration.id!.name}`);
        transformed = true;
        return;
      }

      if (t.isVariableDeclaration(declaration)) {
        for (const declarator of declaration.declarations) {
          if (!t.isIdentifier(declarator.id) || !declarator.init) {
            continue;
          }
          if (!shouldCacheExport(module, declarator.id.name)) {
            continue;
          }
          if (
            (t.isArrowFunctionExpression(declarator.init) || t.isFunctionExpression(declarator.init))
            && declarator.init.async
          ) {
            if (t.isBlockStatement(declarator.init.body) && (module.fileUseCache || hasUseCacheDirective(declarator.init.body))) {
              wrapFunctionWithCache(declarator.init, `${module.moduleId}#${declarator.id.name}`);
              transformed = true;
            }
          }
        }
      }
    },
    ExportDefaultDeclaration(pathRef) {
      const declaration = pathRef.node.declaration;
      if (!shouldCacheExport(module, "default")) {
        return;
      }

      if (t.isFunctionDeclaration(declaration) && declaration.async && declaration.body) {
        wrapFunctionWithCache(declaration, `${module.moduleId}#default`);
        transformed = true;
        return;
      }

      if ((t.isArrowFunctionExpression(declaration) || t.isFunctionExpression(declaration)) && declaration.async) {
        if (t.isBlockStatement(declaration.body) && (module.fileUseCache || hasUseCacheDirective(declaration.body))) {
          wrapFunctionWithCache(declaration, `${module.moduleId}#default`);
          transformed = true;
        }
      }
    },
  });

  if (!transformed) {
    return false;
  }

  const existingImport = ast.program.body.find((statement) => {
    return t.isImportDeclaration(statement)
      && statement.source.value === cacheImportSpecifier
      && statement.specifiers.some(specifier => t.isImportSpecifier(specifier) && t.isIdentifier(specifier.imported, { name: "wrapCache" }));
  });

  if (!existingImport) {
    const importDeclaration = t.importDeclaration(
      [t.importSpecifier(t.identifier("__reoraWrapCache"), t.identifier("wrapCache"))],
      t.stringLiteral(cacheImportSpecifier),
    );
    const directiveCount = ast.program.directives.length;
    ast.program.body.splice(directiveCount, 0, importDeclaration);
  }

  return true;
}

export interface TransformOptions {
  currentFile: string;
  currentMeta: ModuleMeta;
  graph: GraphSplit;
  modules: Record<string, ModuleMeta>;
  mode: CompilationTarget;
  cacheRuntimePath: string;
  generatedPathFor(absPath: string, mode: CompilationTarget): string;
  proxyPathFor(absPath: string): string;
  actionStubPathFor(absPath: string): string;
}

export function transformModuleSource(source: string, options: TransformOptions): string {
  const { currentMeta, currentFile, modules, graph, mode, generatedPathFor, proxyPathFor, actionStubPathFor, cacheRuntimePath } = options;
  const specifierMap = new Map<string, string>();

  for (const localImport of currentMeta.localImports) {
    const target = modules[localImport.resolvedPath];
    if (!target) {
      continue;
    }

    let nextPath = generatedPathFor(target.absPath, mode);
    if (mode === "rsc" && currentMeta.directive !== "client" && target.directive === "client") {
      nextPath = proxyPathFor(target.absPath);
    }
    if (mode === "client" && graph.clientModules.has(currentMeta.absPath) && target.directive === "server") {
      nextPath = actionStubPathFor(target.absPath);
    }

    specifierMap.set(localImport.specifier, posixRelative(currentFile, nextPath));
  }

  const ast = parseModule(source, currentFile);
  rewriteModuleSpecifiers(ast, specifierMap);

  if (mode !== "client") {
    applyCacheTransforms(ast, currentMeta, posixRelative(currentFile, cacheRuntimePath));
  } else {
    ast.program.directives = ast.program.directives.filter(item => item.value.value !== "use cache");
  }

  return generate(ast, {
    sourceFileName: currentFile,
    retainLines: true,
  }).code;
}

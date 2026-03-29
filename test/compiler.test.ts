import { expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { scanProject, splitGraph } from "../packages/compiler/src/index";
import { shouldCompileWithReactCompiler } from "../packages/compiler/src/react-compiler";
import { transformModuleSource } from "../packages/compiler/src/transform";

const WORKSPACE_ROOT = process.cwd();
const APP_ROOT = path.join(process.cwd(), "apps", "playground");

async function buildAppInChild(rootDir: string, force = true): Promise<{
  buildId: string;
  generatedDir: string;
  actionModulePath: string;
}> {
  const script = `
    const { buildApp } = await import(${JSON.stringify(pathToFileURL(path.join(WORKSPACE_ROOT, "packages", "compiler", "src", "index.ts")).href)});
    const result = await buildApp({ rootDir: ${JSON.stringify(rootDir)}, force: ${force ? "true" : "false"} });
    console.log(JSON.stringify({
      buildId: result.buildId,
      generatedDir: result.generatedDir,
      actionModulePath: result.manifests.actions.actions["src/app/actions.ts#incrementCounter"]?.modulePath ?? null,
    }));
  `;
  const child = Bun.spawn({
    cmd: [process.execPath, "-e", script],
    cwd: WORKSPACE_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(stderr || stdout || `Child build exited with code ${exitCode}.`);
  }

  return JSON.parse(stdout.trim()) as {
    buildId: string;
    generatedDir: string;
    actionModulePath: string;
  };
}

test("scanProject discovers app routes and action manifests", async () => {
  const project = await scanProject(APP_ROOT);

  expect(project.routeManifest.pages.map(route => route.path)).toContain("/");
  expect(project.routeManifest.pages.map(route => route.path)).toContain("/about");
  expect(project.routeManifest.pages.map(route => route.path)).toContain("/posts/:id");
  expect(project.routeManifest.apiRoutes.map(route => route.path)).toContain("/api");
  expect(project.actionManifest.actions["src/app/actions.ts#incrementCounter"]).toBeDefined();
});

test("splitGraph promotes client boundaries into the client graph", async () => {
  const project = await scanProject(APP_ROOT);
  const graph = splitGraph(project.routeManifest, project.modules, project.config.rootDir);
  const clientModules = [...graph.clientModules].map(filePath => path.relative(APP_ROOT, filePath));

  expect(clientModules).toContain("src/components/counter-card.tsx");
  expect([...graph.clientEntries].map(filePath => path.relative(APP_ROOT, filePath))).toContain("src/components/counter-card.tsx");
});

test("transformModuleSource wraps cached exports on the server", async () => {
  const project = await scanProject(APP_ROOT);
  const graph = splitGraph(project.routeManifest, project.modules, project.config.rootDir);
  const modulePath = path.join(APP_ROOT, "src", "lib", "data.ts");
  const source = await readFile(modulePath, "utf8");

  const transformed = transformModuleSource(source, {
    currentFile: modulePath,
    currentMeta: project.modules[modulePath]!,
    graph,
    modules: project.modules,
    mode: "server",
    cacheRuntimePath: path.join(process.cwd(), "packages", "runtime", "src", "cache.ts"),
    generatedPathFor(absPath) {
      return absPath;
    },
    proxyPathFor(absPath) {
      return absPath;
    },
    actionStubPathFor(absPath) {
      return absPath;
    },
  });

  expect(transformed).toContain("__reoraWrapCache");
  expect(transformed).not.toContain("'use cache'");
});

test("buildApp ignores generated outputs in its cache key and only emits reachable slices", async () => {
  const result = await buildAppInChild(APP_ROOT);
  const serverPagePath = path.join(result.generatedDir, "server", "src", "app", "page.tsx");
  const serverRoutePath = path.join(result.generatedDir, "server", "src", "app", "api", "route.ts");
  const serverActionPath = path.join(result.generatedDir, "server", "src", "app", "actions.ts");
  const rscPagePath = path.join(result.generatedDir, "rsc", "src", "app", "page.tsx");
  const rscRoutePath = path.join(result.generatedDir, "rsc", "src", "app", "api", "route.ts");
  const clientCounterPath = path.join(result.generatedDir, "client", "src", "components", "counter-card.tsx");
  const clientDataPath = path.join(result.generatedDir, "client", "src", "lib", "data.ts");

  expect(await Bun.file(serverPagePath).exists()).toBe(false);
  expect(await Bun.file(serverRoutePath).exists()).toBe(true);
  expect(await Bun.file(serverActionPath).exists()).toBe(true);
  expect(await Bun.file(rscPagePath).exists()).toBe(true);
  expect(await Bun.file(rscRoutePath).exists()).toBe(false);
  expect(await Bun.file(clientCounterPath).exists()).toBe(true);
  expect(await Bun.file(clientDataPath).exists()).toBe(false);
  expect(result.actionModulePath).toBe(serverActionPath);

  const ignoredOutputPath = path.join(APP_ROOT, "dist", "ignored-build-key.json");
  try {
    await Bun.write(ignoredOutputPath, JSON.stringify({ touchedAt: Date.now() }));
    const rebuilt = await buildAppInChild(APP_ROOT, false);
    expect(rebuilt.buildId).toBe(result.buildId);
    expect(rebuilt.generatedDir).toBe(result.generatedDir);
  } finally {
    await rm(ignoredOutputPath, { force: true });
  }
});

test("react compiler plugin only targets app and generated client source files", () => {
  expect(shouldCompileWithReactCompiler("/workspace/apps/playground/src/components/counter-card.tsx")).toBe(true);
  expect(shouldCompileWithReactCompiler("/workspace/apps/playground/.reora/cache/generated/build123/client/src/components/counter-card.tsx")).toBe(true);
  expect(shouldCompileWithReactCompiler("/workspace/apps/playground/src/app/api/route.ts")).toBe(false);
  expect(shouldCompileWithReactCompiler("/workspace/apps/playground/src/app/actions.ts")).toBe(false);
  expect(shouldCompileWithReactCompiler("/workspace/packages/runtime/src/client-root.tsx")).toBe(false);
  expect(shouldCompileWithReactCompiler("/workspace/node_modules/react/index.js")).toBe(false);
});

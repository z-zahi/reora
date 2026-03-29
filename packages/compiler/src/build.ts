import path from "node:path";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { emitGeneratedSources } from "./emit";
import { splitGraph } from "./graph";
import { reactCompiler } from "./react-compiler";
import { scanProject } from "./scan";
import type { BuildResult, BuildRuntimeManifest, ClientManifest, ClientManifestEntry } from "./types";
import { MANIFEST_VERSION, type ResolvedReoraConfig } from "./config";
import { ensureDir, normalizeSlashes } from "./utils";

const buildResults = new Map<string, BuildResult>();
const buildKeys = new Map<string, string>();
const inFlightBuilds = new Map<string, Promise<BuildResult>>();

async function acquireBuildLock(rootDir: string): Promise<() => Promise<void>> {
  const lockDir = path.join(rootDir, ".reora", ".build-lock");
  await mkdir(path.dirname(lockDir), { recursive: true });

  while (true) {
    try {
      await mkdir(lockDir);
      return async () => {
        await rm(lockDir, { recursive: true, force: true });
      };
    } catch (error) {
      const isAlreadyLocked = error instanceof Error && "code" in error && error.code === "EEXIST";
      if (!isAlreadyLocked) {
        throw error;
      }
      await Bun.sleep(20);
    }
  }
}

async function collectBuildKey(config: ResolvedReoraConfig): Promise<string> {
  const directories = [
    config.rootDir,
    path.join(config.workspaceRoot, "packages", "compiler", "src"),
    path.join(config.workspaceRoot, "packages", "runtime", "src"),
    path.join(config.workspaceRoot, "packages", "protocol", "src"),
    path.join(config.workspaceRoot, "packages", "reora", "src"),
  ];
  const entries = new Set<string>();

  for (const directory of directories) {
    const files = new Bun.Glob("**/*").scan({
      cwd: directory,
      onlyFiles: true,
      absolute: true,
    });
    for await (const filePath of files) {
      const relativePath = normalizeSlashes(path.relative(directory, filePath));
      if (
        relativePath === ".reora"
        || relativePath.startsWith(".reora/")
        || relativePath === "dist"
        || relativePath.startsWith("dist/")
        || relativePath === "node_modules"
        || relativePath.startsWith("node_modules/")
        || relativePath === ".git"
        || relativePath.startsWith(".git/")
      ) {
        continue;
      }
      if (!/\.(tsx?|jsx?|json|css)$/.test(filePath) && !filePath.endsWith("reora.config.ts")) {
        continue;
      }
      const stat = await Bun.file(filePath).stat();
      entries.add(`${filePath}:${stat.size}:${stat.mtimeMs}`);
    }
  }

  return [...entries].toSorted().join("|");
}

async function persistBuildOutputs(result: Awaited<ReturnType<typeof Bun.build>>): Promise<void> {
  await Promise.all(result.outputs.map(async (artifact) => {
    await ensureDir(path.dirname(artifact.path));
    const bytes = await artifact.arrayBuffer();
    await Bun.write(artifact.path, bytes);
  }));
}

function assertFilesExist(paths: Iterable<string>, label: string): void {
  for (const filePath of paths) {
    if (!existsSync(filePath)) {
      throw new Error(`Missing ${label} asset: ${filePath}`);
    }
  }
}

function toPublicHref(baseDir: string, assetPrefix: string, outputPath: string): string {
  const relativePath = normalizeSlashes(path.relative(baseDir, outputPath));
  return `${assetPrefix}/${relativePath}`.replaceAll("//", "/");
}

function resolveMetafileEntry(
  metafile: NonNullable<Awaited<ReturnType<typeof Bun.build>>["metafile"]>,
  clientDir: string,
  entriesDir: string,
  entryFile: string,
): { outputPath: string; imports: string[] } {
  const relativeEntry = normalizeSlashes(path.relative(entriesDir, entryFile));

  for (const [outputPath, output] of Object.entries(metafile.outputs)) {
    const outputEntryPoint = normalizeSlashes(output.entryPoint ?? "");
    if (outputEntryPoint !== relativeEntry && !outputEntryPoint.endsWith(`/${relativeEntry}`)) {
      continue;
    }

    const resolvedOutput = path.isAbsolute(outputPath) ? outputPath : path.resolve(clientDir, outputPath);
    const imports = output.imports.map(item => {
      const resolved = path.isAbsolute(item.path) ? item.path : path.resolve(path.dirname(resolvedOutput), item.path);
      return resolved;
    });

    return {
      outputPath: resolvedOutput,
      imports,
    };
  }

  throw new Error(`Missing build output for entry "${relativeEntry}".`);
}

async function copyStaticStyles(config: ResolvedReoraConfig): Promise<void> {
  for (const style of config.styles) {
    await ensureDir(path.dirname(style.outputPath));
    await copyFile(style.sourcePath, style.outputPath);
  }
}

function buildRuntimeManifest(config: ResolvedReoraConfig): BuildRuntimeManifest {
  return {
    version: MANIFEST_VERSION,
    buildId: "",
    protocolVersion: config.experimental.protocolVersion,
    rootDir: config.rootDir,
    generatedDir: config.build.generatedDir,
    distDir: config.build.distDir,
    styles: config.styles.map(style => ({
      href: style.href,
      sourcePath: style.sourcePath,
      outputPath: style.outputPath,
    })),
  };
}

function buildClientManifest(
  config: ResolvedReoraConfig,
  buildId: string,
  runtimeEntry: { outputPath: string; imports: string[] },
  clientEntries: Array<{ moduleId: string; sourcePath: string; hasDefaultExport: boolean; exports: string[]; build: { outputPath: string; imports: string[] } }>,
): ClientManifest {
  const runtimeHref = toPublicHref(config.build.clientDir, config.build.assetPrefix, runtimeEntry.outputPath);
  const runtimeChunks = [runtimeHref, ...runtimeEntry.imports.map(item => toPublicHref(config.build.clientDir, config.build.assetPrefix, item))];
  const modules: ClientManifest["modules"] = {};

  for (const entry of clientEntries) {
    const browserHref = toPublicHref(config.build.clientDir, config.build.assetPrefix, entry.build.outputPath);
    const chunks = [browserHref, ...entry.build.imports.map(item => toPublicHref(config.build.clientDir, config.build.assetPrefix, item))];
    const manifestEntry: ClientManifestEntry = {
      id: entry.moduleId,
      moduleId: entry.moduleId,
      modulePath: entry.moduleId,
      sourcePath: entry.sourcePath,
      browserHref,
      outputPath: entry.build.outputPath,
      chunks,
      exports: entry.exports,
      hasDefaultExport: entry.hasDefaultExport,
    };
    modules[entry.moduleId] = manifestEntry;
  }

  return {
    version: MANIFEST_VERSION,
    buildId,
    protocolVersion: config.experimental.protocolVersion,
    runtime: {
      href: runtimeHref,
      outputPath: runtimeEntry.outputPath,
      chunks: runtimeChunks,
    },
    modules,
  };
}

function validateClientManifestAssets(
  runtimeEntry: { outputPath: string; imports: string[] },
  clientEntries: Array<{ build: { outputPath: string; imports: string[] } }>,
): void {
  assertFilesExist([runtimeEntry.outputPath, ...runtimeEntry.imports], "runtime");
  for (const entry of clientEntries) {
    assertFilesExist([entry.build.outputPath, ...entry.build.imports], "client");
  }
}

function createBuildId(buildKey: string): string {
  return createHash("sha1").update(buildKey).digest("hex").slice(0, 12);
}

async function writeManifest(filePath: string, value: unknown): Promise<void> {
  await ensureDir(path.dirname(filePath));
  await Bun.write(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function buildArtifactsExist(result: BuildResult | null): boolean {
  if (!result) {
    return false;
  }

  const manifestFiles = [
    path.join(result.manifestsDir, "routes.json"),
    path.join(result.manifestsDir, "actions.json"),
    path.join(result.manifestsDir, "cache.json"),
    path.join(result.manifestsDir, "client.json"),
    path.join(result.manifestsDir, "runtime.json"),
    result.manifests.client.runtime.outputPath,
    ...Object.values(result.manifests.client.modules).map(entry => entry.outputPath),
    ...result.config.styles.map(style => style.outputPath),
  ];

  return manifestFiles.every(filePath => existsSync(filePath));
}

export async function buildApp(options: { rootDir?: string; force?: boolean } = {}): Promise<BuildResult> {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const existingBuild = inFlightBuilds.get(rootDir);
  if (existingBuild) {
    return existingBuild;
  }

  const inFlight = (async () => {
    const releaseLock = await acquireBuildLock(rootDir);
    try {
      const project = await scanProject(rootDir);
      const buildKey = await collectBuildKey(project.config);
      const buildId = createBuildId(buildKey);
      const previousResult = buildResults.get(rootDir) ?? null;
      if (!options.force && previousResult && buildKeys.get(rootDir) === buildKey && buildArtifactsExist(previousResult)) {
        return previousResult;
      }

      const graph = splitGraph(project.routeManifest, project.modules, project.config.rootDir);
      const emitted = await emitGeneratedSources(project, graph, buildId);

      await rm(project.config.build.clientDir, { recursive: true, force: true });
      await rm(project.config.build.manifestsDir, { recursive: true, force: true });
      await ensureDir(project.config.build.clientDir);
      await ensureDir(project.config.build.manifestsDir);
      await copyStaticStyles(project.config);

      const browserBuild = await Bun.build({
        entrypoints: [emitted.runtimeEntry, ...emitted.clientEntries.map(entry => entry.entryFile)],
        outdir: project.config.build.clientDir,
        root: emitted.entriesDir,
        target: "browser",
        format: "esm",
        packages: "bundle",
        splitting: true,
        sourcemap: "external",
        publicPath: `${project.config.build.assetPrefix.replace(/\/+$/, "")}/`,
        naming: {
          entry: "[name]-[hash].[ext]",
          chunk: project.config.build.chunkNaming,
        },
        plugins: project.config.reactCompiler.enabled
          ? [reactCompiler({
              filter: project.config.reactCompiler.filter,
              reactCompilerConfig: project.config.reactCompiler.reactCompilerConfig,
            })]
          : [],
        metafile: true,
      });

      if (!browserBuild.success) {
        throw new Error(browserBuild.logs.map(log => log.message).join("\n"));
      }
      await persistBuildOutputs(browserBuild);
      if (!browserBuild.metafile) {
        throw new Error("Expected a build metafile from the browser build.");
      }

      const runtimeBuild = resolveMetafileEntry(
        browserBuild.metafile,
        project.config.build.clientDir,
        emitted.entriesDir,
        emitted.runtimeEntry,
      );

      const clientEntryBuilds = emitted.clientEntries.map((entry) => {
        const resolved = resolveMetafileEntry(
          browserBuild.metafile!,
          project.config.build.clientDir,
          emitted.entriesDir,
          entry.entryFile,
        );
        const module = project.modules[entry.modulePath];
        if (!module) {
          throw new Error(`Missing module metadata for ${entry.modulePath}.`);
        }
        return {
          moduleId: entry.moduleId,
          sourcePath: entry.sourcePath,
          hasDefaultExport: module.hasDefaultExport,
          exports: module.exports,
          build: resolved,
        };
      });
      validateClientManifestAssets(runtimeBuild, clientEntryBuilds);

      const runtimeManifest = {
        ...buildRuntimeManifest(project.config),
        buildId,
        generatedDir: emitted.generatedDir,
      };
      const clientManifest = buildClientManifest(project.config, buildId, runtimeBuild, clientEntryBuilds);

      await writeManifest(path.join(project.config.build.manifestsDir, "routes.json"), project.routeManifest);
      await writeManifest(path.join(project.config.build.manifestsDir, "actions.json"), emitted.actionManifest);
      await writeManifest(path.join(project.config.build.manifestsDir, "cache.json"), project.cacheManifest);
      await writeManifest(path.join(project.config.build.manifestsDir, "client.json"), clientManifest);
      await writeManifest(path.join(project.config.build.manifestsDir, "runtime.json"), runtimeManifest);

      const result: BuildResult = {
        buildId,
        rootDir: project.config.rootDir,
        distDir: project.config.build.distDir,
        manifestsDir: project.config.build.manifestsDir,
        generatedDir: emitted.generatedDir,
        config: project.config,
        manifests: {
          routes: project.routeManifest,
          actions: emitted.actionManifest,
          cache: project.cacheManifest,
          client: clientManifest,
          runtime: runtimeManifest,
        },
      };

      buildResults.set(rootDir, result);
      buildKeys.set(rootDir, buildKey);
      return result;
    } finally {
      await releaseLock();
      inFlightBuilds.delete(rootDir);
    }
  })();

  inFlightBuilds.set(rootDir, inFlight);
  return inFlight;
}

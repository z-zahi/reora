import path from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { loadReoraConfig } from "@reora/compiler";
import type { ActionManifest, BuildResult, BuildRuntimeManifest, CacheManifest, ClientManifest, RouteManifest } from "@reora/compiler";

const productionBuilds = new Map<string, Promise<BuildResult>>();

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

export async function loadBuildArtifacts(rootDir: string): Promise<BuildResult> {
  const normalizedRoot = path.resolve(rootDir);
  const existing = productionBuilds.get(normalizedRoot);
  if (existing) {
    return existing;
  }

  const pending = (async () => {
    const config = await loadReoraConfig(normalizedRoot);
    const manifestsDir = config.build.manifestsDir;
    const requiredFiles = [
      path.join(manifestsDir, "routes.json"),
      path.join(manifestsDir, "actions.json"),
      path.join(manifestsDir, "cache.json"),
      path.join(manifestsDir, "client.json"),
      path.join(manifestsDir, "runtime.json"),
    ];

    for (const filePath of requiredFiles) {
      if (!existsSync(filePath)) {
        throw new Error(`Missing build artifact "${filePath}". Run 'reora build' first.`);
      }
    }

    const [routes, actions, cache, client, runtime] = await Promise.all([
      readJson<RouteManifest>(path.join(manifestsDir, "routes.json")),
      readJson<ActionManifest>(path.join(manifestsDir, "actions.json")),
      readJson<CacheManifest>(path.join(manifestsDir, "cache.json")),
      readJson<ClientManifest>(path.join(manifestsDir, "client.json")),
      readJson<BuildRuntimeManifest>(path.join(manifestsDir, "runtime.json")),
    ]);

    return {
      buildId: runtime.buildId,
      rootDir: config.rootDir,
      distDir: config.build.distDir,
      manifestsDir,
      generatedDir: runtime.generatedDir,
      config,
      manifests: {
        routes,
        actions,
        cache,
        client,
        runtime,
      },
    } satisfies BuildResult;
  })();

  productionBuilds.set(normalizedRoot, pending);
  return pending;
}

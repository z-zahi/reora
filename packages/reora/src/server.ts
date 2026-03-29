import path from "node:path";
import { buildApp, loadReoraConfig, type BuildResult } from "@reora/compiler";
import { startServer } from "@reora/runtime";

function resolveRootDir(rootDir?: string): string {
  return path.resolve(rootDir ?? process.cwd());
}

export async function buildProject(options: { rootDir?: string; force?: boolean } = {}): Promise<BuildResult> {
  return buildApp({
    rootDir: resolveRootDir(options.rootDir),
    force: options.force,
  });
}

export async function startDevelopmentServer(rootDir?: string): Promise<Bun.Server<unknown>> {
  const resolvedRoot = resolveRootDir(rootDir);
  const config = await loadReoraConfig(resolvedRoot);
  return startServer({
    rootDir: resolvedRoot,
    mode: "development",
    port: config.server.port,
    hostname: config.server.hostname,
  });
}

export async function startProductionServer(rootDir?: string): Promise<Bun.Server<unknown>> {
  const resolvedRoot = resolveRootDir(rootDir);
  const config = await loadReoraConfig(resolvedRoot);
  return startServer({
    rootDir: resolvedRoot,
    mode: "production",
    port: config.server.port,
    hostname: config.server.hostname,
  });
}

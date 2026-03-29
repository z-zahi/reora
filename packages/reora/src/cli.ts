#!/usr/bin/env bun
import { buildProject, startDevelopmentServer, startProductionServer } from "./server";

function printUsage(): void {
  console.log("Usage: reora <dev|build|start> [rootDir]");
}

async function main(): Promise<void> {
  const [, , command, rootDir] = process.argv;

  if (!command) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (command === "build") {
    const startedAt = performance.now();
    const result = await buildProject({ rootDir, force: true });
    const finishedAt = performance.now();
    console.log(`[reora] build completed in ${(finishedAt - startedAt).toFixed(2)}ms`);
    console.log(`[reora] manifests: ${result.manifestsDir}`);
    console.log(`[reora] generated sources: ${result.generatedDir}`);
    return;
  }

  if (command === "dev") {
    const server = await startDevelopmentServer(rootDir);
    console.log(`[reora] dev server listening on http://${server.hostname}:${server.port}`);
    return;
  }

  if (command === "start") {
    const server = await startProductionServer(rootDir);
    console.log(`[reora] production server listening on http://${server.hostname}:${server.port}`);
    return;
  }

  printUsage();
  process.exitCode = 1;
}

await main();

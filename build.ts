#!/usr/bin/env bun
import { buildProject } from "./packages/reora/src/index";

const startedAt = performance.now();
const result = await buildProject({
  rootDir: new URL("./apps/playground", import.meta.url).pathname,
  force: true,
});
const finishedAt = performance.now();

console.log(`[reora] build completed in ${(finishedAt - startedAt).toFixed(2)}ms`);
console.log(`[reora] manifests: ${result.manifestsDir}`);
console.log(`[reora] generated sources: ${result.generatedDir}`);

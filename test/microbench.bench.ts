import path from "node:path";
import { buildApp, scanProject } from "../packages/compiler/src/index";

const APP_ROOT = path.join(process.cwd(), "apps", "playground");
const bench = (globalThis as { bench?: (name: string, fn: () => unknown) => void }).bench ?? (() => {});

bench("scan project", async () => {
  await scanProject(APP_ROOT);
});

bench("build app", async () => {
  await buildApp({ rootDir: APP_ROOT, force: true });
});

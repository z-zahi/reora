import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const WORKSPACE_ROOT = process.cwd();
const PLAYGROUND_ROOT = path.join(WORKSPACE_ROOT, "apps", "playground");
const COMPILER_MODULE_URL = pathToFileURL(path.join(WORKSPACE_ROOT, "packages", "compiler", "src", "index.ts")).href;
const RUNTIME_SERVER_MODULE_URL = pathToFileURL(path.join(WORKSPACE_ROOT, "packages", "runtime", "src", "server.ts")).href;

const tempRoots: string[] = [];
const childProcesses: Bun.Subprocess[] = [];

function buildReadyFilePath(): string {
  return path.join(WORKSPACE_ROOT, `.tmp-reora-ready-${crypto.randomUUID()}.json`);
}

async function createTempAppCopy(): Promise<string> {
  const tempRoot = await mkdtemp(path.join(WORKSPACE_ROOT, ".tmp-reora-"));
  const appRoot = path.join(tempRoot, "playground");
  await cp(PLAYGROUND_ROOT, appRoot, { recursive: true });
  await rm(path.join(appRoot, "dist"), { recursive: true, force: true });
  await rm(path.join(appRoot, ".reora"), { recursive: true, force: true });
  tempRoots.push(tempRoot);
  return appRoot;
}

async function readProcessStderr(child: Bun.Subprocess): Promise<string> {
  if (!child.stderr || typeof child.stderr === "number") {
    return "";
  }
  return new Response(child.stderr).text();
}

async function waitForReadyFile(readyFile: string, child: Bun.Subprocess, timeoutMs = 15_000): Promise<{ port: number }> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (existsSync(readyFile)) {
      return JSON.parse(await readFile(readyFile, "utf8")) as { port: number };
    }

    const result = await Promise.race([
      child.exited.then(code => ({ exited: true as const, code })),
      Bun.sleep(50).then(() => ({ exited: false as const })),
    ]);

    if (result.exited) {
      throw new Error(`Server process exited with code ${result.code} before becoming ready.\n${await readProcessStderr(child)}`);
    }
  }

  child.kill();
  throw new Error(`Timed out waiting for "${readyFile}".\n${await readProcessStderr(child)}`);
}

async function spawnServerProcess(script: string): Promise<{ child: Bun.Subprocess; baseUrl: string }> {
  const readyFile = buildReadyFilePath();
  const child = Bun.spawn({
    cmd: [process.execPath, "-e", script],
    cwd: WORKSPACE_ROOT,
    env: {
      ...process.env,
      REORA_READY_FILE: readyFile,
    },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  childProcesses.push(child);

  const ready = await waitForReadyFile(readyFile, child);
  await rm(readyFile, { force: true });
  return {
    child,
    baseUrl: `http://127.0.0.1:${ready.port}`,
  };
}

function developmentServerScript(rootDir: string): string {
  return `
    import { writeFile } from "node:fs/promises";
    const { startServer } = await import(${JSON.stringify(RUNTIME_SERVER_MODULE_URL)});
    const server = startServer({
      rootDir: ${JSON.stringify(rootDir)},
      mode: "development",
      hostname: "127.0.0.1",
      port: 0,
    });
    await writeFile(process.env.REORA_READY_FILE, JSON.stringify({ port: server.port }));
  `;
}

function productionServerWithBuildScript(buildRootDir: string, rootDir: string): string {
  return `
    import { writeFile } from "node:fs/promises";
    const { buildApp } = await import(${JSON.stringify(COMPILER_MODULE_URL)});
    const { startServer } = await import(${JSON.stringify(RUNTIME_SERVER_MODULE_URL)});
    const build = await buildApp({ rootDir: ${JSON.stringify(buildRootDir)}, force: true });
    const server = startServer({
      rootDir: ${JSON.stringify(rootDir)},
      mode: "production",
      hostname: "127.0.0.1",
      port: 0,
      build,
    });
    await writeFile(process.env.REORA_READY_FILE, JSON.stringify({ port: server.port }));
  `;
}

function extractCsrfToken(html: string): string {
  const match = html.match(/<meta name="reora-csrf" content="([^"]+)"/);
  if (!match?.[1]) {
    throw new Error("Missing CSRF token meta tag.");
  }
  return match[1];
}

async function readStreamUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean,
  timeoutMs: number,
): Promise<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    const result = await Promise.race([
      reader.read(),
      Bun.sleep(remaining).then(() => {
        throw new Error("Timed out waiting for stream data.");
      }),
    ]);

    if (result.done) {
      throw new Error("Expected a live stream event but the stream closed.");
    }

    buffer += decoder.decode(result.value, { stream: true });
    if (predicate(buffer)) {
      return buffer;
    }
  }

  throw new Error("Timed out waiting for the expected stream payload.");
}

async function waitForText(url: string, expected: string, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const response = await fetch(url);
    const text = await response.text();
    if (text.includes(expected)) {
      return text;
    }
    await Bun.sleep(100);
  }

  throw new Error(`Timed out waiting for "${expected}" from ${url}.`);
}

afterEach(async () => {
  while (childProcesses.length > 0) {
    const child = childProcesses.pop();
    if (!child) {
      continue;
    }
    child.kill();
    await child.exited.catch(() => {});
  }

  while (tempRoots.length > 0) {
    const tempRoot = tempRoots.pop();
    if (!tempRoot) {
      continue;
    }
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("startServer honors supplied build artifacts", async () => {
  const missingRoot = path.join(WORKSPACE_ROOT, ".tmp-reora-missing-root");
  const { baseUrl } = await spawnServerProcess(productionServerWithBuildScript(PLAYGROUND_ROOT, missingRoot));

  const response = await fetch(`${baseUrl}/`);
  const html = await response.text();

  expect(response.status).toBe(200);
  expect(html).toContain("__REORA_BOOT__");
  expect(html).toContain("Bun-native React Server Components");
});

test("native form actions accept hidden CSRF and _action fields", async () => {
  const { baseUrl } = await spawnServerProcess(developmentServerScript(PLAYGROUND_ROOT));

  const pageResponse = await fetch(`${baseUrl}/`);
  const html = await pageResponse.text();
  const csrfToken = extractCsrfToken(html);
  const cookieHeader = pageResponse.headers.get("set-cookie")?.split(";", 1)[0] ?? "";

  const formBody = new URLSearchParams();
  formBody.set("_action", "src/app/actions.ts#incrementCounter");
  formBody.set("_csrf", csrfToken);
  formBody.set("args", JSON.stringify([1]));

  const actionResponse = await fetch(`${baseUrl}/_reora/actions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookieHeader,
    },
    body: formBody,
  });
  const payload = await actionResponse.json() as { ok: boolean; result?: { count: number } };

  expect(actionResponse.status).toBe(200);
  expect(payload.ok).toBe(true);
  expect(payload.result?.count).toBe(3);
});

test("server actions reject invalid CSRF tokens", async () => {
  const { baseUrl } = await spawnServerProcess(developmentServerScript(PLAYGROUND_ROOT));

  const pageResponse = await fetch(`${baseUrl}/`);
  const cookieHeader = pageResponse.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
  const formBody = new URLSearchParams();
  formBody.set("_action", "src/app/actions.ts#incrementCounter");
  formBody.set("_csrf", "invalid-token");
  formBody.set("args", JSON.stringify([1]));

  const actionResponse = await fetch(`${baseUrl}/_reora/actions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookieHeader,
    },
    body: formBody,
  });
  const payload = await actionResponse.json() as { ok: boolean; error?: string };

  expect(actionResponse.status).toBe(403);
  expect(payload.ok).toBe(false);
  expect(payload.error).toBe("Invalid CSRF token.");
});

test("development server rebuilds changed routes without restarting", async () => {
  const appRoot = await createTempAppCopy();
  const layoutPath = path.join(appRoot, "src", "app", "layout.tsx");
  const { baseUrl } = await spawnServerProcess(developmentServerScript(appRoot));

  const liveReloadResponse = await fetch(`${baseUrl}/_reora/live`);
  expect(liveReloadResponse.status).toBe(200);
  expect(liveReloadResponse.body).toBeTruthy();

  const liveReloadReader = liveReloadResponse.body!.getReader();
  const readyEvent = await readStreamUntil(liveReloadReader, text => text.includes("event: ready"), 5_000);
  expect(readyEvent).toContain("event: ready");

  const originalSource = await readFile(layoutPath, "utf8");
  const marker = "Reora Dev Refresh";
  await writeFile(layoutPath, originalSource.replace("Bun-native React Server Components", marker));

  const reloadEvent = await readStreamUntil(liveReloadReader, text => text.includes("event: reload"), 15_000);
  expect(reloadEvent).toContain("event: reload");

  const pageHtml = await waitForText(`${baseUrl}/`, marker, 15_000);
  expect(pageHtml).toContain(marker);

  await liveReloadReader.cancel();
});

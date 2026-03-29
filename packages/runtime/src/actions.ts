import { pathToFileURL } from "node:url";
import type { ActionManifest, ResolvedReoraConfig } from "@reora/compiler";
import { resolveRequestOrigin } from "./request-context";

interface ParsedActionPayload {
  id?: string;
  args: unknown[];
  csrfToken?: string;
}

class ActionRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ActionRequestError";
    this.status = status;
  }
}

function assertSameOrigin(request: Request, config: ResolvedReoraConfig): void {
  const origin = request.headers.get("origin");
  if (!origin) {
    return;
  }

  const requestOrigin = resolveRequestOrigin(request, config.server.trustProxyHeaders);
  if (origin !== requestOrigin) {
    throw new ActionRequestError(403, "Cross-origin action requests are not allowed.");
  }
}

function readCsrfToken(cookieHeader: string | null): string | null {
  if (!cookieHeader) {
    return null;
  }

  for (const item of cookieHeader.split(";")) {
    const [name, value] = item.trim().split("=", 2);
    if (name === "reora.csrf" && value) {
      return value;
    }
  }

  return null;
}

function assertBodySize(request: Request, config: ResolvedReoraConfig): void {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > config.server.actions.bodyLimitBytes) {
    throw new ActionRequestError(413, `Action payload exceeds ${config.server.actions.bodyLimitBytes} bytes.`);
  }
}

async function parsePayload(request: Request): Promise<ParsedActionPayload> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    let payload: { id?: string; _action?: string; args?: unknown[]; _csrf?: string };
    try {
      payload = await request.json() as { id?: string; _action?: string; args?: unknown[]; _csrf?: string };
    } catch {
      throw new ActionRequestError(400, "Invalid JSON action payload.");
    }
    return {
      id: payload.id ?? payload._action,
      args: Array.isArray(payload.args) ? payload.args : [],
      csrfToken: typeof payload._csrf === "string" ? payload._csrf : undefined,
    };
  }

  if (
    contentType.includes("multipart/form-data")
    || contentType.includes("application/x-www-form-urlencoded")
  ) {
    const formData = await request.formData();
    const id = formData.get("id") ?? formData.get("_action");
    const argsField = formData.get("args");
    if (typeof argsField === "string") {
      let parsedArgs: unknown[];
      try {
        parsedArgs = JSON.parse(argsField) as unknown[];
      } catch {
        throw new ActionRequestError(400, "Invalid form action arguments.");
      }
      return {
        id: typeof id === "string" ? id : undefined,
        args: parsedArgs,
        csrfToken: typeof formData.get("_csrf") === "string" ? formData.get("_csrf") as string : undefined,
      };
    }
    return {
      id: typeof id === "string" ? id : undefined,
      args: [formData],
      csrfToken: typeof formData.get("_csrf") === "string" ? formData.get("_csrf") as string : undefined,
    };
  }

  throw new ActionRequestError(415, `Unsupported action content type "${contentType || "unknown"}".`);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ActionRequestError(504, `Action timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createCsrfToken(): string {
  return crypto.randomUUID();
}

export async function handleActionRequest(
  request: Request,
  manifest: ActionManifest,
  config: ResolvedReoraConfig,
): Promise<Response> {
  let hookContext: {
    request: Request;
    actionId: string;
    args: unknown[];
  } | null = null;
  try {
    assertBodySize(request, config);
    assertSameOrigin(request, config);

    const payload = await parsePayload(request);
    const cookieToken = readCsrfToken(request.headers.get("cookie"));
    const submittedToken = request.headers.get("X-Reora-CSRF") ?? payload.csrfToken ?? null;
    if (!cookieToken || !submittedToken || cookieToken !== submittedToken) {
      return Response.json({ ok: false, error: "Invalid CSRF token." }, { status: 403 });
    }
    if (!payload.id) {
      return Response.json({ ok: false, error: "Invalid action payload." }, { status: 400 });
    }

    const entry = manifest.actions[payload.id];
    if (!entry) {
      return Response.json({ ok: false, error: `Unknown action "${payload.id}".` }, { status: 404 });
    }

    hookContext = {
      request,
      actionId: payload.id,
      args: payload.args,
    };
    await config.server.actions.hooks?.authorize?.(hookContext);
    await config.server.actions.hooks?.beforeInvoke?.(hookContext);

    const moduleUrl = pathToFileURL(entry.modulePath).href;
    const mod = await import(moduleUrl);
    const action = mod[entry.exportName];
    if (typeof action !== "function") {
      return Response.json({ ok: false, error: `Action export "${entry.exportName}" is not callable.` }, { status: 500 });
    }

    const result = await withTimeout(Promise.resolve(action(...payload.args)), config.server.actions.timeoutMs);
    await config.server.actions.hooks?.afterInvoke?.({
      ...hookContext,
      result,
    });
    return Response.json({ ok: true, result });
  } catch (error) {
    await config.server.actions.hooks?.onError?.({
      request,
      actionId: hookContext?.actionId ?? "unknown",
      args: hookContext?.args ?? [],
      error,
    });
    const status = error instanceof ActionRequestError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unknown action failure.";
    return Response.json({ ok: false, error: message }, { status });
  }
}

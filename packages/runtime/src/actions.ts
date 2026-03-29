import { pathToFileURL } from "node:url";
import type { ActionManifest, ResolvedReoraConfig } from "@reora/compiler";
import { isRedirectError } from "./navigation";
import { readRequestMutationState } from "./request-state";
import { resolveRequestOrigin } from "./request-context";

type ActionTransport = "browser-form" | "fetch-form" | "fetch-json";

interface ParsedActionPayload {
  id?: string;
  args: unknown[];
  csrfToken?: string;
  transport: ActionTransport;
  reactActionRequest: boolean;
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

function isFrameworkField(name: string): boolean {
  return name === "id"
    || name === "_action"
    || name === "args"
    || name === "_bound"
    || name === "_csrf"
    || name === "$ACTION_KEY"
    || name.startsWith("$ACTION_ID_")
    || name.startsWith("$ACTION_REF_")
    || name.startsWith("$ACTION_");
}

function stripFrameworkFields(formData: FormData): FormData {
  const next = new FormData();
  for (const [name, value] of formData.entries()) {
    if (isFrameworkField(name)) {
      continue;
    }
    next.append(name, value);
  }
  return next;
}

function readReactActionId(formData: FormData): string | undefined {
  for (const [name] of formData.entries()) {
    if (name.startsWith("$ACTION_ID_")) {
      return decodeURIComponent(name.slice("$ACTION_ID_".length));
    }
  }
  return undefined;
}

function parseBoundArgs(serialized: FormDataEntryValue | null): unknown[] {
  if (typeof serialized !== "string" || serialized.length === 0) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new ActionRequestError(400, "Invalid bound server action arguments.");
  }

  if (!Array.isArray(parsed)) {
    throw new ActionRequestError(400, "Bound server action arguments must be an array.");
  }
  return parsed;
}

async function parsePayload(request: Request): Promise<ParsedActionPayload> {
  const contentType = request.headers.get("content-type") ?? "";
  const transportHeader = request.headers.get("X-Reora-Transport");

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
      transport: "fetch-json",
      reactActionRequest: false,
    };
  }

  if (
    contentType.includes("multipart/form-data")
    || contentType.includes("application/x-www-form-urlencoded")
  ) {
    const formData = await request.formData();
    const directId = formData.get("id") ?? formData.get("_action");
    const reactActionId = readReactActionId(formData);
    const transport: ActionTransport = transportHeader === "fetch"
      ? "fetch-form"
      : reactActionId
        ? "browser-form"
        : "fetch-form";
    const argsField = formData.get("args");
    if (typeof argsField === "string") {
      let parsedArgs: unknown[];
      try {
        parsedArgs = JSON.parse(argsField) as unknown[];
      } catch {
        throw new ActionRequestError(400, "Invalid form action arguments.");
      }
      return {
        id: typeof directId === "string" ? directId : undefined,
        args: parsedArgs,
        csrfToken: typeof formData.get("_csrf") === "string" ? formData.get("_csrf") as string : undefined,
        transport,
        reactActionRequest: false,
      };
    }

    const boundArgs = parseBoundArgs(formData.get("_bound"));
    const cleanedFormData = stripFrameworkFields(formData);
    return {
      id: typeof directId === "string"
        ? directId
        : reactActionId,
      args: [...boundArgs, cleanedFormData],
      csrfToken: typeof formData.get("_csrf") === "string" ? formData.get("_csrf") as string : undefined,
      transport,
      reactActionRequest: Boolean(reactActionId),
    };
  }

  throw new ActionRequestError(415, `Unsupported action content type "${contentType || "unknown"}".`);
}

function assertCsrfToken(request: Request, payload: ParsedActionPayload): void {
  const cookieToken = readCsrfToken(request.headers.get("cookie"));
  const submittedToken = request.headers.get("X-Reora-CSRF") ?? payload.csrfToken ?? null;

  if (submittedToken) {
    if (!cookieToken || cookieToken !== submittedToken) {
      throw new ActionRequestError(403, "Invalid CSRF token.");
    }
    return;
  }

  if (payload.transport === "browser-form" && payload.reactActionRequest && cookieToken) {
    return;
  }

  throw new ActionRequestError(403, "Invalid CSRF token.");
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

function redirectBack(request: Request, config: ResolvedReoraConfig): Response {
  const fallback = new URL("/", resolveRequestOrigin(request, config.server.trustProxyHeaders)).toString();
  const location = request.headers.get("referer") ?? fallback;
  return Response.redirect(location, 303);
}

function createJsonActionResponse(result: unknown, request: Request, config: ResolvedReoraConfig): Response {
  const mutationState = readRequestMutationState();
  return Response.json({
    ok: true,
    result,
    refresh: mutationState.refresh || mutationState.cookiesChanged || mutationState.revalidatedPaths.length > 0 || mutationState.revalidatedTags.length > 0,
  });
}

function createBrowserFormSuccessResponse(request: Request, config: ResolvedReoraConfig): Response {
  return redirectBack(request, config);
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
  let transport: ActionTransport = "fetch-json";

  try {
    assertBodySize(request, config);
    assertSameOrigin(request, config);

    const payload = await parsePayload(request);
    transport = payload.transport;
    assertCsrfToken(request, payload);

    if (!payload.id) {
      throw new ActionRequestError(400, "Invalid action payload.");
    }

    const entry = manifest.actions[payload.id];
    if (!entry) {
      throw new ActionRequestError(404, `Unknown action "${payload.id}".`);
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
      throw new ActionRequestError(500, `Action export "${entry.exportName}" is not callable.`);
    }

    const result = await withTimeout(Promise.resolve(action(...payload.args)), config.server.actions.timeoutMs);
    await config.server.actions.hooks?.afterInvoke?.({
      ...hookContext,
      result,
    });

    if (transport === "browser-form") {
      return createBrowserFormSuccessResponse(request, config);
    }
    return createJsonActionResponse(result, request, config);
  } catch (error) {
    await config.server.actions.hooks?.onError?.({
      request,
      actionId: hookContext?.actionId ?? "unknown",
      args: hookContext?.args ?? [],
      error,
    });

    if (isRedirectError(error)) {
      if (transport === "browser-form") {
        return Response.redirect(error.location, error.status);
      }
      return Response.json({ ok: true, redirect: error.location }, { status: 200 });
    }

    const status = error instanceof ActionRequestError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Unknown action failure.";
    if (transport === "browser-form") {
      return new Response(message, {
        status,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }
    return Response.json({ ok: false, error: message }, { status });
  }
}

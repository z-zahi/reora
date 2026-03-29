import { getRequestState, appendResponseCookie } from "./request-state";

export interface CookieRecord {
  name: string;
  value: string;
}

export interface CookieOptions {
  domain?: string;
  expires?: Date;
  httpOnly?: boolean;
  maxAge?: number;
  path?: string;
  sameSite?: "lax" | "strict" | "none" | "Lax" | "Strict" | "None";
  secure?: boolean;
}

function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }

  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const name = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();
    cookies.set(name, decodeURIComponent(value));
  }

  return cookies;
}

function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const segments = [`${name}=${encodeURIComponent(value)}`];
  segments.push(`Path=${options.path ?? "/"}`);

  if (options.domain) {
    segments.push(`Domain=${options.domain}`);
  }
  if (options.maxAge !== undefined) {
    segments.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  }
  if (options.expires) {
    segments.push(`Expires=${options.expires.toUTCString()}`);
  }
  if (options.httpOnly) {
    segments.push("HttpOnly");
  }
  if (options.secure) {
    segments.push("Secure");
  }
  if (options.sameSite) {
    const normalized = options.sameSite.slice(0, 1).toUpperCase() + options.sameSite.slice(1).toLowerCase();
    segments.push(`SameSite=${normalized}`);
  }

  return segments.join("; ");
}

class MutableRequestCookies {
  readonly #cookies: Map<string, string>;

  constructor(cookieHeader: string | null) {
    this.#cookies = parseCookieHeader(cookieHeader);
  }

  get(name: string): CookieRecord | undefined {
    const value = this.#cookies.get(name);
    if (value === undefined) {
      return undefined;
    }
    return { name, value };
  }

  getAll(): CookieRecord[] {
    return [...this.#cookies.entries()].map(([name, value]) => ({ name, value }));
  }

  has(name: string): boolean {
    return this.#cookies.has(name);
  }

  set(name: string, value: string, options: CookieOptions = {}): void {
    this.#cookies.set(name, value);
    appendResponseCookie(serializeCookie(name, value, options));
  }

  delete(name: string, options: CookieOptions = {}): void {
    this.#cookies.delete(name);
    appendResponseCookie(serializeCookie(name, "", {
      ...options,
      expires: new Date(0),
      maxAge: 0,
    }));
  }
}

export async function cookies(): Promise<MutableRequestCookies> {
  const state = getRequestState();
  if (!state) {
    throw new Error("cookies() is only available during a request.");
  }
  return new MutableRequestCookies(state.request.headers.get("cookie"));
}

export async function headers(): Promise<Headers> {
  const state = getRequestState();
  if (!state) {
    throw new Error("headers() is only available during a request.");
  }
  return state.request.headers;
}

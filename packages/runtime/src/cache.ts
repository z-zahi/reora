import { AsyncLocalStorage } from "node:async_hooks";
import type { CacheAdapter, CacheSnapshot } from "@reora/compiler";
import { markActionRefresh, markRevalidatedPath, markRevalidatedTag } from "./request-state";

interface RequestCacheContext {
  memo: Map<string, Promise<unknown>>;
  fetchMemo: Map<string, Promise<Response>>;
  path?: string;
}

interface CacheScope {
  ttl?: number;
  tags: Set<string>;
}

export class InMemoryCacheAdapter implements CacheAdapter {
  readonly #entries = new Map<string, CacheSnapshot>();

  async get(key: string): Promise<CacheSnapshot | undefined> {
    return this.#entries.get(key);
  }

  async set(key: string, value: CacheSnapshot): Promise<void> {
    this.#entries.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.#entries.delete(key);
  }

  entries(): Iterable<[string, CacheSnapshot]> {
    return this.#entries.entries();
  }

  clear(): void {
    this.#entries.clear();
  }
}

const requestStorage = new AsyncLocalStorage<RequestCacheContext>();
const scopeStorage = new AsyncLocalStorage<CacheScope>();
let activeAdapter: CacheAdapter = new InMemoryCacheAdapter();
const nativeFetch = globalThis.fetch.bind(globalThis);

function stableSerializeHeaders(headers: Headers): string {
  const entries: Array<[string, string]> = [];
  headers.forEach((value, key) => {
    entries.push([key, value]);
  });
  return JSON.stringify(entries.sort(([left], [right]) => left.localeCompare(right)));
}

function createFetchMemoKey(input: RequestInfo | URL, init?: RequestInit): string | null {
  const request = input instanceof Request ? new Request(input, init) : new Request(input, init);
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return null;
  }

  return JSON.stringify({
    url: request.url,
    method,
    cache: request.cache,
    credentials: request.credentials,
    destination: request.destination,
    integrity: request.integrity,
    mode: request.mode,
    redirect: request.redirect,
    referrer: request.referrer,
    referrerPolicy: request.referrerPolicy,
    headers: stableSerializeHeaders(request.headers),
  });
}

async function requestMemoizedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const context = requestStorage.getStore();
  const key = context ? createFetchMemoKey(input, init) : null;
  if (!context || !key) {
    return nativeFetch(input, init);
  }

  const existing = context.fetchMemo.get(key);
  if (existing) {
    return (await existing).clone();
  }

  const pending = nativeFetch(input, init).catch((error) => {
    context.fetchMemo.delete(key);
    throw error;
  });
  context.fetchMemo.set(key, pending);
  return (await pending).clone();
}

if (!(globalThis.fetch as typeof fetch & { __reoraWrapped?: boolean }).__reoraWrapped) {
  const wrapped = requestMemoizedFetch as typeof fetch & { __reoraWrapped?: boolean };
  wrapped.__reoraWrapped = true;
  globalThis.fetch = wrapped;
}

function stableSerialize(value: unknown): string {
  if (value === null || value === undefined) {
    return JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => stableSerialize(item)).join(",")}]`;
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, nested]) => `${JSON.stringify(key)}:${stableSerialize(nested)}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}

async function collectEntries(adapter: CacheAdapter): Promise<Array<[string, CacheSnapshot]>> {
  const value = await adapter.entries();
  if (Symbol.asyncIterator in Object(value)) {
    const entries: Array<[string, CacheSnapshot]> = [];
    for await (const item of value as AsyncIterable<[string, CacheSnapshot]>) {
      entries.push(item);
    }
    return entries;
  }
  if (Symbol.iterator in Object(value)) {
    return [...(value as Iterable<[string, CacheSnapshot]>)];
  }
  return value as Array<[string, CacheSnapshot]>;
}

export function configureCacheRuntime(adapter?: CacheAdapter): void {
  activeAdapter = adapter ?? new InMemoryCacheAdapter();
}

export function createCacheKey(id: string, args: unknown[]): string {
  return `${id}:${stableSerialize(args)}`;
}

export async function withRequestCache<T>(path: string | undefined, fn: () => Promise<T>): Promise<T> {
  const existing = requestStorage.getStore();
  if (existing) {
    const previousPath = existing.path;
    if (path !== undefined) {
      existing.path = path;
    }
    try {
      return await fn();
    } finally {
      existing.path = previousPath;
    }
  }

  return requestStorage.run(
    {
      memo: new Map(),
      fetchMemo: new Map(),
      path,
    },
    fn,
  );
}

export function cacheLife(seconds: number): void {
  const scope = scopeStorage.getStore();
  if (!scope) {
    throw new Error("cacheLife() must be called inside a cached scope.");
  }
  scope.ttl = seconds;
}

export function cacheTag(...tags: string[]): void {
  const scope = scopeStorage.getStore();
  if (!scope) {
    throw new Error("cacheTag() must be called inside a cached scope.");
  }
  for (const tag of tags) {
    scope.tags.add(tag);
  }
}

export function assertCacheSafeRequestAccess(label: string): void {
  if (scopeStorage.getStore()) {
    throw new Error(`${label} cannot be read inside a cached scope. Read request data before entering 'use cache'.`);
  }
}

export async function wrapCache<T>(options: {
  id: string;
  args: unknown[];
  compute: () => Promise<T>;
}): Promise<T> {
  const key = createCacheKey(options.id, options.args);
  const requestContext = requestStorage.getStore();
  if (requestContext?.memo.has(key)) {
    return requestContext.memo.get(key) as Promise<T>;
  }

  const now = Date.now();
  const existing = await activeAdapter.get(key);
  if (existing && (existing.expiresAt === undefined || existing.expiresAt > now)) {
    return existing.value as T;
  }

  const scope: CacheScope = { tags: new Set() };
  const computation = scopeStorage.run(scope, async () => {
    const value = await options.compute();
    await activeAdapter.set(key, {
      value,
      path: requestContext?.path,
      tags: [...scope.tags],
      expiresAt: scope.ttl ? now + scope.ttl * 1000 : undefined,
    });
    return value;
  });

  requestContext?.memo.set(key, computation);
  return computation;
}

export async function revalidateTag(tag: string): Promise<void> {
  const entries = await collectEntries(activeAdapter);
  for (const [key, entry] of entries) {
    if (entry.tags.includes(tag)) {
      await activeAdapter.delete(key);
    }
  }
  markRevalidatedTag(tag);
}

export async function revalidatePath(pathname: string): Promise<void> {
  const entries = await collectEntries(activeAdapter);
  for (const [key, entry] of entries) {
    if (entry.path === pathname) {
      await activeAdapter.delete(key);
    }
  }
  markRevalidatedPath(pathname);
}

export function refresh(): void {
  markActionRefresh();
}

export function resetCaches(): void {
  const clear = activeAdapter.clear;
  if (clear) {
    clear.call(activeAdapter);
    return;
  }
  activeAdapter = new InMemoryCacheAdapter();
}

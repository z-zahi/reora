import { AsyncLocalStorage } from "node:async_hooks";
import type { CacheAdapter, CacheSnapshot } from "@reora/compiler";

interface RequestCacheContext {
  memo: Map<string, Promise<unknown>>;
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
  return requestStorage.run(
    {
      memo: new Map(),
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
}

export async function revalidatePath(pathname: string): Promise<void> {
  const entries = await collectEntries(activeAdapter);
  for (const [key, entry] of entries) {
    if (entry.path === pathname) {
      await activeAdapter.delete(key);
    }
  }
}

export function resetCaches(): void {
  const clear = activeAdapter.clear;
  if (clear) {
    clear.call(activeAdapter);
    return;
  }
  activeAdapter = new InMemoryCacheAdapter();
}

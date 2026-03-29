import { expect, test } from "bun:test";
import { cacheLife, cacheTag, createCacheKey, revalidatePath, revalidateTag, resetCaches, withRequestCache, wrapCache } from "../packages/runtime/src/cache";

test("createCacheKey is stable across object key order", () => {
  const left = createCacheKey("demo", [{ b: 1, a: 2 }]);
  const right = createCacheKey("demo", [{ a: 2, b: 1 }]);
  expect(left).toBe(right);
});

test("wrapCache memoizes within a request", async () => {
  resetCaches();
  let calls = 0;

  await withRequestCache("/", async () => {
    const first = await wrapCache({
      id: "memo",
      args: [1],
      compute: async () => {
        calls += 1;
        return 10;
      },
    });

    const second = await wrapCache({
      id: "memo",
      args: [1],
      compute: async () => {
        calls += 1;
        return 20;
      },
    });

    expect(first).toBe(10);
    expect(second).toBe(10);
  });

  expect(calls).toBe(1);
});

test("wrapCache supports tag and path invalidation", async () => {
  resetCaches();
  let calls = 0;

  const compute = async () => wrapCache({
    id: "tagged",
    args: [],
    compute: async () => {
      calls += 1;
      cacheLife(300);
      cacheTag("demo");
      return calls;
    },
  });

  await withRequestCache("/demo", compute);
  await withRequestCache("/demo", compute);
  expect(calls).toBe(1);

  await revalidateTag("demo");
  await withRequestCache("/demo", compute);
  expect(calls).toBe(2);

  await revalidatePath("/demo");
  await withRequestCache("/demo", compute);
  expect(calls).toBe(3);
});

test("identical GET fetches are memoized within a request scope", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      calls += 1;
      return Response.json({ ok: true, calls });
    },
  });

  try {
    await withRequestCache("/fetch-demo", async () => {
      const [first, second] = await Promise.all([
        fetch(`http://127.0.0.1:${server.port}/data`),
        fetch(`http://127.0.0.1:${server.port}/data`),
      ]);

      expect(await first.json()).toEqual({ ok: true, calls: 1 });
      expect(await second.json()).toEqual({ ok: true, calls: 1 });
    });

    expect(calls).toBe(1);
  } finally {
    server.stop(true);
  }
});

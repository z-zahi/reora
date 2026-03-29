import { afterEach, expect, test } from "bun:test";
import { callServer, refreshRoute, REORA_NAVIGATE_EVENT, REORA_REFRESH_EVENT } from "../packages/runtime/src/actions-client";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
const originalFetch = globalThis.fetch;
const originalHtmlMetaElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLMetaElement");

class FakeMetaElement {
  constructor(readonly content: string) {}
}

function installBrowserMocks(): EventTarget {
  const windowTarget = new EventTarget();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: windowTarget,
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: {
      querySelector(selector: string) {
        if (selector === 'meta[name="reora-csrf"]') {
          return new FakeMetaElement("csrf-token");
        }
        return null;
      },
    },
  });
  Object.defineProperty(globalThis, "HTMLMetaElement", {
    configurable: true,
    writable: true,
    value: FakeMetaElement,
  });
  return windowTarget;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow) {
    Object.defineProperty(globalThis, "window", originalWindow);
  } else {
    delete (globalThis as Partial<typeof globalThis>).window;
  }
  if (originalDocument) {
    Object.defineProperty(globalThis, "document", originalDocument);
  } else {
    delete (globalThis as Partial<typeof globalThis>).document;
  }
  if (originalHtmlMetaElement) {
    Object.defineProperty(globalThis, "HTMLMetaElement", originalHtmlMetaElement);
  } else {
    delete (globalThis as Partial<typeof globalThis>).HTMLMetaElement;
  }
});

test("callServer returns action results without dispatching a route refresh", async () => {
  const windowTarget = installBrowserMocks();
  let refreshCount = 0;
  windowTarget.addEventListener(REORA_REFRESH_EVENT, () => {
    refreshCount += 1;
  });

  globalThis.fetch = (async () => {
    return new Response(JSON.stringify({ ok: true, result: { count: 3 } }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
      },
    });
  }) as unknown as typeof fetch;

  const result = await callServer("src/app/actions.ts#incrementCounter", [1]);
  expect(result).toEqual({ count: 3 });
  expect(refreshCount).toBe(0);
});

test("refreshRoute dispatches the explicit refresh event", () => {
  const windowTarget = installBrowserMocks();
  let refreshCount = 0;
  windowTarget.addEventListener(REORA_REFRESH_EVENT, () => {
    refreshCount += 1;
  });

  refreshRoute();
  expect(refreshCount).toBe(1);
});

test("callServer dispatches a route refresh when the server requests it", async () => {
  const windowTarget = installBrowserMocks();
  let refreshCount = 0;
  windowTarget.addEventListener(REORA_REFRESH_EVENT, () => {
    refreshCount += 1;
  });

  globalThis.fetch = (async () => {
    return new Response(JSON.stringify({ ok: true, result: { count: 4 }, refresh: true }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
      },
    });
  }) as unknown as typeof fetch;

  const result = await callServer("src/app/actions.ts#incrementCounter", [1]);
  expect(result).toEqual({ count: 4 });
  expect(refreshCount).toBe(1);
});

test("callServer dispatches a navigation event when the server redirects", async () => {
  const windowTarget = installBrowserMocks();
  let nextHref = "";
  windowTarget.addEventListener(REORA_NAVIGATE_EVENT, (event) => {
    nextHref = (event as CustomEvent<{ href: string }>).detail.href;
  });

  globalThis.fetch = (async () => {
    return new Response(JSON.stringify({ ok: true, redirect: "/posts" }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
      },
    });
  }) as unknown as typeof fetch;

  await callServer("src/app/actions.ts#createPost", []);
  expect(nextHref).toBe("/posts");
});

test("callServer serializes FormData calls for action props", async () => {
  installBrowserMocks();
  let init: RequestInit | undefined;

  globalThis.fetch = (async (_input: RequestInfo | URL, nextInit?: RequestInit) => {
    init = nextInit;
    return new Response(JSON.stringify({ ok: true, result: { count: 5 } }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
      },
    });
  }) as unknown as typeof fetch;

  const formData = new FormData();
  formData.set("step", "1");

  const result = await callServer("src/app/actions.ts#incrementCounterFromForm", [{ count: 4 }, formData]);
  expect(result).toEqual({ count: 5 });
  expect(init?.headers).toEqual({
    "X-Reora-Transport": "fetch",
  });
  expect(init?.body).toBeInstanceOf(FormData);
  const body = init?.body as FormData;
  expect(body.get("id")).toBe("src/app/actions.ts#incrementCounterFromForm");
  expect(body.get("_bound")).toBe(JSON.stringify([{ count: 4 }]));
  expect(body.get("_csrf")).toBe("csrf-token");
  expect(body.get("step")).toBe("1");
});

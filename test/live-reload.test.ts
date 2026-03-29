import { afterEach, expect, test } from "bun:test";
import { setupLiveReloadSession } from "../packages/runtime/src/live-reload";

function createMessageEvent(type: string, payload: Record<string, unknown>): Event {
  const event = new Event(type);
  Object.defineProperty(event, "data", {
    configurable: true,
    value: JSON.stringify(payload),
  });
  return event;
}

class FakeEventSource extends EventTarget {
  closed = false;
  readonly events: string[];

  constructor(events: string[]) {
    super();
    this.events = events;
  }

  close(): void {
    this.events.push("close");
    this.closed = true;
  }
}

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

afterEach(() => {
  if (originalWindow) {
    Object.defineProperty(globalThis, "window", originalWindow);
  } else {
    delete (globalThis as Partial<typeof globalThis>).window;
  }
});

test("live reload closes the EventSource before reloading the page", () => {
  const order: string[] = [];
  const beforeUnloadTarget = new EventTarget();
  const source = new FakeEventSource(order);

  setupLiveReloadSession({
    liveReloadPath: "/_reora/live",
    getBuildId: () => "old-build",
    createEventSource: () => source,
    beforeUnloadTarget,
    reload: () => {
      order.push("reload");
    },
  });

  source.dispatchEvent(createMessageEvent("reload", { buildId: "new-build" }));
  expect(order).toEqual(["close", "reload"]);
  expect(source.closed).toBe(true);
});

test("live reload closes on beforeunload without reloading", () => {
  const order: string[] = [];
  const beforeUnloadTarget = new EventTarget();
  const source = new FakeEventSource(order);

  setupLiveReloadSession({
    liveReloadPath: "/_reora/live",
    getBuildId: () => "build-id",
    createEventSource: () => source,
    beforeUnloadTarget,
    reload: () => {
      order.push("reload");
    },
  });

  beforeUnloadTarget.dispatchEvent(new Event("beforeunload"));
  expect(order).toEqual(["close"]);
  expect(source.closed).toBe(true);
});

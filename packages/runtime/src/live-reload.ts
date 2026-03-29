export interface EventSourceLike {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener?(type: string, listener: EventListener): void;
  close(): void;
}

export function setupLiveReloadSession(options: {
  liveReloadPath?: string;
  getBuildId: () => string;
  createEventSource?: (url: string) => EventSourceLike;
  reload?: () => void;
  beforeUnloadTarget?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  onBuildError?: (message: string) => void;
}): () => void {
  if (!options.liveReloadPath) {
    return () => {};
  }

  const createEventSource = options.createEventSource
    ?? (typeof EventSource === "undefined" ? null : (url: string) => new EventSource(url));
  if (!createEventSource) {
    return () => {};
  }

  const beforeUnloadTarget = options.beforeUnloadTarget ?? window;
  const source = createEventSource(options.liveReloadPath);
  const reload = options.reload ?? (() => window.location.reload());
  const onBuildError = options.onBuildError ?? ((message: string) => {
    console.error("[reora] development rebuild failed", message);
  });
  let closed = false;

  const close = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    beforeUnloadTarget.removeEventListener("beforeunload", onBeforeUnload);
    source.removeEventListener?.("reload", onReload);
    source.removeEventListener?.("build-error", onBuildErrorEvent);
    source.close();
  };

  const onReload = (event: Event): void => {
    const message = JSON.parse((event as MessageEvent<string>).data) as { buildId?: string };
    if (!message.buildId || message.buildId === options.getBuildId()) {
      return;
    }

    close();
    reload();
  };

  const onBuildErrorEvent = (event: Event): void => {
    const message = JSON.parse((event as MessageEvent<string>).data) as { message?: string };
    if (message.message) {
      onBuildError(message.message);
    }
  };

  const onBeforeUnload = (): void => {
    close();
  };

  source.addEventListener("reload", onReload);
  source.addEventListener("build-error", onBuildErrorEvent);
  beforeUnloadTarget.addEventListener("beforeunload", onBeforeUnload);
  return close;
}

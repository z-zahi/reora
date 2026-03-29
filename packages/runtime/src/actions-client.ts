export const REORA_REFRESH_EVENT = "reora:refresh";
export const REORA_NAVIGATE_EVENT = "reora:navigate";

let actionQueue = Promise.resolve();

function readCsrfToken(): string | null {
  const meta = document.querySelector('meta[name="reora-csrf"]');
  return meta instanceof HTMLMetaElement ? meta.content : null;
}

export function refreshRoute(): void {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new CustomEvent(REORA_REFRESH_EVENT));
}

function navigateRoute(href: string, replace: boolean = true): void {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new CustomEvent(REORA_NAVIGATE_EVENT, {
    detail: {
      href,
      replace,
    },
  }));
}

async function invokeServer(actionId: string, args: unknown[]): Promise<unknown> {
  const csrfToken = readCsrfToken();
  const formDataArg = args.find(arg => arg instanceof FormData);
  let response: Response;

  if (formDataArg instanceof FormData) {
    const body = new FormData();
    body.set("id", actionId);
    if (csrfToken) {
      body.set("_csrf", csrfToken);
    }

    const boundArgs = args.filter(arg => !(arg instanceof FormData));
    if (boundArgs.length > 0) {
      body.set("_bound", JSON.stringify(boundArgs));
    }

    for (const [name, value] of formDataArg.entries()) {
      body.append(name, value);
    }

    response = await fetch("/_reora/actions", {
      method: "POST",
      headers: {
        "X-Reora-Transport": "fetch",
      },
      body,
    });
  } else {
    response = await fetch("/_reora/actions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Reora-Transport": "fetch",
        ...(csrfToken ? { "X-Reora-CSRF": csrfToken } : {}),
      },
      body: JSON.stringify({
        id: actionId,
        args,
      }),
    });
  }

  const payload = await response.json() as {
    ok: boolean;
    result?: unknown;
    error?: string;
    refresh?: boolean;
    redirect?: string;
  };
  if (!response.ok || !payload.ok) {
    throw new Error(payload.error ?? `Server action failed with status ${response.status}.`);
  }

  if (payload.redirect) {
    navigateRoute(payload.redirect);
  } else if (payload.refresh) {
    refreshRoute();
  }

  return payload.result;
}

export async function callServer(actionId: string, args: unknown[]): Promise<unknown> {
  const pending = actionQueue.then(() => invokeServer(actionId, args));
  actionQueue = pending.then(
    () => undefined,
    () => undefined,
  );
  return pending;
}

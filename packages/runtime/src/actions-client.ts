export const REORA_REFRESH_EVENT = "reora:refresh";

function readCsrfToken(): string | null {
  const meta = document.querySelector('meta[name="reora-csrf"]');
  return meta instanceof HTMLMetaElement ? meta.content : null;
}

function dispatchRouteRefresh(): void {
  if (typeof window === "undefined") {
    return;
  }

  window.dispatchEvent(new CustomEvent(REORA_REFRESH_EVENT));
}

export async function callServer(actionId: string, args: unknown[]): Promise<unknown> {
  const csrfToken = readCsrfToken();
  const response = await fetch("/_reora/actions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(csrfToken ? { "X-Reora-CSRF": csrfToken } : {}),
    },
    body: JSON.stringify({
      id: actionId,
      args,
    }),
  });

  const payload = await response.json() as { ok: boolean; result?: unknown; error?: string };
  if (!response.ok || !payload.ok) {
    throw new Error(payload.error ?? `Server action failed with status ${response.status}.`);
  }

  dispatchRouteRefresh();
  return payload.result;
}

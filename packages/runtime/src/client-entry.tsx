import React from "react";
import { hydrateRoot } from "react-dom/client";
import { ClientRootShell } from "./client-root";
import { assertProtocolVersion, decodeFlightTextToReact, fetchFlightTree, type BootPayload } from "@reora/protocol";

declare global {
  interface Window {
    __REORA__?: BootPayload;
  }
}

const rootElement = document.getElementById("root");
const bootScript = document.getElementById("__REORA_BOOT__");
const boot = bootScript?.textContent ? JSON.parse(bootScript.textContent) as NonNullable<typeof window.__REORA__> : undefined;

function setupLiveReload(): void {
  if (!boot?.dev?.liveReloadPath || typeof EventSource === "undefined") {
    return;
  }

  const source = new EventSource(boot.dev.liveReloadPath);
  source.addEventListener("reload", (event) => {
    const message = JSON.parse((event as MessageEvent<string>).data) as { buildId?: string };
    if (!message.buildId || message.buildId === boot.buildId) {
      return;
    }
    window.location.reload();
  });
  source.addEventListener("build-error", (event) => {
    const message = JSON.parse((event as MessageEvent<string>).data) as { message?: string };
    if (message.message) {
      console.error("[reora] development rebuild failed", message.message);
    }
  });
}

async function bootClientApplication(): Promise<void> {
  if (!rootElement || !boot) {
    return;
  }

  try {
    assertProtocolVersion(boot.manifest.protocolVersion, String(boot.protocolVersion));
    const initialTree = boot.flight
      ? await decodeFlightTextToReact(boot.flight, boot.manifest, "browser")
      : await fetchFlightTree(boot.href, boot.manifest);

    hydrateRoot(
      rootElement,
      <ClientRootShell
        initialHref={boot.href}
        initialTree={initialTree}
        manifest={boot.manifest}
      />,
      {
        onRecoverableError(error) {
          console.error("[reora] recoverable hydration error", error);
        },
      },
    );
  } catch (error) {
    console.error("[reora] hydration bootstrap failed", error);
  }
}

setupLiveReload();
void bootClientApplication();

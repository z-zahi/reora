import React from "react";
import { hydrateRoot } from "react-dom/client";
import { ClientRootShell } from "./client-root";
import { assertProtocolVersion, decodeFlightTextToReact, fetchFlightTree, type BootPayload } from "@reora/protocol";
import { setupLiveReloadSession } from "./live-reload";

declare global {
  interface Window {
    __REORA__?: BootPayload;
  }
}

const rootElement = document.getElementById("root");
const bootScript = document.getElementById("__REORA_BOOT__");
const boot = bootScript?.textContent ? JSON.parse(bootScript.textContent) as NonNullable<typeof window.__REORA__> : undefined;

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

setupLiveReloadSession({
  liveReloadPath: boot?.dev?.liveReloadPath,
  getBuildId: () => boot?.buildId ?? "",
});
void bootClientApplication();

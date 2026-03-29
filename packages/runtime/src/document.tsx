import type React from "react";
import type { BuildRuntimeManifest, ClientManifest } from "@reora/compiler";
import type { BootPayload } from "@reora/protocol";

function serializeBootPayload(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function Document(props: {
  app: React.ReactNode;
  csrfToken: string;
  clientManifest: ClientManifest;
  runtimeManifest: BuildRuntimeManifest;
  href: string;
  flight: string;
  liveReloadPath?: string;
}): React.JSX.Element {
  const bootPayload: BootPayload = {
    href: props.href,
    manifest: props.clientManifest,
    flight: props.flight,
    buildId: props.runtimeManifest.buildId,
    protocolVersion: props.clientManifest.protocolVersion,
    dev: props.liveReloadPath
      ? {
          liveReloadPath: props.liveReloadPath,
        }
      : undefined,
  };

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="reora-csrf" content={props.csrfToken} />
        {props.runtimeManifest.styles.map(style => (
          <link key={style.href} rel="stylesheet" href={style.href} />
        ))}
        <script id="__REORA_BOOT__" type="application/json">
          {serializeBootPayload(bootPayload)}
        </script>
      </head>
      <body>
        <div id="root">{props.app}</div>
        <script defer type="module" src={props.clientManifest.runtime.href} />
      </body>
    </html>
  );
}

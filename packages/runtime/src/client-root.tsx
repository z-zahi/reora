"use client";

import React, { startTransition, useEffect, useEffectEvent, useState } from "react";
import type { ClientManifest } from "@reora/compiler";
import { fetchFlightTree } from "@reora/protocol";

function normalizeHref(href: string): string {
  const url = new URL(href, window.location.origin);
  return `${url.pathname}${url.search}`;
}

function shouldHandleClientNavigation(anchor: HTMLAnchorElement): boolean {
  if (anchor.hasAttribute("download") || anchor.dataset.native === "true") {
    return false;
  }

  const url = new URL(anchor.href, window.location.origin);
  if (url.origin !== window.location.origin) {
    return false;
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    return false;
  }

  return true;
}

export function ClientRoot(props: {
  initialHref: string;
  initialTree: React.ReactNode;
  manifest: ClientManifest;
}): React.JSX.Element {
  const [currentHref, setCurrentHref] = useState(() => props.initialHref);
  const [currentTree, setCurrentTree] = useState(() => props.initialTree);

  const navigate = useEffectEvent(async (nextHref: string, replace: boolean) => {
    const normalized = normalizeHref(nextHref);
    if (normalized === currentHref) {
      return;
    }

    try {
      const nextTree = await fetchFlightTree(normalized, props.manifest);
      startTransition(() => {
        setCurrentHref(normalized);
        setCurrentTree(nextTree);
      });

      if (replace) {
        window.history.replaceState(null, "", normalized);
      } else {
        window.history.pushState(null, "", normalized);
      }
    } catch (error) {
      console.error("[reora] flight navigation failed", error);
      window.location.assign(normalized);
    }
  });

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }

      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) {
        return;
      }

      if (anchor.target && anchor.target !== "_self") {
        return;
      }

      if (!shouldHandleClientNavigation(anchor)) {
        return;
      }

      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) {
        return;
      }

      event.preventDefault();
      void navigate(href, false);
    };

    const onPopState = () => {
      void navigate(window.location.pathname + window.location.search, true);
    };

    document.addEventListener("click", onClick);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("popstate", onPopState);
    };
  }, [navigate]);

  return <>{currentTree}</>;
}

export function ClientRootShell(props: {
  initialHref: string;
  initialTree: React.ReactNode;
  manifest: ClientManifest;
}): React.JSX.Element {
  return <ClientRoot initialHref={props.initialHref} initialTree={props.initialTree} manifest={props.manifest} />;
}

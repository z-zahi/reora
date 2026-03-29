"use client";

import React, { startTransition, useEffect, useEffectEvent, useState } from "react";
import type { ClientManifest } from "@reora/compiler";
import { fetchFlightTree } from "@reora/protocol";
import { REORA_NAVIGATE_EVENT, REORA_REFRESH_EVENT } from "./actions-client";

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

  const navigate = useEffectEvent(async (
    nextHref: string,
    options: {
      history: "push" | "replace" | "none";
      allowSameHref?: boolean;
    },
  ) => {
    const normalized = normalizeHref(nextHref);
    if (!options.allowSameHref && normalized === currentHref) {
      return;
    }

    try {
      const nextTree = await fetchFlightTree(normalized, props.manifest);
      startTransition(() => {
        setCurrentHref(normalized);
        setCurrentTree(nextTree);
      });

      if (options.history === "replace") {
        window.history.replaceState(null, "", normalized);
      } else if (options.history === "push") {
        window.history.pushState(null, "", normalized);
      }
    } catch (error) {
      console.error("[reora] flight navigation failed", error);
      window.location.assign(normalized);
    }
  });

  const refreshCurrentRoute = useEffectEvent(() => {
    void navigate(currentHref, {
      history: "none",
      allowSameHref: true,
    });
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
      void navigate(href, { history: "push" });
    };

    const onPopState = () => {
      void navigate(window.location.pathname + window.location.search, {
        history: "none",
        allowSameHref: true,
      });
    };

    const onRefresh = () => {
      refreshCurrentRoute();
    };

    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ href?: string; replace?: boolean }>).detail;
      if (!detail?.href) {
        return;
      }
      void navigate(detail.href, {
        history: detail.replace ? "replace" : "push",
        allowSameHref: true,
      });
    };

    document.addEventListener("click", onClick);
    window.addEventListener("popstate", onPopState);
    window.addEventListener(REORA_REFRESH_EVENT, onRefresh);
    window.addEventListener(REORA_NAVIGATE_EVENT, onNavigate);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener(REORA_REFRESH_EVENT, onRefresh);
      window.removeEventListener(REORA_NAVIGATE_EVENT, onNavigate);
    };
  }, [navigate, refreshCurrentRoute]);

  return <>{currentTree}</>;
}

export function ClientRootShell(props: {
  initialHref: string;
  initialTree: React.ReactNode;
  manifest: ClientManifest;
}): React.JSX.Element {
  return <ClientRoot initialHref={props.initialHref} initialTree={props.initialTree} manifest={props.manifest} />;
}

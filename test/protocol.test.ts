import { expect, test } from "bun:test";
import React from "react";
import type { ClientManifest } from "../packages/compiler/src/types";
import { decodeFlightTextToReact, renderFlightStream } from "../packages/protocol/src/index";

test("protocol codec roundtrips a simple server element tree", async () => {
  const manifest: ClientManifest = {
    version: 1,
    buildId: "test-build",
    protocolVersion: 1,
    runtime: {
      href: "/assets/runtime/test.js",
      outputPath: "/tmp/runtime.js",
      chunks: ["/assets/runtime/test.js"],
    },
    modules: {},
  };

  const model = React.createElement(
    "main",
    null,
    React.createElement("h1", null, "hello"),
    React.createElement("p", null, "world"),
  );

  const stream = await renderFlightStream(model, manifest);
  const text = await new Response(stream).text();
  const decoded = await decodeFlightTextToReact(text, manifest, "server");
  expect(React.isValidElement(decoded)).toBe(true);
});

test("protocol codec preserves suspense boundaries", async () => {
  const manifest: ClientManifest = {
    version: 1,
    buildId: "test-build",
    protocolVersion: 1,
    runtime: {
      href: "/assets/runtime/test.js",
      outputPath: "/tmp/runtime.js",
      chunks: ["/assets/runtime/test.js"],
    },
    modules: {},
  };

  const model = React.createElement(
    React.Suspense,
    { fallback: React.createElement("p", null, "loading") },
    React.createElement("p", null, "done"),
  );

  const stream = await renderFlightStream(model, manifest);
  const text = await new Response(stream).text();
  const decoded = await decodeFlightTextToReact(text, manifest, "server");
  expect(React.isValidElement(decoded)).toBe(true);
  expect((decoded as React.ReactElement).type).toBe(React.Suspense);
});

test("protocol codec rejects unsupported non-plain objects", async () => {
  const manifest: ClientManifest = {
    version: 1,
    buildId: "test-build",
    protocolVersion: 1,
    runtime: {
      href: "/assets/runtime/test.js",
      outputPath: "/tmp/runtime.js",
      chunks: ["/assets/runtime/test.js"],
    },
    modules: {},
  };

  await expect(
    renderFlightStream(
      React.createElement("div", {
        value: new Date(),
      }),
      manifest,
    ),
  ).rejects.toThrow("Unsupported protocol value");
});

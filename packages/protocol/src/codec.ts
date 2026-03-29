import React from "react";
import type { ClientManifest } from "@reora/compiler";
import { REORA_PROTOCOL_HEADER } from "./constants";

const CLIENT_REFERENCE = Symbol.for("reora.client.reference");

export type DecodeTarget = "browser" | "server";

export interface BootPayload {
  href: string;
  manifest: ClientManifest;
  flight: string;
  buildId: string;
  protocolVersion: number;
  dev?: {
    liveReloadPath: string;
  };
}

interface RegisteredClientReference {
  moduleId: string;
  exportName: string;
}

type RenderableComponent = (props: Record<string, unknown>) => unknown;
type DecodedElementType =
  | string
  | React.ComponentType<Record<string, unknown>>
  | typeof React.Fragment
  | typeof React.Suspense;

type EncodedType =
  | { kind: "host"; value: string }
  | { kind: "fragment" }
  | { kind: "suspense" }
  | { kind: "client"; moduleId: string; exportName: string };

type EncodedValue =
  | null
  | string
  | number
  | boolean
  | { kind: "undefined" }
  | EncodedValue[]
  | { kind: "object"; value: Record<string, EncodedValue> }
  | {
      kind: "element";
      type: EncodedType;
      key: string | null;
      props: Record<string, EncodedValue>;
    };

export interface ProtocolCodec {
  encode(model: React.ReactNode, manifest: ClientManifest): Promise<string>;
  decode(text: string, manifest: ClientManifest, target: DecodeTarget): Promise<React.ReactNode>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function unsupportedProtocolValue(path: string, value: unknown): never {
  const name = value instanceof Date
    ? "Date"
    : value && typeof value === "object"
      ? value.constructor?.name ?? "object"
      : typeof value;
  throw new Error(`Unsupported protocol value at ${path}: ${name}`);
}

function getClientReference(value: unknown): RegisteredClientReference | null {
  if (!value || (typeof value !== "function" && typeof value !== "object")) {
    return null;
  }

  return (Reflect.get(value, CLIENT_REFERENCE) as RegisteredClientReference | undefined) ?? null;
}

function toFileHref(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const absolutePath = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return `file://${encodeURI(absolutePath)}`;
}

function encodeElementType(type: unknown, path: string): EncodedType {
  const clientReference = getClientReference(type);
  if (clientReference) {
    return {
      kind: "client",
      moduleId: clientReference.moduleId,
      exportName: clientReference.exportName,
    };
  }

  if (typeof type === "string") {
    return { kind: "host", value: type };
  }

  if (type === React.Fragment) {
    return { kind: "fragment" };
  }

  if (type === React.Suspense) {
    return { kind: "suspense" };
  }

  unsupportedProtocolValue(path, type);
}

async function encodeProps(
  props: Record<string, unknown>,
  manifest: ClientManifest,
  path: string,
): Promise<Record<string, EncodedValue>> {
  const entries = await Promise.all(
    Object.entries(props).map(async ([key, value]) => {
      return [key, await encodeValue(value, manifest, `${path}.${key}`)] as const;
    }),
  );

  return Object.fromEntries(entries);
}

async function encodeElement(
  element: React.ReactElement<Record<string, unknown>>,
  manifest: ClientManifest,
  path: string,
): Promise<EncodedValue> {
  const encodedType = (() => {
    const direct = getClientReference(element.type);
    if (direct || typeof element.type === "string" || element.type === React.Fragment || element.type === React.Suspense) {
      return encodeElementType(element.type, `${path}.type`);
    }
    return null;
  })();

  if (encodedType) {
    return {
      kind: "element",
      type: encodedType,
      key: element.key === null ? null : String(element.key),
      props: await encodeProps(element.props as Record<string, unknown>, manifest, `${path}.props`),
    };
  }

  if (typeof element.type === "function") {
    const rendered = await Promise.resolve((element.type as RenderableComponent)(element.props as Record<string, unknown>));
    return encodeValue(rendered, manifest, path);
  }

  unsupportedProtocolValue(`${path}.type`, element.type);
}

async function encodeValue(value: unknown, manifest: ClientManifest, path: string): Promise<EncodedValue> {
  if (value === undefined) {
    return { kind: "undefined" };
  }

  if (
    value === null
    || typeof value === "string"
    || typeof value === "number"
    || typeof value === "boolean"
  ) {
    return value;
  }

  if (React.isValidElement(value)) {
    return encodeElement(value as React.ReactElement<Record<string, unknown>>, manifest, path);
  }

  if (Array.isArray(value)) {
    return Promise.all(value.map((item, index) => encodeValue(item, manifest, `${path}[${index}]`)));
  }

  if (isPlainObject(value)) {
    const entries = await Promise.all(
      Object.entries(value).map(async ([key, nested]) => {
        return [key, await encodeValue(nested, manifest, `${path}.${key}`)] as const;
      }),
    );
    return {
      kind: "object",
      value: Object.fromEntries(entries),
    };
  }

  unsupportedProtocolValue(path, value);
}

const moduleCache = new Map<string, Promise<Record<string, unknown>>>();

async function importClientModule(
  moduleId: string,
  manifest: ClientManifest,
  target: DecodeTarget,
): Promise<Record<string, unknown>> {
  const entry = manifest.modules[moduleId];
  if (!entry) {
    throw new Error(`Unknown client module "${moduleId}".`);
  }

  const specifier = target === "browser" ? entry.browserHref : toFileHref(entry.sourcePath);
  const cacheKey = `${target}:${specifier}`;
  const existing = moduleCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  const pending = import(/* @vite-ignore */ specifier) as Promise<Record<string, unknown>>;
  moduleCache.set(cacheKey, pending);
  return pending;
}

async function decodeElementType(
  encoded: EncodedType,
  manifest: ClientManifest,
  target: DecodeTarget,
): Promise<DecodedElementType> {
  switch (encoded.kind) {
    case "host":
      return encoded.value;
    case "fragment":
      return React.Fragment;
    case "suspense":
      return React.Suspense;
    case "client": {
      const mod = await importClientModule(encoded.moduleId, manifest, target);
      const resolved = encoded.exportName === "default" ? mod.default : mod[encoded.exportName];
      if (!resolved) {
        throw new Error(`Missing export "${encoded.exportName}" from client module "${encoded.moduleId}".`);
      }
      return resolved as React.ComponentType<Record<string, unknown>>;
    }
  }
}

async function decodeValue(
  encoded: EncodedValue,
  manifest: ClientManifest,
  target: DecodeTarget,
): Promise<unknown> {
  if (
    encoded === null
    || typeof encoded === "string"
    || typeof encoded === "number"
    || typeof encoded === "boolean"
  ) {
    return encoded;
  }

  if (Array.isArray(encoded)) {
    return Promise.all(encoded.map(item => decodeValue(item, manifest, target)));
  }

  if (encoded.kind === "undefined") {
    return undefined;
  }

  if (encoded.kind === "object") {
    const entries = await Promise.all(
      Object.entries(encoded.value).map(async ([key, value]) => {
        return [key, await decodeValue(value, manifest, target)] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  const type = await decodeElementType(encoded.type, manifest, target);
  const props = await decodeValue({ kind: "object", value: encoded.props }, manifest, target) as Record<string, unknown>;
  return React.createElement(type, encoded.key === null ? props : { ...props, key: encoded.key });
}

async function encodeToText(model: React.ReactNode, manifest: ClientManifest): Promise<string> {
  const payload = await encodeValue(model, manifest, "$");
  return JSON.stringify(payload);
}

async function decodeFromText(
  text: string,
  manifest: ClientManifest,
  target: DecodeTarget,
): Promise<React.ReactNode> {
  const payload = JSON.parse(text) as EncodedValue;
  return decodeValue(payload, manifest, target) as Promise<React.ReactNode>;
}

export function registerClientReference<T extends (...args: never[]) => unknown>(
  value: T,
  moduleId: string,
  exportName: string,
): T {
  Reflect.set(value, CLIENT_REFERENCE, {
    moduleId,
    exportName,
  } satisfies RegisteredClientReference);
  return value;
}

export async function renderFlightStream(
  model: React.ReactNode,
  manifest: ClientManifest,
): Promise<ReadableStream<Uint8Array>> {
  const text = await encodeToText(model, manifest);
  const encoded = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
  });
}

export async function decodeFlightTextToReact(
  text: string,
  manifest: ClientManifest,
  target: DecodeTarget,
): Promise<React.ReactNode> {
  return decodeFromText(text, manifest, target);
}

export async function decodeFlightStreamToReact(
  stream: ReadableStream<Uint8Array>,
  manifest: ClientManifest,
  target: DecodeTarget,
): Promise<React.ReactNode> {
  const text = await new Response(stream).text();
  return decodeFromText(text, manifest, target);
}

export async function fetchFlightTree(
  href: string,
  manifest: ClientManifest,
): Promise<React.ReactNode> {
  const response = await fetch(`/_reora/flight?href=${encodeURIComponent(href)}`, {
    headers: {
      Accept: "text/x-component",
    },
  });

  if (!response.ok || !response.body) {
    throw new Error(`Failed to fetch flight tree for "${href}".`);
  }

  assertProtocolVersion(manifest.protocolVersion, response.headers.get(REORA_PROTOCOL_HEADER));
  return decodeFlightStreamToReact(response.body, manifest, "browser");
}

export function assertProtocolVersion(expected: number, received: string | null | undefined): void {
  const actual = Number(received ?? "");
  if (!Number.isFinite(actual) || actual !== expected) {
    throw new Error(`Protocol version mismatch. Expected ${expected}, received ${received ?? "unknown"}.`);
  }
}

export const protocolCodec: ProtocolCodec = {
  encode: encodeToText,
  decode: decodeFromText,
};

import { AsyncLocalStorage } from "node:async_hooks";
import { assertCacheSafeRequestAccess } from "./cache";

export interface RequestContext {
  request: Request;
  requestId: string;
  origin: string;
  pathname: string;
}

const requestContextStorage = new AsyncLocalStorage<RequestContext>();

export function withRequestContext<T>(context: RequestContext, fn: () => Promise<T>): Promise<T> {
  return requestContextStorage.run(context, fn);
}

export function getRequestContext(): RequestContext | undefined {
  return requestContextStorage.getStore();
}

export function currentRequest(): Request {
  assertCacheSafeRequestAccess("request()");
  const context = getRequestContext();
  if (!context) {
    throw new Error("Request context is not available outside a request.");
  }
  return context.request;
}

export function requestHeaders(): Headers {
  return currentRequest().headers;
}

export function resolveRequestOrigin(request: Request, trustProxyHeaders: boolean): string {
  if (trustProxyHeaders) {
    const forwardedHost = request.headers.get("x-forwarded-host");
    const forwardedProto = request.headers.get("x-forwarded-proto");
    if (forwardedHost && forwardedProto) {
      return `${forwardedProto}://${forwardedHost}`;
    }
  }

  return new URL(request.url).origin;
}

import { assertCacheSafeRequestAccess } from "./cache";
import {
  applyRequestStateToResponse,
  createRequestState,
  getRequestState,
  type RequestState,
  type RequestStateContext,
  withRequestState,
} from "./request-state";

export interface RequestContext extends RequestStateContext {}

export function withRequestContext<T>(context: RequestContext, fn: () => Promise<T>): Promise<T> {
  return withRequestState(createRequestState(context), fn);
}

export function withRequestResponseContext(context: RequestContext, fn: () => Promise<Response>): Promise<Response> {
  const state = createRequestState(context);
  return withRequestState(state, async () => {
    const response = await fn();
    return applyRequestStateToResponse(response, state);
  });
}

export function getRequestContext(): RequestContext | undefined {
  return getRequestState();
}

export function getRequestContextState(): RequestState | undefined {
  return getRequestState();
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

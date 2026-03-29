import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestStateContext {
  request: Request;
  requestId: string;
  origin: string;
  pathname: string;
}

export interface RequestMutationState {
  refreshRequested: boolean;
  cookiesChanged: boolean;
  revalidatedPaths: Set<string>;
  revalidatedTags: Set<string>;
}

export interface RequestState extends RequestStateContext {
  responseHeaders: Headers;
  responseCookies: string[];
  csrfToken: string | null;
  mutations: RequestMutationState;
}

const requestStateStorage = new AsyncLocalStorage<RequestState>();

export function createRequestState(context: RequestStateContext): RequestState {
  return {
    ...context,
    responseHeaders: new Headers(),
    responseCookies: [],
    csrfToken: null,
    mutations: {
      refreshRequested: false,
      cookiesChanged: false,
      revalidatedPaths: new Set(),
      revalidatedTags: new Set(),
    },
  };
}

export function withRequestState<T>(state: RequestState, fn: () => Promise<T>): Promise<T> {
  return requestStateStorage.run(state, fn);
}

export function getRequestState(): RequestState | undefined {
  return requestStateStorage.getStore();
}

export function setRequestCsrfToken(token: string): void {
  const state = getRequestState();
  if (!state) {
    return;
  }
  state.csrfToken = token;
}

export function getRequestCsrfToken(): string | null {
  return getRequestState()?.csrfToken ?? null;
}

export function setResponseHeader(name: string, value: string): void {
  const state = getRequestState();
  if (!state) {
    return;
  }
  state.responseHeaders.set(name, value);
}

export function appendResponseHeader(name: string, value: string): void {
  const state = getRequestState();
  if (!state) {
    return;
  }
  state.responseHeaders.append(name, value);
}

export function appendResponseCookie(cookie: string): void {
  const state = getRequestState();
  if (!state) {
    return;
  }
  state.responseCookies.push(cookie);
  state.mutations.cookiesChanged = true;
  state.mutations.refreshRequested = true;
}

export function markActionRefresh(): void {
  const state = getRequestState();
  if (!state) {
    return;
  }
  state.mutations.refreshRequested = true;
}

export function markRevalidatedPath(pathname: string): void {
  const state = getRequestState();
  if (!state) {
    return;
  }
  state.mutations.revalidatedPaths.add(pathname);
  state.mutations.refreshRequested = true;
}

export function markRevalidatedTag(tag: string): void {
  const state = getRequestState();
  if (!state) {
    return;
  }
  state.mutations.revalidatedTags.add(tag);
  state.mutations.refreshRequested = true;
}

export function readRequestMutationState(): {
  refresh: boolean;
  cookiesChanged: boolean;
  revalidatedPaths: string[];
  revalidatedTags: string[];
} {
  const mutations = getRequestState()?.mutations;
  if (!mutations) {
    return {
      refresh: false,
      cookiesChanged: false,
      revalidatedPaths: [],
      revalidatedTags: [],
    };
  }

  return {
    refresh: mutations.refreshRequested,
    cookiesChanged: mutations.cookiesChanged,
    revalidatedPaths: [...mutations.revalidatedPaths],
    revalidatedTags: [...mutations.revalidatedTags],
  };
}

export function applyRequestStateToResponse(response: Response, state: RequestState): Response {
  let hasResponseHeaders = false;
  state.responseHeaders.forEach(() => {
    hasResponseHeaders = true;
  });
  if (!hasResponseHeaders && state.responseCookies.length === 0) {
    return response;
  }

  const headers = new Headers(response.headers);
  state.responseHeaders.forEach((value, name) => {
    headers.set(name, value);
  });
  for (const cookie of state.responseCookies) {
    headers.append("Set-Cookie", cookie);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

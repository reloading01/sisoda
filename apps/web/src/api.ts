import type { ApiErrorBody, AuthStatusResponse, Me, UserResponse } from '@sisoda/shared';
import { QueryClient, useMutation, useQuery, type QueryKey } from '@tanstack/react-query';
import i18next from 'i18next';
import { createContext, use, useSyncExternalStore } from 'react';

export class ApiError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody;

  constructor(status: number, body: ApiErrorBody) {
    super(body.error.message);
    this.status = status;
    this.body = body;
  }

  get code() {
    return this.body.error.code;
  }

  get fields() {
    return this.body.error.fields;
  }
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (failureCount, error) =>
        !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failureCount < 2,
    },
  },
});

const followUps = new Set<string>();

// For socket updates written into the cache: a response requested before the update would overwrite
// it when it lands (after a reconnect every list refetches at once), so one more fetch follows it.
export function refetchIfInFlight(queryKey: QueryKey) {
  const cache = queryClient.getQueryCache();
  for (const query of cache.findAll({ queryKey, fetchStatus: 'fetching' })) {
    if (followUps.has(query.queryHash)) continue;
    followUps.add(query.queryHash);
    const stop = cache.subscribe(({ query: changed }) => {
      if (changed !== query || changed.state.fetchStatus === 'fetching') return;
      stop();
      followUps.delete(query.queryHash);
      void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
    });
  }
}

export const meKey = ['me'];

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
}

function networkError() {
  return new ApiError(0, { error: { code: 'INTERNAL', message: i18next.t('errors.network') } });
}

async function send(path: string, { method = 'GET', body }: RequestOptions) {
  const json = body !== undefined && !(body instanceof FormData);
  try {
    return await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'accept-language': i18next.language, ...(json && { 'content-type': 'application/json' }) },
      body: json ? JSON.stringify(body) : (body as FormData | undefined),
    });
  } catch (err) {
    console.error(`${method} ${path} failed`, err);
    throw networkError();
  }
}

// fetch has no upload progress, so uploads go through XHR; wrapping the result in a Response lets
// them share the refresh and error handling below.
function sendWithProgress(path: string, body: FormData, onProgress: (fraction: number) => void, signal?: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.setRequestHeader('accept-language', i18next.language);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, {
          status: xhr.status,
          headers: { 'content-type': xhr.getResponseHeader('content-type') ?? '' },
        }),
      );
    xhr.onerror = () => {
      console.error(`POST ${path} failed`);
      reject(networkError());
    };
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

async function toApiError(res: Response) {
  if (res.headers.get('content-type')?.includes('application/json')) {
    const body = (await res.json()) as Partial<ApiErrorBody>;
    if (body.error) {
      // The account gates take over once `me` shows what is missing.
      if (body.error.code === 'EMAIL_NOT_VERIFIED' || body.error.code === 'TERMS_NOT_ACCEPTED') {
        void queryClient.invalidateQueries({ queryKey: meKey });
      }
      return new ApiError(res.status, body as ApiErrorBody);
    }
  }
  console.error(`Unexpected ${res.status} response from ${res.url}`);
  const rateLimited = res.status === 429;
  const message = rateLimited ? i18next.t('errors.rateLimited') : i18next.t('errors.unexpected', { status: res.status });
  return new ApiError(res.status, { error: { code: rateLimited ? 'RATE_LIMITED' : 'INTERNAL', message } });
}

// The refresh token rotates and the API treats a replayed one as theft, so all tabs take turns
// under one lock and first retry the request: another tab may already have refreshed the cookies.
function retryUnderLock(attempt: () => Promise<Response>) {
  return navigator.locks.request('sisoda-refresh', async () => {
    const retried = await attempt();
    if (retried.status !== 401) return retried;
    const refreshed = await send('/api/auth/refresh', { method: 'POST' });
    if (refreshed.status === 401) {
      queryClient.setQueryData(meKey, null);
      return retried;
    }
    if (!refreshed.ok) return refreshed;
    return attempt();
  });
}

export function retryWithRefresh(path: string, options: RequestOptions = {}) {
  return retryUnderLock(() => send(path, options));
}

// Reads that hit the rate limit wait out Retry-After and try again instead of failing the page;
// the shell shows a notice while any of them waits.
const rateLimitRetries = 4;
let rateLimitWaits = 0;
const rateLimitListeners = new Set<() => void>();

function setRateLimitWaits(change: number) {
  rateLimitWaits += change;
  for (const listener of rateLimitListeners) listener();
}

export function useRateLimited() {
  return useSyncExternalStore(
    (listener) => {
      rateLimitListeners.add(listener);
      return () => rateLimitListeners.delete(listener);
    },
    () => rateLimitWaits > 0,
  );
}

async function waitOutRateLimit(res: Response, tries: number) {
  const seconds = Number(res.headers.get('retry-after')) || 2 ** tries;
  setRateLimitWaits(1);
  try {
    await new Promise((resolve) => setTimeout(resolve, Math.min(seconds, 30) * 1000 + Math.random() * 500));
  } finally {
    setRateLimitWaits(-1);
  }
}

async function request<T>(path: string, attempt: () => Promise<Response>, read = false): Promise<T> {
  let res = await attempt();
  if (res.status === 401 && !path.startsWith('/api/auth/')) res = await retryUnderLock(attempt);
  for (let tries = 0; read && res.status === 429 && tries < rateLimitRetries; tries++) {
    await waitOutRateLimit(res, tries);
    res = await attempt();
  }
  if (!res.ok) throw await toApiError(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>(path, () => send(path, options), (options.method ?? 'GET') === 'GET');
}

export function upload<T>(
  path: string,
  body: FormData,
  { onProgress, signal }: { onProgress: (fraction: number) => void; signal?: AbortSignal },
): Promise<T> {
  return request<T>(path, () => sendWithProgress(path, body, onProgress, signal));
}

export function useAuthStatus() {
  return useQuery({
    queryKey: ['auth-status'],
    queryFn: () => api<AuthStatusResponse>('/api/auth/status'),
    staleTime: Infinity,
  });
}

// null means "not logged in"; any other failure stays an error.
export function useMe() {
  return useQuery({
    queryKey: meKey,
    queryFn: async (): Promise<Me | null> => {
      try {
        return (await api<UserResponse>('/api/users/me')).user;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
  });
}

// Set by RequireAuth so pages below it keep a user while the `me` query is cleared on logout.
export const CurrentUserContext = createContext<Me | null>(null);

export function useCurrentUser() {
  const me = use(CurrentUserContext);
  if (!me) throw new Error('useCurrentUser is only valid inside authenticated routes');
  return me;
}

export function useLogout() {
  return useMutation({
    mutationFn: () => api<void>('/api/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      // clear() would detach the mounted `me` observer, so it would never see the null.
      queryClient.setQueryData(meKey, null);
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meKey[0] });
    },
  });
}

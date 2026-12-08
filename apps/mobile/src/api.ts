import type { ApiErrorBody, Me, UserResponse } from '@sisoda/shared';
import { QueryClient, useQuery, type QueryKey } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { FileMode, type File } from 'expo-file-system';
import { fetch as streamingFetch } from 'expo/fetch';
import { createContext, use } from 'react';
import { Platform } from 'react-native';
import { apiUrl } from './config';
import i18next from './i18n';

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

// The device list names a session after this; the API parses the same format.
const androidConstants = Platform.constants as { Release?: string; Model?: string };
const appVersion = Constants.expoConfig?.version ?? '0';
const userAgent =
  Platform.OS === 'ios'
    ? `SisodaIOS/${appVersion} (iOS ${Platform.Version})`
    : `SisodaAndroid/${appVersion} (Android ${androidConstants.Release ?? Platform.Version}; ${androidConstants.Model ?? ''})`;

// The session lives in the API's httpOnly cookies, which the native HTTP stack keeps for apiUrl.
async function send(path: string, { method = 'GET', body }: RequestOptions) {
  try {
    return await fetch(`${apiUrl}${path}`, {
      method,
      credentials: 'include',
      headers: {
        'accept-language': i18next.language,
        'user-agent': userAgent,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    console.error(`${method} ${path} failed`, err);
    throw networkError();
  }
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

// The refresh token rotates and the API treats a replayed one as theft, so concurrent 401s share
// one refresh. Resolves to the refresh response.
let refreshing: Promise<Response> | null = null;

function refreshSession() {
  refreshing ??= send('/api/auth/refresh', { method: 'POST' }).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function retryAfterRefresh(attempt: () => Promise<Response>) {
  const refreshed = await refreshSession();
  if (refreshed.status === 401) {
    queryClient.setQueryData(meKey, null);
    return refreshed;
  }
  if (!refreshed.ok) return refreshed;
  return attempt();
}

// For callers that need the raw response, like the socket's reconnect.
export function retryWithRefresh(path: string) {
  return retryAfterRefresh(() => send(path, {}));
}

async function request<T>(path: string, attempt: () => Promise<Response>): Promise<T> {
  let res = await attempt();
  if (res.status === 401 && !path.startsWith('/api/auth/')) res = await retryAfterRefresh(attempt);
  if (!res.ok) throw await toApiError(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<T>(path, () => send(path, options));
}

// Expo's fetch rejects React Native's { uri, name, type } file parts, so uploads go through XHR; wrapping the
// result in a Response lets them share the refresh and error handling above.
function sendForm(path: string, body: FormData, method: 'POST' | 'PUT') {
  return new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, `${apiUrl}${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('accept-language', i18next.language);
    xhr.onload = () =>
      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, {
          status: xhr.status,
          headers: { 'content-type': xhr.getResponseHeader('content-type') ?? '' },
        }),
      );
    xhr.onerror = () => {
      console.error(`${method} ${path} failed`);
      reject(networkError());
    };
    xhr.send(body);
  });
}

export function upload<T>(path: string, body: FormData, method: 'POST' | 'PUT' = 'POST'): Promise<T> {
  return request<T>(path, () => sendForm(path, body, method));
}

// Streams a cookie-authenticated download into `file`. Expo's fetch shares React Native's cookie store and,
// unlike File.downloadFileAsync, sends the session; its body arrives in chunks, so a large zip never sits in memory.
export async function downloadTo(path: string, file: File) {
  const attempt = async () => {
    try {
      return (await streamingFetch(`${apiUrl}${path}`, {
        credentials: 'include',
        headers: { 'accept-language': i18next.language, 'user-agent': userAgent },
      })) as unknown as Response;
    } catch (err) {
      console.error(`GET ${path} failed`, err);
      throw networkError();
    }
  };
  let res = await attempt();
  if (res.status === 401) res = await retryAfterRefresh(attempt);
  if (!res.ok || !res.body) throw await toApiError(res);
  const reader = res.body.getReader();
  const handle = file.open(FileMode.WriteOnly);
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) await handle.writeBytes(chunk.value);
  } finally {
    handle.close();
  }
}

// React Native's FormData sends a { uri, name, type } entry as the file at that uri.
export function fileForm(field: string, file: { uri: string; name: string; type: string }) {
  const body = new FormData();
  body.append(field, file as unknown as Blob);
  return body;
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

// Set by the signed-in layout so screens below it keep a user while `me` is cleared on logout.
export const CurrentUserContext = createContext<Me | null>(null);

export function useCurrentUser() {
  const me = use(CurrentUserContext);
  if (!me) throw new Error('useCurrentUser is only valid inside signed-in screens');
  return me;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

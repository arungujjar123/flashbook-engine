import type { ApiErrorBody } from './types';

/** Any non-2xx reply, with the server's error code and request id kept for display. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null,
    readonly retryAfterSeconds: number | null = null,
    readonly details: unknown = undefined,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiResponse<T> {
  status: number;
  data: T;
  requestId: string | null;
  replayed: boolean;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
  token?: string | null;
  /** Required by the API on hold and booking writes; reuse it only when retrying one action. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** 'no-cache' revalidates with the stored ETag every time, so unchanged replies are 304s. */
  cache?: RequestCache;
}

export async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
      cache: options.cache,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server', null);
  }

  const requestId = res.headers.get('x-request-id');
  const text = await res.text();
  const json: unknown = text ? safeParse(text) : undefined;

  if (!res.ok) {
    const error = (json as ApiErrorBody | undefined)?.error;
    const retryAfter = Number(res.headers.get('retry-after'));
    throw new ApiError(
      res.status,
      error?.code ?? `HTTP_${res.status}`,
      error?.message ?? res.statusText,
      error?.requestId ?? requestId,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      error?.details,
    );
  }

  return {
    status: res.status,
    data: json as T,
    requestId,
    replayed: res.headers.get('idempotent-replayed') === 'true',
  };
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

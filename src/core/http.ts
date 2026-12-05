import { HttpError, TimeoutError } from './errors.js';
import { redact } from './redact.js';

export interface HttpRequest {
  url: string;
  method?: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  /**
   * Число ПОВТОРНЫХ попыток. Жёстко ограничено MAX_RETRIES.
   * Повторы выполняются только для сетевых ошибок, 429 и 5xx.
   * Для POST по умолчанию 0 — чтобы не платить дважды.
   */
  retries?: number;
  redirect?: RequestRedirect;
  /** Человекочитаемое имя операции для сообщений об ошибках. */
  label: string;
}

export interface HttpResponse<T> {
  status: number;
  data: T;
  headers: Headers;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const MAX_RETRIES = 3;
const DEFAULT_TIMEOUT_MS = 15_000;

let fetchImpl: FetchLike = (input, init) => fetch(input, init);

/** Подмена fetch для mock-тестов. Возвращает функцию восстановления. */
export function setFetch(fn: FetchLike): () => void {
  const prev = fetchImpl;
  fetchImpl = fn;
  return () => {
    fetchImpl = prev;
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isRetryable(status: number | undefined): boolean {
  return status === undefined || status === 429 || status >= 500;
}

export async function httpJson<T = unknown>(req: HttpRequest): Promise<HttpResponse<T>> {
  const method = req.method ?? 'GET';
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = Math.min(Math.max(req.retries ?? (method === 'GET' ? 2 : 0), 0), MAX_RETRIES);

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(Math.min(500 * 2 ** (attempt - 1), 4000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { Accept: 'application/json', ...req.headers };
      let body: string | undefined;
      if (req.body !== undefined) {
        headers['Content-Type'] ??= 'application/json';
        body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      }
      const res = await fetchImpl(req.url, { method, headers, body, signal: controller.signal, redirect: req.redirect });
      const text = await res.text();
      if (!res.ok) {
        const snippet = redact(text.slice(0, 500));
        const err = new HttpError(`${req.label}: HTTP ${res.status}`, res.status, snippet);
        if (isRetryable(res.status) && attempt < retries) {
          lastErr = err;
          continue;
        }
        throw err;
      }
      let data: T;
      try {
        data = (text ? JSON.parse(text) : {}) as T;
      } catch {
        throw new HttpError(`${req.label}: ответ не является JSON`, res.status, redact(text.slice(0, 200)));
      }
      return { status: res.status, data, headers: res.headers };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      const aborted = (e as { name?: string })?.name === 'AbortError';
      const err = aborted
        ? new TimeoutError(req.label, timeoutMs)
        : new HttpError(`${req.label}: сетевая ошибка (${redact(String((e as Error)?.message ?? e))})`, undefined);
      lastErr = err;
      if (attempt < retries) continue;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

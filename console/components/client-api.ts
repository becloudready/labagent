'use client';

export interface ApiResult<T = Record<string, unknown>> { ok: boolean; data: T; error?: string }

/** Call a console API route. Never throws: errors come back as { ok: false, error } with a message that is safe to show. */
export async function api<T = Record<string, unknown>>(path: string, method = 'POST', body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, data: data as T, error: (data as { error?: string }).error ?? `Request failed (${res.status})` };
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, data: {} as T, error: 'Could not reach the server. Check your connection.' };
  }
}

import { NextResponse } from 'next/server';
import { initializeDb } from '@/lib/db';
import { getSession, consoleRole, type ConsoleRole } from '@/lib/auth';
import { ensureUser } from '@/lib/users';
import type { Actor } from '@/lib/permissions';
import { ServiceError } from '@/lib/services/errors';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function requireActor(roles?: ConsoleRole[]): Promise<Actor | NextResponse> {
  await initializeDb();
  const s = await getSession();
  if (!s) return NextResponse.json({ error: 'Sign in first' }, { status: 401, headers: NO_STORE });
  await ensureUser(s);
  const actor = { id: s.id, email: s.email, cRole: consoleRole(s.role), lpRole: s.role };
  if (roles && !roles.includes(actor.cRole)) return NextResponse.json({ error: 'Not allowed' }, { status: 403, headers: NO_STORE });
  return actor;
}

export const isResponse = (x: unknown): x is NextResponse => x instanceof NextResponse;

/** Run a handler body and turn service errors into JSON responses with the right status. Unknown errors become a plain 500. */
export async function respond<T>(fn: () => Promise<T>): Promise<NextResponse> {
  try {
    return NextResponse.json(await fn(), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof ServiceError) return NextResponse.json({ error: e.message }, { status: e.status, headers: NO_STORE });
    console.error('route error', (e as Error).name);
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500, headers: NO_STORE });
  }
}

export async function readJson<T>(request: Request): Promise<T> {
  try { return await request.json() as T; } catch { throw new ServiceError('Send valid JSON', 400); }
}

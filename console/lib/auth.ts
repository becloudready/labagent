// Session handling: an HS256 JWT in a cookie, signed with this app's own JWT_SECRET. This app has its own sign-in (lib/login.ts) and shares nothing with any other app.
// There is no fallback secret (a missing secret is an error). The role names (super_admin, trainer, ...) are this app's own vocabulary, mapped to three console roles.
import { SignJWT, jwtVerify } from 'jose';
import { cookies } from 'next/headers';

export type ConsoleRole = 'learner' | 'instructor' | 'admin';

export interface SessionUser {
  id: string;
  email: string;
  role: string;            // super_admin, training_admin, trainer, manager or learner
  first_name?: string;
  last_name?: string;
}

export const COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'lms_session';
const MAX_AGE = 60 * 60 * 8;

export function getSecret(): Uint8Array {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error('JWT_SECRET must be set to at least 32 characters');
  return new TextEncoder().encode(s);
}

/** Roles to console roles. manager and unknown roles map to learner. */
export function consoleRole(role: string): ConsoleRole {
  if (role === 'super_admin' || role === 'training_admin') return 'admin';
  if (role === 'trainer') return 'instructor';
  return 'learner';
}

export async function createSession(user: SessionUser): Promise<string> {
  return new SignJWT({ ...user })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('8h')
    .sign(getSecret());
}

export async function verifySession(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret());
    if (typeof payload.id !== 'string' || typeof payload.email !== 'string' || typeof payload.role !== 'string') return null;
    return payload as unknown as SessionUser;
  } catch {
    return null;
  }
}

export async function getSession(): Promise<SessionUser | null> {
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  return token ? verifySession(token) : null;
}

/** Secure (HTTPS only) unless PUBLIC_URL is a plain http address, such as http://localhost:3000 on a laptop. */
export function secureCookies(env: Record<string, string | undefined> = process.env): boolean {
  const url = env.PUBLIC_URL?.trim();
  if (url) return !url.toLowerCase().startsWith('http://');
  return env.NODE_ENV === 'production';
}

export function cookieOptions() {
  return {
    httpOnly: true,
    secure: secureCookies(),
    sameSite: 'lax' as const,
    maxAge: MAX_AGE,
    path: '/',
    ...(process.env.SESSION_COOKIE_DOMAIN ? { domain: process.env.SESSION_COOKIE_DOMAIN } : {}),
  };
}

/** Where a person signs in: this app's own page. */
export function loginUrl(next?: string): string {
  return next ? `/login?next=${encodeURIComponent(next)}` : '/login';
}

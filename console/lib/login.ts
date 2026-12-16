// The console's own sign-in: a short list of admin emails and one shared password, both from the environment (labagent.env). No other app is involved.
//   CONSOLE_ADMIN_EMAILS    comma or space separated, e.g. "a@example.com, b@example.com"
//   CONSOLE_ADMIN_PASSWORD  at least 16 characters (the deploy script makes one)
// Everyone who gets in is a super admin. Wrong guesses cost a second each and are counted by Cloudflare's own rate limiting if you turn it on.
import type { SessionUser } from '@/lib/auth';

export const MIN_PASSWORD = 16;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const adminEmails = (env: Record<string, string | undefined> = process.env): string[] =>
  (env.CONSOLE_ADMIN_EMAILS ?? '').split(/[\s,;]+/).map(e => e.trim().toLowerCase()).filter(e => EMAIL.test(e));

/** Equal strings, in time that does not depend on where they differ. Both are hashed first so their lengths do not leak either. */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const h = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export const adminId = (email: string) => `admin-${email.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;

/** The session to issue, or null. Not configured, a short password, an unknown email and a wrong password all give null, and the caller says the same thing for each. */
export async function adminLogin(email: unknown, password: unknown, env: Record<string, string | undefined> = process.env): Promise<SessionUser | null> {
  const expected = env.CONSOLE_ADMIN_PASSWORD ?? '';
  const allowed = adminEmails(env);
  if (expected.length < MIN_PASSWORD || allowed.length === 0) return null;
  if (typeof email !== 'string' || typeof password !== 'string') return null;
  const e = email.trim().toLowerCase();
  const passwordOk = await sameSecret(password, expected);          // always compared, so a wrong email takes as long as a wrong password
  if (!allowed.includes(e) || !passwordOk) return null;
  return { id: adminId(e), email: e, role: 'super_admin', first_name: e.split('@')[0], last_name: '' };
}

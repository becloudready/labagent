// The "are you a person" check on the sign-in form: Cloudflare Turnstile. On only when both values are set, so local development and tests need nothing.
//   TURNSTILE_SITE_KEY     public, goes into the page (labagent.env)
//   TURNSTILE_SECRET_KEY   secret (labagent.env), used here to ask Cloudflare whether the answer the browser sent is real
type Env = Record<string, string | undefined>;

export const TURNSTILE_FIELD = 'cf-turnstile-response';
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export const turnstileSiteKey = (env: Env = process.env): string | null =>
  env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY ? env.TURNSTILE_SITE_KEY : null;

/** True when the check is off, or when Cloudflare confirms the token. Anything else (no token, a used or made-up token, Cloudflare unreachable) is false. */
export async function passedTurnstile(token: unknown, ip: string | null, env: Env = process.env, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!turnstileSiteKey(env)) return true;
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  try {
    const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY!, response: token });
    if (ip) body.set('remoteip', ip);
    const res = await fetcher(VERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    return (await res.json() as { success?: boolean }).success === true;
  } catch { return false; }
}

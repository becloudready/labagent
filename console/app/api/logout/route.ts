import { NextResponse } from 'next/server';
import { COOKIE_NAME, cookieOptions, loginUrl } from '@/lib/auth';
import { appUrl, publicOrigin } from '@/lib/public-url';

// Public on purpose (see middleware.ts): signing out must work with an expired or broken session, and it needs no session to do its job.
// POST only, from the Sign out button. A request that a page on another site caused is refused, so nobody can sign a visitor out from outside.
export async function POST(request: Request) {
  if (!sameSite(request)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const target = loginUrl();
  const res = NextResponse.redirect(appUrl(target, request), 303);
  // The same name, path and domain the cookie was set with, or the browser keeps the old one.
  res.cookies.set(COOKIE_NAME, '', { ...cookieOptions(), maxAge: 0 });
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

/** Browsers say where a request came from: Sec-Fetch-Site, and Origin on a POST. Behind a proxy the URL host can differ, so the Host headers count too. */
function sameSite(request: Request): boolean {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false;
  const origin = request.headers.get('origin');
  if (!origin) return true;                             // a plain form post from the same page, or a tool
  let host: string;
  try { host = new URL(origin).host; } catch { return false; }
  const mine = [new URL(publicOrigin(request)).host, new URL(request.url).host, request.headers.get('host'), request.headers.get('x-forwarded-host')];
  return mine.includes(host);
}

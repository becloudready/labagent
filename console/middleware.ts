import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
import { appUrl } from '@/lib/public-url';

// Runs on the Edge, so it cannot import lib/auth.ts (next/headers). Keep the role map in sync with consoleRole().
// /api/logout must work with an expired session. /api/dev-login answers only in development (it checks for itself).
const PUBLIC_PATHS = ['/login', '/api/health', '/api/dev-login', '/api/login', '/api/logout'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ROLE_PATHS: Record<string, string[]> = {
  '/admin': ['super_admin', 'training_admin'],
  '/instructor': ['super_admin', 'training_admin', 'trainer'],
  '/people': ['super_admin', 'training_admin', 'trainer', 'manager'],
  '/manager': ['manager', 'super_admin', 'training_admin'],
  '/learner': ['super_admin', 'training_admin', 'trainer', 'manager', 'learner'],
};

function homeFor(role: string): string {
  if (role === 'super_admin' || role === 'training_admin') return '/admin/overview';
  if (role === 'trainer') return '/instructor/cohorts';
  if (role === 'manager') return '/manager/team';
  return '/learner/labs';
}

function loginRedirect(request: NextRequest, clearCookie: boolean) {
  const url = appUrl('/login', request);
  url.searchParams.set('next', request.nextUrl.pathname);
  const res = NextResponse.redirect(url);
  if (clearCookie) res.cookies.delete(process.env.SESSION_COOKIE_NAME || 'lms_session');
  return res;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // Cross-site request forgery: a browser marks a request another site started. Nothing that changes data may come from one. (The session cookie
  // is also SameSite=Lax, so this is the second layer.)
  if (pathname.startsWith('/api/') && !SAFE_METHODS.has(request.method) && request.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  }
  if (PUBLIC_PATHS.some(p => pathname === p || pathname.startsWith(p + '/'))) return NextResponse.next();

  const secret = process.env.JWT_SECRET;
  const token = request.cookies.get(process.env.SESSION_COOKIE_NAME || 'lms_session')?.value;
  if (!secret || secret.length < 32 || !token) {
    return pathname.startsWith('/api/')
      ? NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      : loginRedirect(request, false);
  }

  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
    const user = payload as { id: string; role: string; email: string };
    if (pathname === '/') return NextResponse.redirect(appUrl(homeFor(user.role), request));
    for (const [prefix, roles] of Object.entries(ROLE_PATHS)) {
      if (pathname.startsWith(prefix) && !roles.includes(user.role)) {
        return NextResponse.redirect(appUrl(homeFor(user.role), request));
      }
    }
    return NextResponse.next();
  } catch {
    return pathname.startsWith('/api/')
      ? NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      : loginRedirect(request, true);
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.svg|.*\\.png|.*\\.jpg|.*\\.ico).*)'],
};

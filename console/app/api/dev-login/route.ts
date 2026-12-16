import { NextResponse } from 'next/server';
import { COOKIE_NAME, cookieOptions, createSession } from '@/lib/auth';
import { DEV_USERS, devUserId, type DevUserKey } from '@/lib/dev-users';
import { appUrl } from '@/lib/public-url';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Local development and end-to-end tests only. Disabled in production, whenever DEV_LOGIN_EMAIL is empty, and for any request not addressed to localhost.
// ?role=learner|manager|trainer|training_admin|super_admin  &email=someone@example.com (defaults to <role>.<DEV_LOGIN_EMAIL>)
export async function GET(request: Request) {
  const base = process.env.DEV_LOGIN_EMAIL;
  const host = new URL(request.url).hostname;
  if (process.env.NODE_ENV === 'production' || !base || !['localhost', '127.0.0.1', '[::1]', '::1'].includes(host)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const q = new URL(request.url).searchParams;
  // ?user=admin|student signs in as one of the two fixed test accounts (see lib/dev-users.ts)
  const fixed = DEV_USERS[q.get('user') as DevUserKey];
  if (q.get('user') && !fixed) return NextResponse.json({ error: 'Unknown test user' }, { status: 400 });
  if (fixed) {
    const token = await createSession({ id: devUserId(fixed.email), email: fixed.email, role: fixed.role, first_name: fixed.first, last_name: fixed.last });
    const res = NextResponse.redirect(appUrl('/', request));
    res.cookies.set(COOKIE_NAME, token, cookieOptions());
    return res;
  }
  const role = q.get('role') || 'super_admin';
  if (!['super_admin', 'training_admin', 'trainer', 'manager', 'learner'].includes(role)) return NextResponse.json({ error: 'Unknown role' }, { status: 400 });
  const email = (q.get('email') || `${role}.${base}`).toLowerCase();
  if (!EMAIL.test(email)) return NextResponse.json({ error: 'Bad email' }, { status: 400 });
  const id = devUserId(email);
  const token = await createSession({ id, email, role, first_name: 'Dev', last_name: role });
  const res = NextResponse.redirect(appUrl('/', request));
  res.cookies.set(COOKIE_NAME, token, cookieOptions());
  return res;
}

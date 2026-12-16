import { NextResponse } from 'next/server';
import { COOKIE_NAME, cookieOptions, createSession } from '@/lib/auth';
import { adminLogin } from '@/lib/login';
import { studentLogin } from '@/lib/students';
import { initializeDb, queryFirst } from '@/lib/db';
import { passedTurnstile, TURNSTILE_FIELD } from '@/lib/turnstile';
import { appUrl } from '@/lib/public-url';

// Public on purpose (see middleware.ts): it is how a person gets a session. POST only, from the /login form.
export async function POST(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if (site === 'cross-site') return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  let email: unknown, password: unknown, human: unknown;
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('application/json')) ({ email, password, [TURNSTILE_FIELD]: human } = await request.json().catch(() => ({})) as Record<string, unknown>);
  else { const f = await request.formData().catch(() => null); email = f?.get('email'); password = f?.get('password'); human = f?.get(TURNSTILE_FIELD); }
  // The person check comes first: without it no password is even looked at, so a script cannot guess passwords.
  if (!await passedTurnstile(human, request.headers.get('cf-connecting-ip'))) return NextResponse.redirect(appUrl('/login?error=2', request), 303);
  let user = await adminLogin(email, password);
  if (!user) { await initializeDb(); user = await studentLogin(email, password); }
  if (!user) {
    await new Promise(r => setTimeout(r, 1000));                       // a wrong guess costs a second
    return NextResponse.redirect(appUrl('/login?error=1', request), 303);
  }
  const known = await queryFirst<{ first_name: string; last_name: string }>('SELECT first_name, last_name FROM people WHERE email = ?', [user.email]);   // the directory's name, if it has one
  if (known) { user.first_name = known.first_name; user.last_name = known.last_name; }
  const res = NextResponse.redirect(appUrl('/', request), 303);
  res.cookies.set(COOKIE_NAME, await createSession(user), cookieOptions());
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

import Script from 'next/script';
import { DEV_USERS } from '@/lib/dev-users';
import { turnstileSiteKey } from '@/lib/turnstile';

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const error = (await searchParams).error;
  const failed = error === '1', notHuman = error === '2';
  const siteKey = turnstileSiteKey();
  const dev = process.env.NODE_ENV !== 'production' && !!process.env.DEV_LOGIN_EMAIL;
  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <div className="bg-white border border-gray-200 rounded-xl p-8 max-w-sm w-full text-center">
        <h1 className="text-lg font-semibold">LabAgent by beCloudReady</h1>
        {dev ? (
          <>
            <p className="text-sm text-gray-500 mt-2">Test accounts for this machine. Pick who to sign in as.</p>
            <div className="mt-6 space-y-3 text-left">
              {Object.entries(DEV_USERS).map(([key, u]) => (
                <a key={key} href={`/api/dev-login?user=${key}`} className="block rounded-lg border border-gray-300 px-4 py-3 hover:bg-gray-50">
                  <span className="block text-sm font-medium text-gray-900">Sign in as {u.label}</span>
                  <span className="block text-xs text-gray-500 mt-0.5">{u.email}</span>
                  <span className="block text-xs text-gray-500">{u.hint}</span>
                </a>
              ))}
            </div>
          </>
        ) : (
          <>
            <form method="post" action="/api/login" className="mt-6 space-y-3 text-left">
              <label className="block text-sm text-gray-700">Email
                <input name="email" type="email" required autoComplete="username" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
              </label>
              <label className="block text-sm text-gray-700">Password
                <input name="password" type="password" required autoComplete="current-password" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
              </label>
              {siteKey && <div className="cf-turnstile" data-sitekey={siteKey} data-size="flexible" data-theme="light" />}
              {failed && <p role="alert" className="text-sm text-red-600">That email and password did not match.</p>}
              {notHuman && <p role="alert" className="text-sm text-red-600">Please wait for the check above to finish, then sign in again.</p>}
              <button type="submit" className="w-full rounded-lg bg-azure text-white py-2 text-sm font-medium">Sign in</button>
            </form>
            {siteKey && <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js" strategy="afterInteractive" />}
          </>
        )}
      </div>
    </div>
  );
}

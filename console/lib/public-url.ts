// The console's own address. Redirects and links in emails use PUBLIC_URL when it is set, never the request's Host header: behind a proxy the
// server sees its bind address (0.0.0.0:3000), and a Host header is whatever the caller sends, so trusting it would let anyone put their own
// domain into a password email. Pure, so the Edge middleware can use it.
export function publicOrigin(request: Request, env: Record<string, string | undefined> = process.env): string {
  const configured = env.PUBLIC_URL?.trim();
  if (configured) { try { return new URL(configured).origin; } catch { /* checked at start: lib/boot.ts */ } }
  return new URL(request.url).origin;
}

export function appUrl(path: string, request: Request): URL {
  return new URL(path, publicOrigin(request));
}

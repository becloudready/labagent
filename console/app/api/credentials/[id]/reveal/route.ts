import { NextResponse } from 'next/server';
import { requireActor, isResponse } from '@/lib/api';
import { revealCredential, NotFound } from '@/lib/credentials';

const NO_STORE = { 'Cache-Control': 'no-store' };

// POST, not GET: the response carries a password, so it must not be cacheable, prefetched or sit in a URL history.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor();
  if (isResponse(a)) return a;
  const { id } = await params;
  try {
    return NextResponse.json({ password: await revealCredential(a, id) }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof NotFound) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE });
    return NextResponse.json({ error: 'Could not show the password' }, { status: 500, headers: NO_STORE });
  }
}

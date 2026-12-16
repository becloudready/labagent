import { NextResponse } from 'next/server';
import { requireActor, isResponse } from '@/lib/api';
import { getJobLog } from '@/lib/services/admin';
import { ServiceError } from '@/lib/services/errors';

// Plain text download. Logs were redacted before storage; the admin check still applies.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  try {
    const text = await getJobLog(a, id);
    return new NextResponse(text || '(no log)', { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="job-${id}.log"`, 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof ServiceError) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 });
  }
}

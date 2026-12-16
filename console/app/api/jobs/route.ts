import { requireActor, isResponse, respond } from '@/lib/api';
import { listJobs } from '@/lib/services/admin';

export async function GET(request: Request) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  const p = new URL(request.url).searchParams;
  return respond(async () => ({ jobs: await listJobs(a, { status: p.get('status') || undefined, type: p.get('type') || undefined,
    runner: p.get('runner') || undefined, q: p.get('q') || undefined, limit: Number(p.get('limit')) || undefined, offset: Number(p.get('offset')) || undefined }) }));
}

import { requireActor, isResponse, respond } from '@/lib/api';
import { listEvents } from '@/lib/services/admin';

export async function GET(request: Request) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  const p = new URL(request.url).searchParams;
  return respond(async () => ({ events: await listEvents(a, { action: p.get('action') || undefined, entityType: p.get('entity_type') || undefined,
    actor: p.get('actor') || undefined, from: p.get('from') || undefined, to: p.get('to') || undefined, limit: Number(p.get('limit')) || undefined, offset: Number(p.get('offset')) || undefined }) }));
}

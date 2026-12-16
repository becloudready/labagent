import { requireActor, isResponse, respond } from '@/lib/api';
import { revealGpuLinks } from '@/lib/services/gpu';

// POST, not GET: the response carries every learner's login, so it must not be cached, prefetched or kept in a URL history.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(() => revealGpuLinks(a, id));
}

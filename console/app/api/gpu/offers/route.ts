import { requireActor, isResponse, respond } from '@/lib/api';
import { findOffers } from '@/lib/gpu-offers';
import { allowedGpuCounts } from '@/lib/gpu';
import { parseGpuRequest, resolveCards } from '@/lib/services/gpu';
import { ServiceError } from '@/lib/services/errors';

// What a launch with these choices would rent right now: the exact machines, cheapest first. Read-only: asks the clouds, rents nothing.
export async function GET(request: Request) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const q = new URL(request.url).searchParams;
  return respond(async () => {
    const c = parseGpuRequest({ card: q.get('card') ?? '', gpus: Number(q.get('gpus') ?? 1), location: q.get('location') ?? 'any', cloud: q.get('cloud') ?? 'auto', learners: 1, hours: 1 },
      process.env, await resolveCards(q.get('card')));
    if (!allowedGpuCounts(a.cRole).includes(c.gpus)) throw new ServiceError(`Only an admin can start a machine with ${c.gpus} GPUs.`, 403);
    try { return await findOffers({ card: c.card, gpus: c.gpus, location: c.location, cloud: c.cloud }, q.get('refresh') === '1'); }
    catch (e) { throw new ServiceError((e as Error).message, 502); }
  });
}

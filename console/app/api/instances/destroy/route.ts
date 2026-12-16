import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { destroyInstances } from '@/lib/services/instances';
import { ServiceError } from '@/lib/services/errors';

// Bulk destroy. Each id is permission-checked on its own; one id the caller may not manage fails the whole request before anything is queued.
export async function POST(request: Request) {
  const a = await requireActor();
  if (isResponse(a)) return a;
  return respond(async () => {
    const { ids } = await readJson<{ ids?: unknown }>(request);
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || !ids.every(i => typeof i === 'string')) throw new ServiceError('Send 1 to 500 lab ids.');
    return destroyInstances(a, ids as string[]);
  });
}

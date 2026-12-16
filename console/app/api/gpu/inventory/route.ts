import { requireActor, isResponse, respond } from '@/lib/api';
import { findInventory, inventoryFor } from '@/lib/gpu-offers';
import { ServiceError } from '@/lib/services/errors';

// Which GPUs the clouds whose keys are set here have free right now, grouped by card, with the machine sizes this person may rent.
// Read-only: asks the clouds, rents nothing. The launch form is built from this, so it never offers a GPU nobody has.
export async function GET(request: Request) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const fresh = new URL(request.url).searchParams.get('refresh') === '1';
  return respond(async () => {
    try { return inventoryFor(await findInventory(fresh), a.cRole); }
    catch (e) { throw new ServiceError((e as Error).message, 502); }
  });
}

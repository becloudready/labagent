import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { ServiceError } from '@/lib/services/errors';
import { assignSlot, autoAssignSlots, slotTable, unassignSlot } from '@/lib/services/gpu-slots';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(() => slotTable(a, id));
}

/** { action: 'assign', slot, enrollmentId } | { action: 'unassign', slot } | { action: 'auto' } */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => {
    const b = await readJson<{ action?: string; slot?: string; enrollmentId?: string }>(request);
    if (b.action === 'assign') return assignSlot(a, id, { slot: String(b.slot ?? ''), enrollmentId: String(b.enrollmentId ?? '') });
    if (b.action === 'unassign') return unassignSlot(a, id, String(b.slot ?? ''));
    if (b.action === 'auto') return autoAssignSlots(a, id);
    throw new ServiceError('Choose assign, unassign or auto.', 400);
  });
}

import { requireActor, isResponse, respond } from '@/lib/api';
import { removeLearner } from '@/lib/services/roster';

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string; enrollmentId: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id, enrollmentId } = await params;
  return respond(() => removeLearner(a, id, enrollmentId));
}

import { requireActor, isResponse, respond } from '@/lib/api';
import { offboardCohort } from '@/lib/services/instances';

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(() => offboardCohort(a, id));
}

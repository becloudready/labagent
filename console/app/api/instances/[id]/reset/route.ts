import { requireActor, isResponse, respond } from '@/lib/api';
import { resetInstance } from '@/lib/services/instances';

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor();
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(() => resetInstance(a, id));
}

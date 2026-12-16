import { requireActor, isResponse, respond } from '@/lib/api';
import { getJobDetail } from '@/lib/services/admin';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => ({ job: await getJobDetail(a, id) }));
}

import { requireActor, isResponse, respond } from '@/lib/api';
import { instanceLog } from '@/lib/services/admin';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor();
  if (isResponse(a)) return a;
  const { id } = await params;
  const type = new URL(request.url).searchParams.get('type');
  return respond(() => instanceLog(a, id, type === 'launch' || type === 'destroy' ? type : undefined));
}

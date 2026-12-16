import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { shareGpuWithClass } from '@/lib/services/gpu';

/** Give a running GPU session that has no class to a class: each enrolled learner gets one of its logins. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  const body = await readJson<{ classId?: string }>(request);
  return respond(() => shareGpuWithClass(a, id, String(body.classId ?? '')));
}

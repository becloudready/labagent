import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { setCohortGuide } from '@/lib/services/cohorts';

/** Change what students read on the class card. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => setCohortGuide(a, id, (await readJson<{ guide?: unknown }>(request)).guide));
}

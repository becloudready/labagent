import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { removeLearners } from '@/lib/services/roster';

/** Take several learners out of a class at once. Their shared GPU slots are withdrawn; the machine is not touched. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => {
    const body = await readJson<{ enrollmentIds?: unknown }>(request);
    return removeLearners(a, id, Array.isArray(body.enrollmentIds) ? (body.enrollmentIds as unknown[]).map(String) : []);
  });
}

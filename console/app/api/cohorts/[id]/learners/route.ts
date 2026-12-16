import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { addLearners, cohortRoster } from '@/lib/services/roster';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => ({ learners: await cohortRoster(a, id) }));
}

/** Body { "learners": "a@x.test, b@x.test" } or the text of a CSV. Emails already in the class are skipped and reported. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => addLearners(a, id, (await readJson<{ learners?: string }>(request)).learners ?? ''));
}

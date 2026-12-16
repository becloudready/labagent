import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { createCohort, listCohorts, type CohortInput } from '@/lib/services/cohorts';

export async function GET() {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  return respond(async () => ({ cohorts: await listCohorts(a) }));
}

export async function POST(request: Request) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  return respond(async () => ({ cohort: await createCohort(a, await readJson<CohortInput>(request)) }));
}

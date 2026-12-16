import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { launchSelf, listInstances } from '@/lib/services/instances';

export async function GET() {
  const a = await requireActor();
  if (isResponse(a)) return a;
  return respond(async () => ({ instances: await listInstances(a) }));
}

export async function POST(request: Request) {
  const a = await requireActor();
  if (isResponse(a)) return a;
  return respond(async () => {
    const b = await readJson<{ lab?: string; platform?: string; cohort_id?: string }>(request);
    return { instance: await launchSelf(a, { lab: String(b.lab ?? ''), platform: b.platform, cohortId: b.cohort_id }) };
  });
}

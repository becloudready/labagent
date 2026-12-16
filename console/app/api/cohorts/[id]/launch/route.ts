import { requireActor, isResponse, respond } from '@/lib/api';
import { launchCohort } from '@/lib/services/instances';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  // Optional body {"lab": "<slug>"} starts one lab of the class; with no body every lab the class has is started.
  const body = (await request.json().catch(() => ({}))) as { lab?: unknown };
  return respond(() => launchCohort(a, id, undefined, typeof body.lab === 'string' ? body.lab : undefined));
}

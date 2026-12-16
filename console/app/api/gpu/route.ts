import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { launchGpu, listGpuSessions, type GpuRequest } from '@/lib/services/gpu';

export async function GET() {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  return respond(async () => ({ sessions: await listGpuSessions(a) }));
}

export async function POST(request: Request) {
  const a = await requireActor(['instructor', 'admin']);
  if (isResponse(a)) return a;
  return respond(async () => ({ instance: await launchGpu(a, await readJson<GpuRequest>(request)) }));
}

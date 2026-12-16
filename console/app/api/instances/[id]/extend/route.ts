import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { extendInstance } from '@/lib/services/instances';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor();
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => {
    const b = await readJson<{ hours?: number }>(request);
    return { instance: await extendInstance(a, id, Number(b.hours)) };
  });
}

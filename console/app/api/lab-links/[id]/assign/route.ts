import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { assignLab } from '@/lib/services/lab-links';
import { ServiceError } from '@/lib/services/errors';

// Admin only. { userId: "<student id>" } gives the lab to that student, { userId: null } takes it back.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => {
    const { userId } = await readJson<{ userId?: unknown }>(request);
    if (userId !== null && typeof userId !== 'string') throw new ServiceError('Send userId as a student id, or null');
    return assignLab(a, id, userId as string | null);
  });
}

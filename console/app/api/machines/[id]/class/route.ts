import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { setMachineClass } from '@/lib/services/lab-links';
import { ServiceError } from '@/lib/services/errors';

// Admin only. { classId: "<class id>" } says which class a machine synced from a laptop is for and gives each enrolled learner a free notebook;
// { classId: null } takes it out of its class. Nothing is launched or destroyed.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  const { id } = await params;
  return respond(async () => {
    const { classId } = await readJson<{ classId?: unknown }>(request);
    if (classId !== null && typeof classId !== 'string') throw new ServiceError('Send classId as a cohort id, or null');
    return setMachineClass(a, id, classId as string | null);
  });
}

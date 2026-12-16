import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { listDepartments, saveDepartment } from '@/lib/services/people';

export async function GET() {
  const a = await requireActor();
  if (isResponse(a)) return a;
  return respond(async () => ({ departments: await listDepartments(a) }));
}

export async function POST(request: Request) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  return respond(async () => ({ department: await saveDepartment(a, await readJson(request)) }));
}

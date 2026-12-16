import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { importPeople, listPeople, savePerson, type PersonInput } from '@/lib/services/people';

export async function GET(request: Request) {
  const a = await requireActor();
  if (isResponse(a)) return a;
  const q = new URL(request.url).searchParams;
  return respond(async () => ({ people: await listPeople(a, { search: q.get('search') ?? undefined, department: q.get('department') ?? undefined, role: q.get('role') ?? undefined, status: q.get('status') ?? undefined }) }));
}

/** Admin only (checked in the service). Body is one person, or { import: "csv text" } for a pasted list. */
export async function POST(request: Request) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  return respond(async () => {
    const body = await readJson<PersonInput & { import?: string }>(request);
    return typeof body.import === 'string' ? await importPeople(a, body.import) : { person: await savePerson(a, body) };
  });
}

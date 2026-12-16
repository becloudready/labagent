import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { listStudents, saveStudent } from '@/lib/students';
import { publicOrigin } from '@/lib/public-url';

export async function GET() {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  return respond(async () => ({ students: await listStudents(a) }));
}

// With send_email: true the password is also emailed to the student (lib/email.ts).
// Adds a student, or sets a new password for an existing one. The response carries the password: it is shown once and never stored in plain text.
export async function POST(request: Request) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  return respond(async () => saveStudent(a, await readJson(request), publicOrigin(request)));
}

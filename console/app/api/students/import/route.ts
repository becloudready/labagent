import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { importStudents } from '@/lib/students';
import { publicOrigin } from '@/lib/public-url';

// The browser reads the file and sends it in chunks of up to 50 students. The response carries each new password, once.
export async function POST(request: Request) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  return respond(async () => {
    const { students, reset, email } = await readJson<{ students?: unknown; reset?: unknown; email?: unknown }>(request);
    return importStudents(a, students, { reset: reset === true, email: email === true, origin: publicOrigin(request) });
  });
}

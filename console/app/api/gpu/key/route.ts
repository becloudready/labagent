import { requireActor, isResponse, respond, readJson } from '@/lib/api';
import { setGpuKey } from '@/lib/services/gpu-key';

/** Admins only: which SSH key GPU launches use. Send {"keyId": ""} to fall back to GPU_SSH_KEY_ID. */
export async function PUT(request: Request) {
  const a = await requireActor(['admin']);
  if (isResponse(a)) return a;
  return respond(async () => ({ key: await setGpuKey(a, (await readJson<{ keyId?: string }>(request)).keyId) }));
}

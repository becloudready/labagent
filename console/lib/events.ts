import { execute } from '@/lib/db';
import { generateId, nowIso } from '@/lib/utils';

export interface Actor { id: string; email?: string | null }
export const SYSTEM: Actor = { id: 'system', email: null };

// Keys that must never reach the audit log, in any nesting.
const SECRET_KEY = /pass(word)?|secret|token|ciphertext|private|credential|api[_-]?key/i;

export function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => [k, SECRET_KEY.test(k) ? '[removed]' : scrub(v)]));
  }
  return value;
}

/** Append one audit event. Details are scrubbed, so a careless caller cannot leak a secret into the log. */
export async function recordEvent(actor: Actor, action: string, entityType: string, entityId: string | null, details: Record<string, unknown> = {}): Promise<string> {
  const id = generateId();
  await execute(
    'INSERT INTO events (id, actor_id, actor_email, action, entity_type, entity_id, details, created_at) VALUES (?,?,?,?,?,?,?,?)',
    [id, actor.id, actor.email ?? null, action, entityType, entityId, JSON.stringify(scrub(details)), nowIso()],
  );
  return id;
}

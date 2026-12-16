import { queryFirst } from '@/lib/db';
import { decryptSecret } from '@/lib/crypto';
import { recordEvent } from '@/lib/events';
import { canRevealCredential, type Actor } from '@/lib/permissions';
import type { Credential, Instance } from '@/lib/types';

export class Forbidden extends Error {}
export class NotFound extends Error {}

/**
 * Decrypt one credential for someone allowed to see it. Every attempt is logged; the password itself never is.
 * The row id goes in the event as `login_id`, not `credential`: the event log scrubs any key with that word in it, and the slot table
 * reads this id to know whether a learner ever opened their login (an id is not a secret, the ciphertext is).
 */
export async function revealCredential(actor: Actor, credentialId: string, decrypt: (c: string) => Promise<string> = decryptSecret): Promise<string> {
  const cred = await queryFirst<Credential>('SELECT * FROM credentials WHERE id = ?', [credentialId]);
  const inst = cred ? await queryFirst<Instance>('SELECT * FROM instances WHERE id = ?', [cred.instance_id]) : null;
  if (!cred || !inst) throw new NotFound('credential not found');
  const who = { id: actor.id, email: actor.email };
  if (!(await canRevealCredential(actor, cred, inst))) {
    await recordEvent(who, 'credential.reveal.denied', 'instance', inst.id, { learner: cred.learner_label });
    throw new NotFound('credential not found');       // same answer as a missing one: do not confirm it exists
  }
  const plain = await decrypt(cred.ciphertext);
  await recordEvent(who, 'credential.reveal', 'instance', inst.id, { learner: cred.learner_label, login_id: cred.id });
  return plain;
}

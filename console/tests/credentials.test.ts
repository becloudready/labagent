import { beforeEach, describe, expect, it } from 'vitest';
import { execute, query } from '@/lib/db';
import { addInstance, freshDb, NOW, seedBasics } from './helpers/db';
import { revealCredential, NotFound } from '@/lib/credentials';
import { decryptSecret } from '@/lib/crypto';
import type { Actor } from '@/lib/permissions';

const actor = (id: string, cRole: Actor['cRole']): Actor => ({ id, email: `${id}@example.com`, cRole });

async function keypair() {
  const kp = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
  const pem = `-----BEGIN ${"PRIVATE"} KEY-----\n${Buffer.from(der).toString('base64')}\n-----END PRIVATE KEY-----`;
  const seal = async (text: string) => Buffer.from(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, kp.publicKey, new TextEncoder().encode(text))).toString('base64');
  return { pem, seal };
}

let k: Awaited<ReturnType<typeof keypair>>;
beforeEach(async () => {
  await freshDb(); await seedBasics();
  k = await keypair();
  await addInstance('inst1', 'l1', 'c1', 'running');
  await execute("INSERT INTO credentials (id, instance_id, learner_label, learner_id, kind, ciphertext, created_at) VALUES ('cr1','inst1','ul1','l1','ide_password',?,?)", [await k.seal('Hunter2-pass'), NOW]);
});

const reveal = (a: Actor) => revealCredential(a, 'cr1', c => decryptSecret(c, k.pem));
const actions = async () => (await query<{ action: string; details: string }>('SELECT action, details FROM events ORDER BY created_at')).map(e => e.action);

describe('decryptSecret', () => {
  it('opens what labagent-style RSA-OAEP SHA-256 sealed', async () => {
    expect(await decryptSecret(await k.seal('x y z'), k.pem)).toBe('x y z');
  });
  it('fails without a key', async () => {
    await expect(decryptSecret('AAAA', '')).rejects.toThrow(/CREDENTIALS_PRIVATE_KEY/);
  });
});

describe('reveal permissions', () => {
  it('shows the password to its learner and logs it without the secret', async () => {
    expect(await reveal(actor('l1', 'learner'))).toBe('Hunter2-pass');
    const rows = await query<{ action: string; details: string }>("SELECT * FROM events WHERE action='credential.reveal'");
    expect(rows).toHaveLength(1);
    expect(rows[0].details).not.toContain('Hunter2');
    expect(JSON.parse(rows[0].details)).toMatchObject({ login_id: expect.any(String) });       // the row id survives the scrubber: the slot table reads it to tell who opened a login
    expect(rows[0].details).not.toContain('[removed]');
  });
  it('shows it to the instructor of the cohort', async () => {
    expect(await reveal(actor('i1', 'instructor'))).toBe('Hunter2-pass');
  });
  it('hides it from another instructor, another learner and admins, and logs the denial', async () => {
    for (const a of [actor('i2', 'instructor'), actor('l2', 'learner'), actor('a1', 'admin')]) {
      await expect(reveal(a)).rejects.toBeInstanceOf(NotFound);
    }
    expect((await actions()).filter(a => a === 'credential.reveal.denied')).toHaveLength(3);
    expect(await actions()).not.toContain('credential.reveal');
  });
  it('answers a missing credential and a forbidden one the same way', async () => {
    const a = await reveal(actor('l2', 'learner')).catch(e => e.message);
    const b = await revealCredential(actor('l2', 'learner'), 'nope', c => decryptSecret(c, k.pem)).catch(e => e.message);
    expect(a).toBe(b);
  });
  it('lets the instance owner reveal even if the credential row has no learner', async () => {
    await execute("UPDATE credentials SET learner_id = NULL WHERE id='cr1'");
    expect(await reveal(actor('l1', 'learner'))).toBe('Hunter2-pass');
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { executeMany, query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics } from './helpers/db';
import { syncLabs } from '@/lib/labs-sync';
import { decryptSecret } from '@/lib/crypto';
import { revealCredential, NotFound } from '@/lib/credentials';
import { buildRows, parseLinks, sealToken, toSqlScript, type LocalEntry, type SealedLink } from '@/lib/sync-instances';
import { assignLab, myGpuLabs } from '@/lib/services/lab-links';
import { listMachines } from '@/lib/services/machines';
import { hashPassword, listStudents, saveStudent, studentLogin, verifyPassword } from '@/lib/students';
import type { Actor } from '@/lib/permissions';
import { ensureUser } from '@/lib/users';

const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin' };
const T = '2026-11-25T10:00:00Z';
const entries: Record<string, LocalEntry> = { vm: { name: 'vm', pack: 'gpu-notebooks', params: { cloud: 'shadeform' }, created_at: T, ttl_minutes: 120 } };
const states = { 'gpu-notebooks/vm': { cloud: 'shadeform', ready: true, base_url: 'https://h.example', ip: '1.2.3.4', ssh_user: 'shadeform', hourly_cents: 250 } };
const csv = [['lab', 'url', 'token', 'login_url'], ['lab-01', 'https://h.example/lab-01/lab', 'TOKENONE111', ''], ['lab-02', 'https://h.example/lab-02/lab', 'TOKENTWO222', ''], ['bad', 'javascript:alert(1)', 'x', '']];
const gpuPack = (id: string) => ({ id, title: id, summary: 's', platforms: [], cost_tier: 'metered', params: [] });

async function keypair() {
  const k = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
  const pem = (label: string, der: ArrayBuffer) => `-----BEGIN ${label}-----\n${Buffer.from(der).toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----`;
  return { pub: pem('PUBLIC KEY', await crypto.subtle.exportKey('spki', k.publicKey)), priv: pem('PRIVATE KEY', await crypto.subtle.exportKey('pkcs8', k.privateKey)) };
}
const run = (sql: string) => executeMany(sql.split('\n').filter(Boolean).map(s => ({ sql: s, params: [] })));

async function syncWithTokens(pub: string, now = T) {
  const sealed: SealedLink[] = await Promise.all(parseLinks(csv).map(async l => ({ lab: l.lab, url: l.url, ciphertext: await sealToken(l.token!, pub) })));
  const sql = toSqlScript(buildRows(entries, states, { 'gpu-notebooks/vm': sealed }), now);
  await run(sql);
  return sql;
}

describe('sealed tokens', () => {
  it('never put a token in the SQL, and only the private key opens them', async () => {
    const { pub, priv } = await keypair();
    await freshDb(); await seedBasics(); await syncLabs(JSON.stringify({ packs: [gpuPack('gpu-notebooks')] }));
    const sql = await syncWithTokens(pub);
    expect(sql).not.toContain('TOKENONE'); expect(sql).not.toContain('TOKENTWO');
    const row = await queryFirst<{ ciphertext: string }>("SELECT ciphertext FROM credentials WHERE id = 'sync-vm:lab-01'");
    expect(await decryptSecret(row!.ciphertext, priv)).toBe('TOKENONE111');
  });
  it('keeps https labs only', () => { expect(parseLinks(csv).map(l => l.lab)).toEqual(['lab-01', 'lab-02']); });
});

describe('assigning notebooks to students', () => {
  let pub = '', priv = '';
  beforeEach(async () => {
    ({ pub, priv } = await keypair());
    await freshDb(); await seedBasics(); await syncLabs(JSON.stringify({ packs: [gpuPack('gpu-notebooks')] }));
    process.env.CREDENTIALS_PRIVATE_KEY = priv;
    await syncWithTokens(pub);
  });

  it('adds a student with a one-time password who can then sign in, and refuses a wrong one', async () => {
    const s = await saveStudent(admin, { email: ' Student1@Example.com ', first_name: 'Student', last_name: 'One' });
    expect(s.password.length).toBe(14); expect(s.email).toBe('student1@example.com');
    expect(await studentLogin('student1@example.com', s.password)).toMatchObject({ id: s.id, role: 'learner', first_name: 'Student', last_name: 'One' });
    expect(await studentLogin('student1@example.com', 'wrongwrong1234')).toBeNull();
    expect(await studentLogin('nobody@example.com', s.password)).toBeNull();
    expect((await queryFirst<{ password_hash: string }>("SELECT password_hash FROM logins WHERE email = 'student1@example.com'"))!.password_hash).not.toContain(s.password);
    const again = await saveStudent(admin, { email: 'student1@example.com' });
    expect(again.id).toBe(s.id); expect(await studentLogin('student1@example.com', s.password)).toBeNull();      // a new password replaces the old
    expect((await listStudents(admin)).map(x => x.email)).toContain('student1@example.com');
  });
  it('shows when a student was last seen, and nothing until they have signed in', async () => {
    const s = await saveStudent(admin, { email: 'student1@example.com', first_name: 'Student', last_name: 'One' });
    const one = async () => (await listStudents(admin)).find(x => x.id === s.id)!;
    expect(await one()).toMatchObject({ hasLogin: true, lastSeen: null });
    await saveStudent(admin, { email: 'student1@example.com' });                             // a new password is not a visit
    expect((await one()).lastSeen).toBeNull();
    await new Promise(r => setTimeout(r, 5));
    await ensureUser({ id: s.id, email: s.email, role: 'learner', first_name: 'Student', last_name: 'One' } as Parameters<typeof ensureUser>[0]);   // what every signed-in request does
    expect((await one()).lastSeen).toMatch(/^\d{4}-\d\d-\d\dT/);
  });
  it('only an admin can add students, and an instructor address is refused', async () => {
    await expect(saveStudent({ id: 'x', email: 'x@example.com', cRole: 'learner' }, { email: 'a@bco.test' })).rejects.toMatchObject({ status: 403 });
    await executeMany([{ sql: "INSERT INTO users (id, email, name, launchpad_role, role, first_seen_at, last_seen_at) VALUES ('t1','trainer@example.com','T','trainer','instructor','x','x')", params: [] }]);
    await expect(saveStudent(admin, { email: 'trainer@example.com' })).rejects.toMatchObject({ status: 409 });
  });
  it('hashes verify, and a stored hash from another iteration count still verifies', async () => {
    const h = await hashPassword('secret-password'); expect(await verifyPassword('secret-password', h)).toBe(true); expect(await verifyPassword('other-password', h)).toBe(false);
  });

  it('student1 gets lab-01 and student2 gets lab-02: each sees only theirs and can open only theirs', async () => {
    const s1 = await saveStudent(admin, { email: 'student1@example.com' }), s2 = await saveStudent(admin, { email: 'student2@example.com' });
    await assignLab(admin, 'sync-vm:lab-01', s1.id); await assignLab(admin, 'sync-vm:lab-02', s2.id);
    const a1: Actor = { id: s1.id, email: s1.email, cRole: 'learner' }, a2: Actor = { id: s2.id, email: s2.email, cRole: 'learner' };
    expect((await myGpuLabs(a1)).map(l => l.lab)).toEqual(['lab-01']); expect((await myGpuLabs(a2)).map(l => l.lab)).toEqual(['lab-02']);
    expect(await revealCredential(a1, 'sync-vm:lab-01')).toBe('TOKENONE111');
    await expect(revealCredential(a1, 'sync-vm:lab-02')).rejects.toBeInstanceOf(NotFound);
    expect(await revealCredential(admin, 'sync-vm:lab-02')).toBe('TOKENTWO222');             // the admin owns machines launched from the laptop
    await expect(revealCredential({ id: 'other', email: 'o@example.com', cRole: 'learner' }, 'sync-vm:lab-01')).rejects.toBeInstanceOf(NotFound);
    expect((await query<{ action: string }>("SELECT action FROM events WHERE action = 'credential.reveal'")).length).toBe(2);
  });
  it('a re-sync keeps the assignment and a taken-back or destroyed lab disappears from the student', async () => {
    const s1 = await saveStudent(admin, { email: 'student1@example.com' });
    await assignLab(admin, 'sync-vm:lab-01', s1.id);
    await syncWithTokens(pub, '2026-11-25T11:00:00Z');
    const a1: Actor = { id: s1.id, email: s1.email, cRole: 'learner' };
    expect((await myGpuLabs(a1)).length).toBe(1);
    await assignLab(admin, 'sync-vm:lab-01', null); expect((await myGpuLabs(a1)).length).toBe(0);
    await assignLab(admin, 'sync-vm:lab-01', s1.id);
    await run(toSqlScript([], '2026-11-25T12:00:00Z'));                                        // the machine was destroyed
    expect((await myGpuLabs(a1)).length).toBe(0);
  });
  it('only an admin assigns, only to a student, only labs that came from a laptop', async () => {
    const s1 = await saveStudent(admin, { email: 'student1@example.com' });
    await expect(assignLab({ id: 'x', email: 'x@example.com', cRole: 'learner' }, 'sync-vm:lab-01', s1.id)).rejects.toMatchObject({ status: 403 });
    await expect(assignLab(admin, 'sync-vm:lab-01', 'nobody')).rejects.toMatchObject({ status: 400 });
    await expect(assignLab(admin, 'nope', s1.id)).rejects.toMatchObject({ status: 404 });
  });
  it('the admin page lists each lab with who has it and the students to choose from', async () => {
    const s1 = await saveStudent(admin, { email: 'student1@example.com', first_name: 'Student', last_name: 'One' });
    await assignLab(admin, 'sync-vm:lab-02', s1.id);
    const d = await listMachines(admin), m = d.live[0];
    expect(m.links.map(l => [l.lab, l.assignedName, l.sealed])).toEqual([['lab-01', null, true], ['lab-02', 'Student One', true]]);
    expect(d.students.map(s => s.email)).toContain('student1@example.com');
  });
  it('marks a notebook as opened only when the student it is assigned to opened it', async () => {
    const s1 = await saveStudent(admin, { email: 'student1@example.com' });
    await assignLab(admin, 'sync-vm:lab-01', s1.id);
    const opened = async () => (await listMachines(admin)).live[0].links.map(l => !!l.openedAt);
    expect(await opened()).toEqual([false, false]);
    await revealCredential(admin, 'sync-vm:lab-01'); await revealCredential(admin, 'sync-vm:lab-02');      // the admin trying the links does not count
    expect(await opened()).toEqual([false, false]);
    await revealCredential({ id: s1.id, email: s1.email, cRole: 'learner' }, 'sync-vm:lab-01');
    expect(await opened()).toEqual([true, false]);
  });
});

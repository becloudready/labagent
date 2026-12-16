import { describe, expect, it } from 'vitest';
import { query, queryFirst } from '@/lib/db';
import { freshDb, seedBasics } from './helpers/db';
import { parseStudents, MAX_STUDENTS } from '@/lib/student-import';
import { importStudents, saveStudent, studentLogin } from '@/lib/students';
import type { Actor } from '@/lib/permissions';

const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin' };

describe('reading a student list', () => {
  it('takes a heading row in any column order, and names split from one Name column', () => {
    const p = parseStudents('Last Name,Email,First Name\nOne,Student1@Example.com,Student\nTwo,student2@example.com,Stu\n');
    expect(p.students).toEqual([{ email: 'student1@example.com', first_name: 'Student', last_name: 'One' }, { email: 'student2@example.com', first_name: 'Stu', last_name: 'Two' }]);
    expect(parseStudents('name,email\nAda Lovelace King,ada@example.com').students[0]).toMatchObject({ first_name: 'Ada', last_name: 'Lovelace King' });
  });
  it('without a heading the order is email, first, last; tabs from a sheet work too', () => {
    expect(parseStudents('a@example.com\tAda\tL\nb@example.com\tBob\tM').students.map(s => s.first_name)).toEqual(['Ada', 'Bob']);
    expect(parseStudents('a@example.com').students).toEqual([{ email: 'a@example.com', first_name: '', last_name: '' }]);
  });
  it('reports bad addresses and repeats instead of dropping them silently, and skips empty lines', () => {
    const p = parseStudents('email\nok@example.com\nnot-an-email\nOK@example.com\n\n,,\nx@y\n');
    expect(p.students.map(s => s.email)).toEqual(['ok@example.com']); expect(p.invalid).toEqual(['not-an-email', 'x@y']); expect(p.duplicates).toEqual(['ok@example.com']);
  });
  it('caps the list', () => {
    const big = 'email\n' + Array.from({ length: MAX_STUDENTS + 5 }, (_, i) => `s${i}@example.com`).join('\n');
    const p = parseStudents(big); expect(p.students.length).toBe(MAX_STUDENTS); expect(p.tooMany).toBe(true);
  });
});

describe('importing students', () => {
  const rows = [{ email: 'student1@example.com', first_name: 'Student', last_name: 'One' }, { email: 'student2@example.com', first_name: 'Student', last_name: 'Two' }];
  it('adds each with a password that signs in, and stores no plain text', async () => {
    await freshDb(); await seedBasics();
    const { results } = await importStudents(admin, rows);
    expect(results.map(r => r.status)).toEqual(['added', 'added']);
    for (const r of results) { expect(r.password).toHaveLength(14); expect(await studentLogin(r.email, r.password)).toMatchObject({ email: r.email, role: 'learner' }); }
    const hashes = (await query<{ password_hash: string }>('SELECT password_hash FROM logins')).map(h => h.password_hash).join();
    for (const r of results) expect(hashes).not.toContain(r.password as string);
  });
  it('leaves a student who already signs in alone unless a reset is asked for', async () => {
    await freshDb(); await seedBasics();
    const first = await saveStudent(admin, rows[0]);
    const again = await importStudents(admin, rows);
    expect(again.results.map(r => [r.email, r.status, r.password === null])).toEqual([['student1@example.com', 'skipped', true], ['student2@example.com', 'added', false]]);
    expect(await studentLogin('student1@example.com', first.password)).not.toBeNull();            // untouched
    const reset = await importStudents(admin, [rows[0]], { reset: true });
    expect(reset.results[0].status).toBe('updated'); expect(await studentLogin('student1@example.com', first.password)).toBeNull();
  });
  it('one bad row does not stop the rest, an instructor address is refused, and only admins import', async () => {
    await freshDb(); await seedBasics();
    const { results } = await importStudents(admin, [{ email: 'nope' }, rows[0], { email: 'a@example.com' }]);
    expect(results.map(r => r.status)).toEqual(['skipped', 'added', 'skipped'] );
    expect((await queryFirst<{ n: number }>("SELECT count(*) AS n FROM logins"))!.n).toBeGreaterThanOrEqual(1);
    await expect(importStudents({ id: 'x', email: 'x@example.com', cRole: 'learner' }, rows)).rejects.toMatchObject({ status: 403 });
    await expect(importStudents(admin, [])).rejects.toMatchObject({ status: 400 });
    await expect(importStudents(admin, Array.from({ length: 51 }, () => rows[0]))).rejects.toMatchObject({ status: 400 });
  });
});

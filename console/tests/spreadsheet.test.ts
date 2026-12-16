import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { query } from '@/lib/db';
import { freshDb, seedBasics } from './helpers/db';
import { parseTable, toCsv } from '@/lib/csv';
import { parseEmails } from '@/lib/emails';
import { readTableFile } from '@/lib/spreadsheet';
import { importPeople, listDepartments, listPeople, MAX_IMPORT } from '@/lib/services/people';
import { addLearners } from '@/lib/services/roster';
import { createCohort } from '@/lib/services/cohorts';
import type { Actor } from '@/lib/permissions';

const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin', lpRole: 'super_admin' };
const fixture = (name: string) => new File([readFileSync(join(__dirname, 'fixtures', name))], name);

describe('tables from Excel and CSV', () => {
  it('reads commas, semicolons and tabs, with quotes holding the delimiter, a quote and a line break', () => {
    expect(parseTable('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseTable('a;b\r\n1;2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseTable('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);                    // cells pasted out of Excel
    expect(parseTable('﻿name,note\n"Wong, Jr","say ""hi""\nthere"\n,,\n')).toEqual([['name', 'note'], ['Wong, Jr', 'say "hi"\nthere']]);
    expect(parseTable('')).toEqual([]);
  });
  it('writes back what it reads', () => {
    const rows = [['a,b', 'c"d', 'e'], ['', '1', 'two\nlines']];
    expect(parseTable(toCsv(rows))).toEqual(rows);
  });
  it('stops at the row limit instead of reading a huge file', () => {
    expect(parseTable('x\n'.repeat(100), 10)).toHaveLength(10);
  });
});

describe('reading a file', () => {
  it('takes the first sheet of an .xlsx and finds the emails in any column, once each', async () => {
    const text = await readTableFile(fixture('learners.xlsx'));
    expect(text.split('\n')[0]).toBe('Name,Email,Phone');
    expect(parseEmails(text)).toEqual({ emails: ['ada.lovelace@example.com', 'grace@example.com', 'alan@example.com'], invalid: [] });   // the second sheet is ignored
  });
  it('reads a CSV or text file as it is, and refuses an old .xls and a binary file', async () => {
    expect(await readTableFile(new File(['a@x.test\nb@x.test'], 'l.csv'))).toBe('a@x.test\nb@x.test');
    await expect(readTableFile(new File(['x'], 'old.xls'))).rejects.toThrow(/Save As/);
    await expect(readTableFile(new File([new Uint8Array([80, 75, 0, 0])], 'weird.bin'))).rejects.toThrow(/not a CSV/);
    await expect(readTableFile(new File(['not a zip'], 'broken.xlsx'))).rejects.toThrow(/Could not read/);
  });
});

describe('importing people from a sheet', () => {
  beforeEach(async () => { await freshDb(); await seedBasics(); });

  it('maps columns by their headings, whatever the order or spelling, and skips the bad row', async () => {
    const r = await importPeople(admin, await readTableFile(fixture('people.xlsx')));
    expect(r).toEqual({ saved: 2, skipped: ['not-an-email'] });
    const people = await listPeople(admin);
    expect(people.find(p => p.email === 'ruth.okafor@example.com')).toMatchObject({ first_name: 'Ruth', last_name: 'Okafor, Jr', department_name: 'Fixture Platform', manager_email: 'boss.fixture@example.com', job_title: 'Engineer', employee_id: '1001' });
    expect(people.find(p => p.email === 'sam.petrov@example.com')).toMatchObject({ first_name: 'Sam', last_name: 'Petrov', department_name: 'Fixture Support', employee_id: '1002' });
    expect((await listDepartments(admin)).map(d => d.name)).toEqual(['Fixture Platform', 'Fixture Support']);
  });
  it('still reads a list with no header row, a pasted tab-separated block and a heading-only first row', async () => {
    expect(await importPeople(admin, 'a@x.test, Ann, Lee, Ops, , Analyst\nb@x.test, Bob')).toEqual({ saved: 2, skipped: [] });
    expect(await importPeople(admin, 'c@x.test\tCy\tRay\tOps')).toEqual({ saved: 1, skipped: [] });
    expect(await importPeople(admin, 'First Name,Last Name\nzed,z')).toEqual({ saved: 0, skipped: ['zed'] });         // headings but no Email column: read by position, the first row is dropped
    expect((await listPeople(admin)).map(p => p.email).sort()).toEqual(['a@x.test', 'b@x.test', 'c@x.test']);
  });
  it('refuses a file with more people than one import takes', async () => {
    const big = Array.from({ length: MAX_IMPORT + 1 }, (_, i) => `p${i}@x.test`).join('\n');
    await expect(importPeople(admin, big)).rejects.toThrow(/up to 500/);
    expect(await listPeople(admin)).toHaveLength(0);
  });
});

describe('adding learners to a class from a sheet', () => {
  beforeEach(async () => { await freshDb(); await seedBasics(); });
  it('enrols the emails of an .xlsx class list', async () => {
    const c = await createCohort({ id: 'i1', email: 'i@example.com', cRole: 'instructor' }, { name: 'Fall', lab: 'rag-ide', platform: 'local', startsAt: '2026-10-20T00:00:00Z', endsAt: '2026-10-30T00:00:00Z', budgetDollars: 10, maxHours: 4, learners: '' });
    const { emails } = parseEmails(await readTableFile(fixture('learners.xlsx')));
    const r = await addLearners({ id: 'i1', email: 'i@example.com', cRole: 'instructor' }, c.id, emails.join('\n'), { now: () => Date.parse('2026-10-24T00:00:00Z') });
    expect(r.added).toEqual(['ada.lovelace@example.com', 'grace@example.com', 'alan@example.com']);
    expect(await query('SELECT id FROM enrollments WHERE cohort_id = ?', [c.id])).toHaveLength(3);
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { execute, query } from '@/lib/db';
import { freshDb, NOW, seedBasics } from './helpers/db';
import { importPeople, listDepartments, listPeople, saveDepartment, savePerson, teamOf } from '@/lib/services/people';
import { createCohort } from '@/lib/services/cohorts';
import type { Actor } from '@/lib/permissions';

const admin: Actor = { id: 'a1', email: 'a@example.com', cRole: 'admin', lpRole: 'super_admin' };
const trainer: Actor = { id: 'i1', email: 'i@example.com', cRole: 'instructor', lpRole: 'trainer' };
const manager: Actor = { id: 'm1', email: 'mgr@example.com', cRole: 'learner', lpRole: 'manager' };
const learner: Actor = { id: 'l1', email: 'l@example.com', cRole: 'learner', lpRole: 'learner' };

beforeEach(async () => { await freshDb(); await seedBasics(); });

describe('departments', () => {
  it('lets an admin add one and rejects a duplicate name in any case', async () => {
    await saveDepartment(admin, { name: 'Engineering' });
    await expect(saveDepartment(admin, { name: 'engineering' })).rejects.toThrow(/already exists/);
    expect((await listDepartments(admin)).map(d => d.name)).toEqual(['Engineering']);
  });
  it('is admin only to change, hidden from learners', async () => {
    await expect(saveDepartment(trainer, { name: 'X' })).rejects.toThrow(/Only admins/);
    await expect(listDepartments(learner)).rejects.toThrow();
  });
});

describe('people', () => {
  it('saves a person before they have signed in, then shows their role once they have', async () => {
    const d = await saveDepartment(admin, { name: 'Data' });
    await savePerson(admin, { email: 'L@Example.com', firstName: 'Lee', departmentId: d.id });
    const before = (await listPeople(admin)).find(p => p.email === 'l@example.com')!;
    expect(before.department_name).toBe('Data');
    expect(before.role).toBe('learner');                         // seedBasics created the user row l1
    await savePerson(admin, { email: 'new@example.com', firstName: 'New' });
    expect((await listPeople(admin)).find(p => p.email === 'new@example.com')!.role).toBeNull();
  });
  it('rejects bad email, self-management and reporting loops', async () => {
    await expect(savePerson(admin, { email: 'nope', firstName: 'x' })).rejects.toThrow(/valid email/);
    await expect(savePerson(admin, { email: 'a@x.test', firstName: 'A', managerEmail: 'a@x.test' })).rejects.toThrow(/themselves/);
    await savePerson(admin, { email: 'a@x.test', firstName: 'A' });
    await savePerson(admin, { email: 'b@x.test', firstName: 'B', managerEmail: 'a@x.test' });
    await expect(savePerson(admin, { email: 'a@x.test', firstName: 'A', managerEmail: 'b@x.test' })).rejects.toThrow(/loop/);
  });
  it('only admins write', async () => {
    await expect(savePerson(manager, { email: 'x@x.test', firstName: 'X' })).rejects.toThrow(/Only admins/);
  });
  it('a manager sees only their own reports, an instructor their learners, a learner nothing', async () => {
    await savePerson(admin, { email: 'r1@x.test', firstName: 'R1', managerEmail: 'mgr@example.com' });
    await savePerson(admin, { email: 'r2@x.test', firstName: 'R2', managerEmail: 'other@example.com' });
    await savePerson(admin, { email: 'c1@x.test', firstName: 'C1' });
    expect((await teamOf(manager)).map(p => p.email)).toEqual(['r1@x.test']);
    expect((await listPeople(manager)).map(p => p.email)).toEqual(['r1@x.test']);
    expect(await listPeople(trainer)).toEqual([]);
    await execute("INSERT INTO enrollments (id,cohort_id,learner_email,created_at) VALUES ('e1','c1','c1@x.test',?)", [NOW]);
    expect((await listPeople(trainer)).map(p => p.email)).toEqual(['c1@x.test']);
    await expect(listPeople(learner)).rejects.toThrow();
    await expect(teamOf(learner)).rejects.toThrow();
  });
  it('counts live labs for a signed-in person', async () => {
    await savePerson(admin, { email: 'l@example.com', firstName: 'Lee' });
    await execute("INSERT INTO instances (id,owner_id,lab_slug,labagent_name,platform,status,created_at,updated_at) VALUES ('x1','l1','rag-ide','n1','local','running',?,?)", [NOW, NOW]);
    await execute("INSERT INTO instances (id,owner_id,lab_slug,labagent_name,platform,status,created_at,updated_at) VALUES ('x2','l1','rag-ide','n2','local','destroyed',?,?)", [NOW, NOW]);
    expect((await listPeople(admin, { search: 'lee' }))[0].live_labs).toBe(1);
  });
  it('imports a pasted list, creating departments and skipping bad lines', async () => {
    const r = await importPeople(admin, 'email,first,last,dept,manager,title\nann@x.test,Ann,Lee,Ops,,Analyst\nbad line\nbob@x.test,Bob,,Ops,ann@x.test,');
    expect(r.saved).toBe(2);
    expect(r.skipped).toEqual(['bad line']);
    expect((await listDepartments(admin)).map(d => [d.name, d.people])).toEqual([['Ops', 2]]);
  });
});

describe('class sections', () => {
  it('can be tied to a department and rejects an unknown one', async () => {
    const d = await saveDepartment(admin, { name: 'Risk' });
    const base = { name: 'Nov', lab: 'rag-ide', platform: 'local', startsAt: '2026-11-01T00:00:00Z', endsAt: '2026-11-30T00:00:00Z', budgetDollars: 0, maxHours: 4, learners: '' };
    const c = await createCohort(trainer, { ...base, departmentId: d.id, description: 'Risk team' });
    expect(c.department_id).toBe(d.id);
    await expect(createCohort(trainer, { ...base, name: 'Dec', departmentId: 'nope' })).rejects.toThrow(/department/);
    expect((await query('SELECT id FROM cohorts')).length).toBe(2);
  });
});

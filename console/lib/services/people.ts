// Directory: departments and people (who they are, where they work, who they report to). Ported from the Launchpad LMS users and departments.
// Admins write. Managers read their own team. The sign-in cookie, not this table, decides what anyone may do.
import { execute, query, queryFirst } from '@/lib/db';
import { recordEvent } from '@/lib/events';
import { canSeeDirectory, type Actor } from '@/lib/permissions';
import { generateId, nowIso } from '@/lib/utils';
import { EMAIL } from '@/lib/emails';
import { parseTable } from '@/lib/csv';
import { notFound, ServiceError } from './errors';


export interface Department { id: string; name: string; description: string | null; head_email: string | null; created_at: string; people: number }
export interface Person {
  email: string; first_name: string; last_name: string; department_id: string | null; department_name: string | null;
  manager_email: string | null; job_title: string | null; employee_id: string | null; status: 'active' | 'inactive';
  role: string | null;          // Launchpad role from the last sign-in, null until the person has signed in
  user_id: string | null; live_labs: number;
}

const adminOnly = (a: Actor) => { if (a.cRole !== 'admin') throw new ServiceError('Only admins can change the directory.', 403); };

export async function listDepartments(actor: Actor): Promise<Department[]> {
  if (!canSeeDirectory(actor)) throw notFound();
  return query<Department>(
    `SELECT d.*, (SELECT COUNT(*) FROM people p WHERE p.department_id = d.id AND p.status = 'active') AS people FROM departments d ORDER BY d.name`);
}

export async function saveDepartment(actor: Actor, input: { id?: string; name: string; description?: string; headEmail?: string }): Promise<Department> {
  adminOnly(actor);
  const name = input.name?.trim();
  if (!name || name.length > 60) throw new ServiceError('Give the department a name of up to 60 characters.');
  const head = input.headEmail?.trim().toLowerCase() || null;
  if (head && !EMAIL.test(head)) throw new ServiceError('The head of department needs a valid email.');
  const dup = await queryFirst<{ id: string }>('SELECT id FROM departments WHERE lower(name) = lower(?)', [name]);
  if (dup && dup.id !== input.id) throw new ServiceError(`A department called ${name} already exists.`, 409);
  let id = input.id;
  if (id) {
    if (!(await queryFirst('SELECT id FROM departments WHERE id = ?', [id]))) throw notFound();
    await execute('UPDATE departments SET name = ?, description = ?, head_email = ? WHERE id = ?', [name, input.description?.trim() || null, head, id]);
  } else {
    id = generateId();
    await execute('INSERT INTO departments (id, name, description, head_email, created_at) VALUES (?,?,?,?,?)', [id, name, input.description?.trim() || null, head, nowIso()]);
  }
  await recordEvent(actor, input.id ? 'department.update' : 'department.create', 'department', id, { name });
  return (await listDepartments(actor)).find(d => d.id === id)!;
}

export interface PeopleFilter { search?: string; department?: string; role?: string; status?: string }

const SELECT = `SELECT p.email, p.first_name, p.last_name, p.department_id, d.name AS department_name, p.manager_email, p.job_title, p.employee_id, p.status,
    u.launchpad_role AS role, u.id AS user_id,
    (SELECT COUNT(*) FROM instances i WHERE i.owner_id = u.id AND i.status IN ('launching','running','idle')) AS live_labs
  FROM people p LEFT JOIN departments d ON d.id = p.department_id LEFT JOIN users u ON lower(u.email) = p.email`;

export async function listPeople(actor: Actor, f: PeopleFilter = {}): Promise<Person[]> {
  if (!canSeeDirectory(actor)) throw notFound();
  const where: string[] = [], params: unknown[] = [];
  if (actor.cRole !== 'admin') {      // everyone else: their own reports, plus (for instructors) learners enrolled in their cohorts
    where.push(`(p.manager_email = ? OR p.email IN (SELECT lower(e.learner_email) FROM enrollments e JOIN cohorts c ON c.id = e.cohort_id WHERE c.instructor_id = ?))`);
    params.push(actor.email.toLowerCase(), actor.id);
  }
  if (f.search) { const s = `%${f.search.toLowerCase()}%`; where.push("(lower(p.first_name || ' ' || p.last_name) LIKE ? OR p.email LIKE ? OR lower(COALESCE(p.employee_id,'')) LIKE ?)"); params.push(s, s, s); }
  if (f.department) { where.push('p.department_id = ?'); params.push(f.department); }
  if (f.role) { where.push('u.launchpad_role = ?'); params.push(f.role); }
  if (f.status) { where.push('p.status = ?'); params.push(f.status); }
  return query<Person>(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.first_name, p.last_name LIMIT 500`, params);
}

export async function teamOf(actor: Actor): Promise<Person[]> {
  if (!canSeeDirectory(actor)) throw notFound();
  return query<Person>(`${SELECT} WHERE p.manager_email = ? AND p.status = 'active' ORDER BY p.first_name, p.last_name`, [actor.email.toLowerCase()]);
}

export interface PersonInput {
  email: string; firstName: string; lastName?: string; departmentId?: string | null; managerEmail?: string | null;
  jobTitle?: string; employeeId?: string; status?: 'active' | 'inactive';
}

export async function savePerson(actor: Actor, input: PersonInput): Promise<Person> {
  adminOnly(actor);
  const email = input.email?.trim().toLowerCase();
  if (!email || !EMAIL.test(email)) throw new ServiceError('Enter a valid email.');
  const first = input.firstName?.trim();
  if (!first || first.length > 60) throw new ServiceError('Enter a first name of up to 60 characters.');
  const manager = input.managerEmail?.trim().toLowerCase() || null;
  if (manager) {
    if (!EMAIL.test(manager)) throw new ServiceError('The manager needs a valid email.');
    if (manager === email) throw new ServiceError('A person cannot report to themselves.');
    // walk up the chain so nobody ends up as their own boss
    for (let cur: string | null = manager, hops = 0; cur && hops < 50; hops++) {
      if (cur === email) throw new ServiceError('That would make a reporting loop.');
      cur = (await queryFirst<{ m: string | null }>('SELECT manager_email AS m FROM people WHERE email = ?', [cur]))?.m ?? null;
    }
  }
  const dept = input.departmentId || null;
  if (dept && !(await queryFirst('SELECT id FROM departments WHERE id = ?', [dept]))) throw new ServiceError('That department does not exist.');
  const status = input.status === 'inactive' ? 'inactive' : 'active', now = nowIso();
  await execute(
    `INSERT INTO people (email, first_name, last_name, department_id, manager_email, job_title, employee_id, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(email) DO UPDATE SET first_name=excluded.first_name, last_name=excluded.last_name, department_id=excluded.department_id, manager_email=excluded.manager_email,
       job_title=excluded.job_title, employee_id=excluded.employee_id, status=excluded.status, updated_at=excluded.updated_at`,
    [email, first, input.lastName?.trim() ?? '', dept, manager, input.jobTitle?.trim() || null, input.employeeId?.trim() || null, status, now, now]);
  await recordEvent(actor, 'person.save', 'person', email, { department: dept, manager, status });
  return (await listPeople(actor, { search: email })).find(p => p.email === email)!;
}

export const MAX_IMPORT = 500;

type Field = 'email' | 'first' | 'last' | 'dept' | 'manager' | 'title' | 'emp';
/** The order a list without a header row is read in. */
const POSITIONAL: Field[] = ['email', 'first', 'last', 'dept', 'manager', 'title', 'emp'];
const HEADER_NAMES: Record<string, Field> = {
  email: 'email', 'e-mail': 'email', 'e mail': 'email', 'email address': 'email', 'work email': 'email',
  first: 'first', 'first name': 'first', firstname: 'first', 'given name': 'first', forename: 'first',
  last: 'last', 'last name': 'last', lastname: 'last', surname: 'last', 'family name': 'last',
  dept: 'dept', department: 'dept', 'department name': 'dept',
  manager: 'manager', 'manager email': 'manager', 'reports to': 'manager', 'line manager': 'manager',
  title: 'title', 'job title': 'title', position: 'title',
  'employee id': 'emp', 'employee number': 'emp', 'employee no': 'emp', 'emp id': 'emp', id: 'emp',
};
const headerField = (h: string): Field | undefined => HEADER_NAMES[h.toLowerCase().replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim()];

/**
 * People from a pasted list, a CSV or a sheet turned into CSV. With a header row the columns can come in any order
 * (Email, First name, Last name, Department, Manager, Job title, Employee ID, and the usual other spellings); without one the order is
 * "email, first name, last name, department, manager email, job title". Unknown departments are created. Returns counts.
 */
export async function importPeople(actor: Actor, text: string): Promise<{ saved: number; skipped: string[] }> {
  adminOnly(actor);
  const rows = parseTable(typeof text === 'string' ? text : '', MAX_IMPORT + 2);
  let columns: (Field | undefined)[] = POSITIONAL;
  const [head] = rows;
  if (head && !head.some(c => c.includes('@'))) {                 // a first row with no email in it is a header, if it names at least one known column
    const named = head.map(headerField);
    if (named.some(Boolean)) { columns = named.some(f => f === 'email') ? named : POSITIONAL; rows.shift(); }
  }
  if (rows.length > MAX_IMPORT) throw new ServiceError(`Import up to ${MAX_IMPORT} people at a time. Split the file and import it in parts.`);
  const skipped: string[] = []; let saved = 0;
  for (const cells of rows) {
    const get = (f: Field) => { const i = columns.indexOf(f); return i >= 0 ? cells[i]?.trim() ?? '' : ''; };
    const email = get('email');
    if (!email.includes('@')) { if (email || cells[0]) skipped.push(email || cells[0]); continue; }
    try {
      let deptId: string | null = null;
      const dept = get('dept');
      if (dept) {
        const d = await queryFirst<{ id: string }>('SELECT id FROM departments WHERE lower(name) = lower(?)', [dept]);
        deptId = d?.id ?? (await saveDepartment(actor, { name: dept })).id;
      }
      await savePerson(actor, { email, firstName: get('first') || email.split('@')[0], lastName: get('last'), departmentId: deptId, managerEmail: get('manager') || null, jobTitle: get('title'), employeeId: get('emp') });
      saved++;
    } catch { skipped.push(email); }
  }
  return { saved, skipped };
}

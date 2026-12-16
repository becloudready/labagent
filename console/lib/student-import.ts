// Reads a student list (pasted cells, a CSV or an Excel sheet turned into CSV text) into rows. Pure: the browser and the server use the same one.
// With a heading row the columns can come in any order: Email, First name, Last name, or a single Name. Without one: email, first name, last name.
import { parseTable } from '@/lib/csv';

export const MAX_STUDENTS = 500;
export const CHUNK = 20;                       // students per request: each password is a deliberately slow hash
export interface StudentRow { email: string; first_name: string; last_name: string }
export interface ParsedStudents { students: StudentRow[]; invalid: string[]; duplicates: string[]; tooMany: boolean }

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const norm = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '');
type Field = 'email' | 'first' | 'last' | 'name';
const HEADS: Record<string, Field> = { email: 'email', emailaddress: 'email', mail: 'email', firstname: 'first', first: 'first', givenname: 'first', lastname: 'last', last: 'last', surname: 'last', familyname: 'last', name: 'name', fullname: 'name', student: 'name' };

export function parseStudents(text: string): ParsedStudents {
  const rows = parseTable(typeof text === 'string' ? text : '', MAX_STUDENTS + 2);
  let cols: (Field | undefined)[] = ['email', 'first', 'last'];
  const [head] = rows;
  if (head && !head.some(c => c.includes('@'))) {                  // a first row with no email in it is a heading
    const named = head.map(h => HEADS[norm(h)]);
    if (named.includes('email')) { cols = named; rows.shift(); }
    else if (named.some(Boolean)) rows.shift();                  // a heading without an email column: the order stays email, first, last
  }
  const seen = new Set<string>(), students: StudentRow[] = [], invalid: string[] = [], duplicates: string[] = [];
  for (const cells of rows) {
    const get = (f: Field) => { const i = cols.indexOf(f); return i >= 0 ? (cells[i] ?? '').trim() : ''; };
    const email = get('email').toLowerCase();
    if (!email && !cells.some(c => c)) continue;
    if (!EMAIL.test(email) || email.length > 120) { invalid.push(email || cells.find(Boolean) || ''); continue; }
    if (seen.has(email)) { duplicates.push(email); continue; }
    seen.add(email);
    let first = get('first'), last = get('last');
    const full = get('name');
    if (!first && !last && full) { const [f, ...rest] = full.split(/\s+/); first = f; last = rest.join(' '); }
    students.push({ email, first_name: first.slice(0, 60), last_name: last.slice(0, 60) });
  }
  return { students: students.slice(0, MAX_STUDENTS), invalid, duplicates, tooMany: students.length > MAX_STUDENTS };
}

export const SAMPLE_CSV = 'email,first name,last name\nstudent1@example.com,Student,One\nstudent2@example.com,Student,Two\n';

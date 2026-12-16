'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Upload, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Modal, ModalBody, ModalFooter } from '@/components/ui/modal';
import { TableFileInput } from '@/components/ui/table-file-input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';
import { toCsv } from '@/lib/csv';
import { CHUNK, MAX_STUDENTS, parseStudents, SAMPLE_CSV } from '@/lib/student-import';

interface Result { email: string; name: string; status: 'added' | 'updated' | 'skipped'; password: string | null; reason?: string; emailed?: boolean; email_error?: string }

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

/** Import many students from a CSV or Excel file or pasted cells. Sends them in small chunks, then shows each new password once, with a CSV to hand out. */
export function StudentsImport({ canEmail = false }: { canEmail?: boolean }) {
  const router = useRouter(), toast = useToast();
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [paste, setPaste] = useState(''), [reset, setReset] = useState(false), [choice, setMail] = useState<boolean | null>(null);
  const mail = choice ?? canEmail;       // follows canEmail until the box is touched
  const [done, setDone] = useState<{ results: Result[]; invalid: string[]; duplicates: string[] } | null>(null);
  const parsed = paste.trim() ? parseStudents(paste) : null;

  async function run() {
    if (!parsed || parsed.students.length === 0) { toast('error', 'No valid email addresses found.'); return; }
    setBusy(true);
    const results: Result[] = [];
    for (let i = 0; i < parsed.students.length; i += CHUNK) {
      const r = await api<{ results: Result[] }>('/api/students/import', 'POST', { students: parsed.students.slice(i, i + CHUNK), reset, email: canEmail && mail });
      if (!r.ok) { toast('error', `${r.error ?? 'Import stopped.'} ${results.length} done before it stopped.`); break; }
      results.push(...r.data.results);
    }
    setBusy(false);
    setDone({ results, invalid: parsed.invalid, duplicates: parsed.duplicates });
    router.refresh();
  }
  function close() { setOpen(false); setDone(null); setPaste(''); setReset(false); }
  const given = done?.results.filter(r => r.password) ?? [];

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Upload className="w-4 h-4" />Import CSV</Button>
      <Modal open={open} onClose={close} title="Import students">
        {!done ? (
          <>
            <ModalBody>
              <p className="text-sm text-gray-600 mb-2">Upload a CSV or Excel (.xlsx) file, or paste cells. Columns: <code>email</code>, <code>first name</code>, <code>last name</code> (or one <code>name</code>), in any order when there is a heading row. Up to {MAX_STUDENTS} students. Each gets a generated password, shown once on the next screen.</p>
              <textarea aria-label="Students" className="w-full h-40 rounded-lg border border-gray-300 p-2 text-sm font-mono" value={paste} onChange={e => setPaste(e.target.value)} />
              <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
                <TableFileInput onText={text => setPaste(text)} />
                <button type="button" onClick={() => download('students-template.csv', SAMPLE_CSV)} className="text-sm text-azure hover:underline inline-flex items-center gap-1"><Download className="w-3.5 h-3.5" />Sample file</button>
              </div>
              <label className="mt-3 flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={reset} onChange={e => setReset(e.target.checked)} />Give students who already have a sign-in a new password</label>
              {canEmail && <label className="mt-2 flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={mail} onChange={e => setMail(e.target.checked)} />Email each student their sign-in details</label>}
              {parsed && (
                <p className="mt-3 text-sm text-gray-700" role="status">
                  {parsed.students.length} student{parsed.students.length === 1 ? '' : 's'} ready
                  {parsed.invalid.length > 0 && <span className="text-red-600">; {parsed.invalid.length} not an email ({parsed.invalid.slice(0, 3).join(', ')}{parsed.invalid.length > 3 ? ', ...' : ''})</span>}
                  {parsed.duplicates.length > 0 && <span className="text-amber-700">; {parsed.duplicates.length} repeated</span>}
                  {parsed.tooMany && <span className="text-red-600">; only the first {MAX_STUDENTS} are used</span>}.
                </p>
              )}
            </ModalBody>
            <ModalFooter><Button variant="outline" onClick={close}>Cancel</Button><Button loading={busy} disabled={!parsed || parsed.students.length === 0} onClick={run}>Import {parsed?.students.length ?? ''}</Button></ModalFooter>
          </>
        ) : (
          <>
            <ModalBody>
              <p className="text-sm text-gray-700 mb-2">{given.length} sign-in{given.length === 1 ? '' : 's'} made, {done.results.filter(r => r.status === 'skipped').length} skipped. {done.results.some(r => r.emailed !== undefined) && `${done.results.filter(r => r.emailed).length} emailed. `}These passwords are shown only now: download the file and hand them out.</p>
              <div className="max-h-72 overflow-auto border border-gray-200 rounded-lg">
                <table className="w-full text-sm text-left"><thead className="sticky top-0 bg-gray-50"><tr className="text-xs uppercase text-gray-500"><th className="p-2 font-medium">Email</th><th className="p-2 font-medium">Result</th><th className="p-2 font-medium">Password</th></tr></thead>
                  <tbody>{done.results.map(r => (
                    <tr key={r.email} className="border-t border-gray-100"><td className="p-2">{r.email}</td><td className="p-2">{r.status}{r.reason ? ` (${r.reason})` : ''}{r.emailed ? ', emailed' : ''}{r.emailed === false ? <span className="text-red-700">, email not sent{r.email_error ? `: ${r.email_error}` : ''}</span> : null}</td><td className="p-2 font-mono">{r.password ?? ''}</td></tr>
                  ))}</tbody></table>
              </div>
            </ModalBody>
            <ModalFooter>
              <Button variant="outline" disabled={given.length === 0} onClick={() => download('student-logins.csv', toCsv([['email', 'name', 'password'], ...given.map(r => [r.email, r.name, r.password as string])]))}><Download className="w-4 h-4" />Download logins</Button>
              <Button onClick={close}>Done</Button>
            </ModalFooter>
          </>
        )}
      </Modal>
    </>
  );
}

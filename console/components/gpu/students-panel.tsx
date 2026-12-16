'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';
import { StudentsImport } from './students-import';
import { formatDateTime } from '@/lib/utils';

interface Student { id: string; email: string; name: string | null; hasLogin: boolean; lastSeen?: string | null }

/** Add students by hand and give each a password. The password is shown once, here, and is not stored in plain text. */
export function StudentsPanel({ students, canEmail = false }: { students: Student[]; canEmail?: boolean }) {
  const router = useRouter(), toast = useToast();
  const [f, setF] = useState({ first_name: '', last_name: '', email: '' }), [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<{ email: string; password: string; emailed?: boolean; email_error?: string } | null>(null);
  const [choice, setMail] = useState<boolean | null>(null);       // email each new password to the student. Until the box is touched it follows canEmail,
  const mail = choice ?? canEmail;                                 // which can turn true after this page first loaded (email set up, then a refresh)

  async function save(body: Record<string, string>) {
    setBusy(true);
    const r = await api<{ email?: string; password?: string; emailed?: boolean; email_error?: string }>('/api/students', 'POST', { ...body, send_email: canEmail && mail });
    setBusy(false);
    if (!r.ok || !r.data.password) { toast('error', r.error ?? 'Could not save.'); return; }
    setShown({ email: r.data.email as string, password: r.data.password, emailed: r.data.emailed, email_error: r.data.email_error }); setF({ first_name: '', last_name: '', email: '' }); router.refresh();
  }

  return (
    <div>
      {shown && (
        <div role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          Sign-in for <strong>{shown.email}</strong>: password <code className="font-mono font-semibold select-all">{shown.password}</code>. It is shown only now. {shown.emailed ? 'It was also emailed to the student.' : 'Give it to the student.'}
          {shown.emailed === false && <span className="block mt-1 text-red-700">The email was not sent: {shown.email_error ?? 'unknown reason'} The password above still works.</span>}
        </div>
      )}
      <form onSubmit={e => { e.preventDefault(); void save(f); }} className="grid gap-3 sm:grid-cols-4 items-end mb-5">
        <Input label="First name" value={f.first_name} onChange={e => setF({ ...f, first_name: e.target.value })} />
        <Input label="Last name" value={f.last_name} onChange={e => setF({ ...f, last_name: e.target.value })} />
        <Input label="Email" type="email" required value={f.email} onChange={e => setF({ ...f, email: e.target.value })} />
        <div className="flex gap-2"><Button type="submit" loading={busy}>Add student</Button><StudentsImport canEmail={canEmail} /></div>
      </form>
      {canEmail && <label className="-mt-2 mb-5 flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={mail} onChange={e => setMail(e.target.checked)} />Email the sign-in details to the student (also when you press New password)</label>}
      {students.length === 0 ? <p className="text-sm text-gray-500">No students yet.</p> : (
        <table className="w-full text-sm text-left">
          <thead><tr className="text-xs uppercase text-gray-500"><th className="py-2 pr-4 font-medium">Student</th><th className="py-2 pr-4 font-medium">Email</th><th className="py-2 pr-4 font-medium">Last seen</th><th className="py-2 font-medium">Sign-in</th></tr></thead>
          <tbody>
            {students.map(s => (
              <tr key={s.id} className="border-t border-gray-100">
                <td className="py-2 pr-4 font-medium text-gray-900">{s.name ?? '-'}</td>
                <td className="py-2 pr-4">{s.email}</td>
                <td className="py-2 pr-4 text-xs whitespace-nowrap">{s.lastSeen ? formatDateTime(s.lastSeen) : <span className="text-gray-400">{s.hasLogin ? 'Never signed in' : 'No password yet'}</span>}</td>
                <td className="py-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => save({ email: s.email })}>{s.hasLogin ? 'New password' : 'Set password'}</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

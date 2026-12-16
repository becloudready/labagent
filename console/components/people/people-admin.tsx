'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Modal, ModalBody, ModalFooter } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { TableFileInput } from '@/components/ui/table-file-input';
import { api } from '@/components/client-api';

interface Opt { value: string; label: string }
const blank = { email: '', firstName: '', lastName: '', departmentId: '', managerEmail: '', jobTitle: '', employeeId: '', status: 'active' };
export type PersonForm = typeof blank;

/** Add or edit one person (admin only; the server checks again), or paste a list. */
export function PeopleAdmin({ departments, initial, label = 'Add person', bulk = true }: { departments: Opt[]; initial?: Partial<PersonForm>; label?: string; bulk?: boolean }) {
  const router = useRouter(), toast = useToast();
  const [mode, setMode] = useState<'' | 'one' | 'bulk'>('');
  const [f, setF] = useState({ ...blank, ...initial });
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof PersonForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function save() {
    setBusy(true);
    const r = mode === 'bulk' ? await api<{ saved: number; skipped: string[] }>('/api/people', 'POST', { import: paste }) : await api('/api/people', 'POST', f);
    setBusy(false);
    if (!r.ok) { toast('error', r.error ?? 'Could not save.'); return; }
    if (mode === 'bulk') { const d = r.data as { saved: number; skipped: string[] }; toast(d.skipped.length ? 'error' : 'success', `${d.saved} saved${d.skipped.length ? `, skipped: ${d.skipped.slice(0, 3).join(', ')}` : ''}`); }
    else toast('success', 'Saved.');
    setMode(''); setPaste(''); if (!initial) setF(blank); router.refresh();
  }

  return (
    <>
      <div className="flex gap-2">
        {bulk && <Button variant="outline" onClick={() => setMode('bulk')}><Upload className="w-4 h-4" />Add from list</Button>}
        <Button onClick={() => setMode('one')}><Plus className="w-4 h-4" />{label}</Button>
      </div>
      <Modal open={mode === 'one'} onClose={() => setMode('')} title={label}>
        <ModalBody>
          <div className="grid grid-cols-2 gap-3">
            <Input label="First name" value={f.firstName} onChange={set('firstName')} required />
            <Input label="Last name" value={f.lastName} onChange={set('lastName')} />
            <div className="col-span-2"><Input label="Email" type="email" value={f.email} onChange={set('email')} disabled={!!initial?.email} required /></div>
            <Select label="Department" value={f.departmentId} onChange={set('departmentId')} options={departments} placeholder="None" />
            <Input label="Manager email" value={f.managerEmail} onChange={set('managerEmail')} />
            <Input label="Job title" value={f.jobTitle} onChange={set('jobTitle')} />
            <Input label="Employee ID" value={f.employeeId} onChange={set('employeeId')} />
            <Select label="Status" value={f.status} onChange={set('status')} options={[{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }]} />
          </div>
          <p className="text-xs text-gray-500 mt-3">Their role comes from Launchpad sign-in and is not set here.</p>
        </ModalBody>
        <ModalFooter><Button variant="outline" onClick={() => setMode('')}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></ModalFooter>
      </Modal>
      <Modal open={mode === 'bulk'} onClose={() => setMode('')} title="Import a list">
        <ModalBody>
          <p className="text-sm text-gray-600 mb-2">Paste cells from Excel or a CSV, or upload an Excel (.xlsx) or CSV file. With a heading row the columns can be in any order (Email, First name, Last name, Department, Manager, Job title, Employee ID). Without one, use <code>email, first name, last name, department, manager email, job title</code>. New departments are created. Up to 500 people at a time.</p>
          <textarea aria-label="List" className="w-full h-48 rounded-lg border border-gray-300 p-2 text-sm font-mono" value={paste} onChange={e => setPaste(e.target.value)} />
          <div className="mt-2"><TableFileInput onText={text => setPaste(text)} /></div>
        </ModalBody>
        <ModalFooter><Button variant="outline" onClick={() => setMode('')}>Cancel</Button><Button loading={busy} onClick={save}>Import</Button></ModalFooter>
      </Modal>
    </>
  );
}

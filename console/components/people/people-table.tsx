'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Modal, ModalBody, ModalFooter } from '@/components/ui/modal';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

export interface PersonRow {
  email: string; firstName: string; lastName: string; jobTitle: string | null; department: string | null;
  roleLabel: string | null; manager: string | null; liveLabs: number; status: string;
}
export interface ClassOption { id: string; name: string; labs: string }

const countPeople = (n: number) => n === 1 ? '1 person' : `${n} people`;

/** The directory. Trainers and admins can tick people and add them to one of their classes in one step. */
export function PeopleTable({ people, classes, canAssign }: { people: PersonRow[]; classes: ClassOption[]; canAssign: boolean }) {
  const router = useRouter(), toast = useToast();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [classId, setClassId] = useState('');
  const [busy, setBusy] = useState(false);
  const selectable = useMemo(() => people.filter(p => p.status === 'active').map(p => p.email), [people]);   // someone marked inactive is not put in a class
  const all = selectable.length > 0 && selectable.every(e => picked.has(e));
  const toggle = (email: string) => setPicked(prev => { const n = new Set(prev); if (n.has(email)) n.delete(email); else n.add(email); return n; });

  async function add() {
    setBusy(true);
    const r = await api<{ added: string[]; already: string[] }>(`/api/cohorts/${classId}/learners`, 'POST', { learners: [...picked].join('\n') });
    setBusy(false);
    if (!r.ok) { toast('error', r.error ?? 'That did not work.'); return; }
    const { added = [], already = [] } = r.data;
    toast('success', `${added.length} added to ${classes.find(c => c.id === classId)?.name ?? 'the cohort'}${already.length ? `, ${already.length} already in it` : ''}.`);
    setOpen(false); setPicked(new Set()); router.refresh();
  }

  return (
    <>
      {canAssign && picked.size > 0 && (
        <div className="flex items-center gap-3 mb-3 rounded-lg border border-azure/30 bg-azure-50 px-3 py-2 text-sm" role="status">
          <span>{countPeople(picked.size)} selected</span>
          <Button size="sm" onClick={() => { setClassId(classes[0]?.id ?? ''); setOpen(true); }}>Add to cohort</Button>
          <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
        </div>
      )}
      <div className="bg-white rounded-xl border border-gray-200">
        <Table>
          <TableHead><tr>
            {canAssign && <TableHeader><input type="checkbox" aria-label="Select everyone shown" checked={all} onChange={() => setPicked(all ? new Set() : new Set(selectable))} /></TableHeader>}
            <TableHeader>Name</TableHeader><TableHeader>Department</TableHeader><TableHeader>Role</TableHeader><TableHeader>Manager</TableHeader><TableHeader>Live labs</TableHeader><TableHeader>Status</TableHeader>
          </tr></TableHead>
          <TableBody>
            {people.map(p => (
              <TableRow key={p.email}>
                {canAssign && <TableCell><input type="checkbox" aria-label={`Select ${p.email}`} checked={picked.has(p.email)} disabled={p.status !== 'active'} title={p.status !== 'active' ? 'Inactive' : undefined} onChange={() => toggle(p.email)} /></TableCell>}
                <TableCell><div className="font-medium">{p.firstName} {p.lastName}</div><div className="text-xs text-gray-500">{p.email}{p.jobTitle ? ` · ${p.jobTitle}` : ''}</div></TableCell>
                <TableCell>{p.department ?? <span className="text-gray-400">None</span>}</TableCell>
                <TableCell>{p.roleLabel ? <Badge>{p.roleLabel}</Badge> : <span className="text-xs text-gray-400">Not signed in yet</span>}</TableCell>
                <TableCell className="text-xs">{p.manager ?? ''}</TableCell>
                <TableCell>{p.liveLabs}</TableCell>
                <TableCell><StatusBadge status={p.status} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Add to cohort">
        <ModalBody>
          {classes.length === 0
            ? <p className="text-sm text-gray-600">You have no open cohort yet. <Link className="text-azure hover:underline" href="/instructor/cohorts/new">Create one</Link> first.</p>
            : <>
                <Select label="Cohort" value={classId} onChange={e => setClassId(e.target.value)} options={classes.map(c => ({ value: c.id, label: `${c.name} (${c.labs})` }))} />
                <p className="text-sm text-gray-600 mt-3">{countPeople(picked.size)} will be added. They find the cohort under My cohorts after they sign in with the same email. People already in it are skipped. Labs already started do not include them.</p>
              </>}
        </ModalBody>
        <ModalFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button loading={busy} disabled={!classId} onClick={add}>Add {countPeople(picked.size)}</Button></ModalFooter>
      </Modal>
    </>
  );
}

'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Modal, ModalBody, ModalFooter } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

export function DepartmentAdmin() {
  const router = useRouter(), toast = useToast();
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: '', description: '', headEmail: '' });
  async function save() {
    setBusy(true);
    const r = await api('/api/departments', 'POST', f);
    setBusy(false);
    if (!r.ok) { toast('error', r.error ?? 'Could not save.'); return; }
    toast('success', 'Department added.'); setOpen(false); setF({ name: '', description: '', headEmail: '' }); router.refresh();
  }
  return (
    <>
      <Button onClick={() => setOpen(true)}><Plus className="w-4 h-4" />Add department</Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Add department">
        <ModalBody>
          <div className="space-y-3">
            <Input label="Name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required />
            <Input label="Description" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} />
            <Input label="Head of department (email)" value={f.headEmail} onChange={e => setF({ ...f, headEmail: e.target.value })} />
          </div>
        </ModalBody>
        <ModalFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></ModalFooter>
      </Modal>
    </>
  );
}

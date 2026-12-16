'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Modal, ModalBody, ModalFooter } from '@/components/ui/modal';
import { ConfirmDialog } from '@/components/ui/confirm';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

export interface LabActionProps {
  id: string; status: string; credentialId: string | null; destroying: boolean;
  canExtend: boolean; canManage: boolean; showLog?: boolean; label?: string;
}

export function LabActions(p: LabActionProps) {
  const router = useRouter();
  const toast = useToast();
  const [secret, setSecret] = useState<string | null>(null);
  const [log, setLog] = useState<{ status: string | null; log: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [hours, setHours] = useState('1');
  const [busy, setBusy] = useState('');

  async function show() {
    setBusy('show');
    const r = await api<{ password?: string }>(`/api/credentials/${p.credentialId}/reveal`);
    setBusy('');
    if (!r.ok || !r.data.password) { toast('error', r.error ?? 'Could not show the password.'); return; }
    setSecret(r.data.password);
    setTimeout(() => setSecret(null), 30_000);        // do not leave it on screen
  }
  async function extend() {
    setBusy('extend');
    const r = await api(`/api/instances/${p.id}/extend`, 'POST', { hours: Number(hours) });
    setBusy('');
    if (!r.ok) toast('error', r.error ?? 'Could not extend.'); else { toast('success', `Added ${hours} hour${hours === '1' ? '' : 's'}.`); router.refresh(); }
  }
  async function destroy() {
    const r = await api('/api/instances/destroy', 'POST', { ids: [p.id] });
    setConfirm(false);
    if (!r.ok) toast('error', r.error ?? 'Could not destroy.'); else { toast('success', 'Destroying the lab.'); router.refresh(); }
  }
  async function openLog() {
    const r = await api<{ status: string | null; log: string }>(`/api/instances/${p.id}/log`, 'GET');
    if (!r.ok) toast('error', r.error ?? 'Could not load the log.'); else setLog(r.data);
  }

  const live = ['running', 'idle'].includes(p.status);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {p.credentialId && live && <Button size="sm" variant="outline" loading={busy === 'show'} onClick={show}>Show password</Button>}
      {p.canExtend && live && (
        <span className="inline-flex items-center gap-1">
          <select aria-label="Hours to add" value={hours} onChange={e => setHours(e.target.value)} className="h-8 rounded-lg border border-gray-300 text-xs px-1">
            {['1', '2', '4'].map(h => <option key={h} value={h}>+{h}h</option>)}
          </select>
          <Button size="sm" variant="outline" loading={busy === 'extend'} onClick={extend}>Extend</Button>
        </span>
      )}
      {p.showLog !== false && <Button size="sm" variant="ghost" onClick={openLog}>Log</Button>}
      {p.canManage && p.status !== 'destroyed' && <Button size="sm" variant="danger" disabled={p.destroying} onClick={() => setConfirm(true)}>{p.destroying ? 'Destroying' : 'Destroy'}</Button>}

      <ConfirmDialog open={confirm} title="Destroy this lab?" confirmLabel="Destroy 1 lab" onClose={() => setConfirm(false)} onConfirm={destroy}
        message={`This destroys 1 lab${p.label ? ` (${p.label})` : ''} and removes its password. Files saved in it may be lost.`} />

      <Modal open={secret !== null} onClose={() => setSecret(null)} title="Password" size="sm">
        <ModalBody>
          <p className="text-sm text-gray-600 mb-2">Use this to sign in to the lab. It hides after 30 seconds.</p>
          <code className="block rounded-lg bg-gray-100 px-3 py-2 text-sm break-all select-all">{secret}</code>
        </ModalBody>
        <ModalFooter>
          <Button variant="outline" onClick={() => { void navigator.clipboard?.writeText(secret ?? ''); toast('success', 'Copied.'); }}>Copy</Button>
          <Button onClick={() => setSecret(null)}>Done</Button>
        </ModalFooter>
      </Modal>

      <Modal open={log !== null} onClose={() => setLog(null)} title={`Last job${log?.status ? `: ${log.status}` : ''}`} size="lg">
        <ModalBody>
          <pre className="max-h-96 overflow-auto rounded-lg bg-gray-900 text-gray-100 text-xs p-3 whitespace-pre-wrap">{log?.log || 'No log yet.'}</pre>
        </ModalBody>
        <ModalFooter><Button onClick={() => setLog(null)}>Close</Button></ModalFooter>
      </Modal>
    </div>
  );
}

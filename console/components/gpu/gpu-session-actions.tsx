'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Modal, ModalBody, ModalFooter } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { LabActions } from '@/components/labs/lab-actions';
import { api } from '@/components/client-api';

/** `shareWith` is set for a running session that has no class yet: the classes it could be given to (empty list: none fits, and the dialog says why). */
export interface ShareClass { id: string; name: string; learners: number }

/** What an instructor does with one GPU session: get each learner's link, give it to a class, destroy it. The log is under the session's Status. */
export function GpuSessionActions(p: { id: string; status: string; destroying: boolean; canSeeLinks: boolean; canManage: boolean; shareWith?: ShareClass[]; slots?: number }) {
  const toast = useToast();
  const router = useRouter();
  const [shareOpen, setShareOpen] = useState(false);
  const [classId, setClassId] = useState('');
  const [sharing, setSharing] = useState(false);
  const [links, setLinks] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = ['running', 'idle'].includes(p.status);

  async function show() {
    setBusy(true);
    const r = await api<{ links?: { lab: string; url: string }[] }>(`/api/instances/${p.id}/links`);
    setBusy(false);
    if (!r.ok || !r.data.links?.length) { toast('error', r.error ?? 'No links yet.'); return; }
    setLinks(r.data.links.map(l => `${l.lab}  ${l.url}`).join('\n'));
    setTimeout(() => setLinks(null), 120_000);            // do not leave every learner's login on screen
  }

  async function share() {
    setSharing(true);
    const r = await api<{ assigned?: number }>(`/api/gpu/${p.id}/class`, 'POST', { classId });
    setSharing(false);
    if (!r.ok) { toast('error', r.error ?? 'That did not work.'); return; }
    toast('success', `Done. ${r.data.assigned ?? 0} learners can now open it from My cohorts.`);
    setShareOpen(false);
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {live && p.shareWith && <Button size="sm" variant="outline" onClick={() => { setClassId(p.shareWith?.[0]?.id ?? ''); setShareOpen(true); }}>Give to a cohort</Button>}
      {live && p.canSeeLinks && <Button size="sm" variant="outline" loading={busy} onClick={show}>Learner links</Button>}
      <LabActions id={p.id} status={p.status} credentialId={null} destroying={p.destroying} canExtend={false} canManage={p.canManage} showLog={false} label="GPU session" />
      <Modal open={shareOpen} onClose={() => setShareOpen(false)} title="Give this session to a cohort">
        <ModalBody>
          {p.shareWith && p.shareWith.length > 0 ? (
            <>
              <p className="text-sm text-gray-600 mb-3">The machine keeps running as it is. Each learner of the cohort gets one of its logins and finds it under My cohorts.</p>
              <Select label="Cohort" value={classId} onChange={e => setClassId(e.target.value)} options={p.shareWith.map(c => ({ value: c.id, label: `${c.name} (${c.learners} learner${c.learners === 1 ? '' : 's'})` }))} />
            </>
          ) : (
            <p className="text-sm text-gray-600">No cohort can take this session. It needs a cohort that is running now, has the GPU lab, has no GPU session of its own, and has at most {p.slots ?? 'as many'} learners.</p>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="outline" onClick={() => setShareOpen(false)}>Cancel</Button>
          {p.shareWith && p.shareWith.length > 0 && <Button onClick={share} loading={sharing} disabled={!classId}>Give to cohort</Button>}
        </ModalFooter>
      </Modal>
      <Modal open={links !== null} onClose={() => setLinks(null)} title="Learner links" size="lg">
        <ModalBody>
          <p className="text-sm text-gray-600 mb-2">Give each learner one link. The token in it is their login, so send each person only their own. This hides after 2 minutes.</p>
          <pre className="max-h-80 overflow-auto rounded-lg bg-gray-100 px-3 py-2 text-xs whitespace-pre-wrap break-all select-all">{links}</pre>
        </ModalBody>
        <ModalFooter>
          <Button variant="outline" onClick={() => { void navigator.clipboard?.writeText(links ?? ''); toast('success', 'Copied.'); }}>Copy all</Button>
          <Button onClick={() => setLinks(null)}>Done</Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}

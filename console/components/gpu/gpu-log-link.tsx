'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Modal, ModalBody, ModalFooter } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

/** The log of the launch, from the session's Status cell. It is the launch job's log even when a destroy has been queued since. */
export function GpuLogLink({ id }: { id: string }) {
  const toast = useToast();
  const [log, setLog] = useState<{ status: string | null; log: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const running = log !== null && ['queued', 'submitted', 'running'].includes(log.status ?? '');
  useEffect(() => {                                                    // while the job runs, follow it
    if (!running) return;
    const t = setInterval(async () => {
      const r = await api<{ status: string | null; log: string }>(`/api/instances/${id}/log?type=launch`, 'GET');
      if (r.ok) setLog(cur => (cur === null ? cur : r.data));
    }, 3000);
    return () => clearInterval(t);
  }, [running, id]);

  async function open() {
    setBusy(true);
    const r = await api<{ status: string | null; log: string }>(`/api/instances/${id}/log?type=launch`, 'GET');
    setBusy(false);
    if (!r.ok) toast('error', r.error ?? 'Could not load the log.'); else setLog(r.data);
  }

  return (
    <>
      <Button size="sm" variant="ghost" loading={busy} onClick={open}>Logs</Button>
      <Modal open={log !== null} onClose={() => setLog(null)} title={`Launch log${log?.status ? `: ${log.status}` : ''}`} size="lg">
        <ModalBody>
          <pre className="max-h-96 overflow-auto rounded-lg bg-gray-900 text-gray-100 text-xs p-3 whitespace-pre-wrap">{log?.log || (running ? 'Starting. The log appears here within a few seconds of labagent printing it.' : 'No log yet.')}</pre>
          {running && <p className="text-xs text-gray-500 mt-2">Still running: this window updates every 3 seconds.</p>}
        </ModalBody>
        <ModalFooter><Button onClick={() => setLog(null)}>Close</Button></ModalFooter>
      </Modal>
    </>
  );
}

'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

/** An admin may pin the SSH key GPU launches use; empty means the shared key. Only the key's id goes through here, never a key. */
export function GpuKeyForm({ current }: { current: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [value, setValue] = useState(current ?? '');
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    const r = await api('/api/gpu/key', 'PUT', { keyId: value.trim() });
    setBusy(false);
    if (!r.ok) { toast('error', r.error ?? 'Could not save the key.'); return; }
    toast('success', value.trim() ? 'GPU key saved. The next launch checks it before renting anything.' : 'Key id cleared: launches use the shared key.');
    router.refresh();
  }

  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); void save(); }}>
      <div className="w-full sm:w-96">
        <Input label="SSH key id (optional)" value={value} onChange={e => setValue(e.target.value)} placeholder="empty = the shared key, found by fingerprint" />
      </div>
      <Button type="submit" loading={busy} disabled={value.trim() === (current ?? '')}>Save</Button>
    </form>
  );
}

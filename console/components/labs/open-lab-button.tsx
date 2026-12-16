'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/components/client-api';

/**
 * Opens a lab whose link is the login (GPU notebooks): fetches this person's token through the same permission check as "Show password", then opens
 * `<url>?token=<token>`. The token never sits in the page, only in the tab it opens.
 */
export function OpenLabButton({ credentialId, url, label }: { credentialId: string; url: string; label?: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function open() {
    setBusy(true);
    const tab = window.open('', '_blank');             // open the tab now: a browser blocks a window that is opened after waiting for the server
    const r = await api<{ password?: string }>(`/api/credentials/${credentialId}/reveal`);
    setBusy(false);
    if (!r.ok || !r.data.password) { tab?.close(); toast('error', r.error ?? 'Could not open the lab.'); return; }
    const target = `${url}?token=${encodeURIComponent(r.data.password)}`;
    if (tab) { tab.opener = null; tab.location.href = target; } else window.location.href = target;
  }

  return <Button size="sm" loading={busy} onClick={open} aria-label={label ? `Open ${label}` : undefined}>Open</Button>;
}

/**
 * The same login as Open, copied instead of opened: for a second device or a browser that blocks the new tab. The address shown on the page is
 * only an address (it leads to a login screen); this fetches the person's own token through the same permission check and copies `<url>?token=<token>`.
 */
export function CopyLoginLinkButton({ credentialId, url }: { credentialId: string; url: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function copy() {
    setBusy(true);
    const r = await api<{ password?: string }>(`/api/credentials/${credentialId}/reveal`);
    setBusy(false);
    if (!r.ok || !r.data.password) { toast('error', r.error ?? 'Could not get the link.'); return; }
    try { await navigator.clipboard.writeText(`${url}?token=${encodeURIComponent(r.data.password)}`); toast('success', 'Copied. This link signs you in, so keep it to yourself.'); }
    catch { toast('error', 'Your browser would not let the page copy. Use Open instead.'); }
  }

  return <Button size="sm" variant="outline" loading={busy} onClick={copy}>Copy sign-in link</Button>;
}

'use client';

import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';

/** One fact a learner needs to sign in (an address, a user name, a command), with a Copy button. */
export function CopyField({ label, value }: { label: string; value: string }) {
  const toast = useToast();
  return (
    <div>
      <p className="text-xs font-medium text-gray-500 mb-1">{label}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 min-w-0 rounded-lg bg-gray-100 px-3 py-1.5 text-sm break-all select-all">{value}</code>
        <Button size="sm" variant="outline" aria-label={`Copy ${label}`} onClick={() => { void navigator.clipboard?.writeText(value); toast('success', 'Copied.'); }}>Copy</Button>
      </div>
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { timeLeft } from '@/lib/utils';

export function TimeLeft({ expiresAt }: { expiresAt: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  return <span suppressHydrationWarning>{timeLeft(expiresAt, now)}</span>;
}

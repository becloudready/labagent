'use client';

import { useEffect, useRef, useState } from 'react';

/** A job's log while it runs: re-read every few seconds and kept scrolled to the end. Admin job page only (the URL is admin-only). */
export function LiveLog({ jobId, className }: { jobId: string; className?: string }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let stop = false;
    const read = async () => {
      const r = await fetch(`/api/jobs/${jobId}/log`, { cache: 'no-store' }).catch(() => null);
      if (!stop && r?.ok) setText(await r.text());
    };
    read();
    const t = setInterval(read, 3000);
    return () => { stop = true; clearInterval(t); };
  }, [jobId]);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [text]);
  return <pre ref={ref} className={className}>{text && text !== '(no log)' ? text : 'Waiting for labagent to print something.'}</pre>;
}

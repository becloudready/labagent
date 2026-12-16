'use client';

import { useState } from 'react';
import { useToast } from '@/components/ui/toast';
import { readTableFile, TABLE_FILE_ACCEPT } from '@/lib/spreadsheet';

/** Pick a CSV or an Excel (.xlsx) file. The file is read in the browser and handed over as CSV text; nothing is uploaded. */
export function TableFileInput({ onText, label = 'Or upload a CSV or Excel file' }: { onText: (text: string, file: File) => void; label?: string }) {
  const toast = useToast();
  const [reading, setReading] = useState(false);

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target, file = input.files?.[0];
    if (!file) return;
    setReading(true);
    try { onText(await readTableFile(file), file); }
    catch (err) { toast('error', (err as Error).message); }
    finally { setReading(false); input.value = ''; }          // so the same file can be picked again after a fix
  }

  return (
    <label className="text-sm text-gray-600 block">{label}{reading && ' (reading...)'}
      <input type="file" accept={TABLE_FILE_ACCEPT} onChange={pick} disabled={reading} className="block mt-1 text-sm" />
    </label>
  );
}

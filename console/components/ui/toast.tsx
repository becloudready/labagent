'use client';

import { createContext, useCallback, useContext, useState } from 'react';
import { cn } from '@/lib/utils';

type Kind = 'success' | 'error';
interface Toast { id: number; kind: Kind; text: string }
const Ctx = createContext<(kind: Kind, text: string) => void>(() => {});

export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Kind, text: string) => {
    const id = Date.now() + Math.random();
    setItems(t => [...t, { id, kind, text }]);
    setTimeout(() => setItems(t => t.filter(x => x.id !== id)), kind === 'error' ? 8000 : 4000);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 w-80" role="status" aria-live="polite">
        {items.map(t => (
          <div key={t.id} className={cn('rounded-lg border px-4 py-3 text-sm shadow-lg bg-white',
            t.kind === 'error' ? 'border-red-200 text-red-800' : 'border-emerald-200 text-emerald-800')}>
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

export interface NavItem { label: string; href: string; icon: React.ReactNode }

export function SidebarNav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  return (
    <div className="space-y-0.5">
      {items.map(item => {
        const active = path === item.href || path.startsWith(item.href + '/');
        return (
          <Link key={item.href} href={item.href}
            className={cn('flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors',
              active ? 'bg-blue-600 text-white font-medium' : 'text-slate-300 hover:bg-slate-800 hover:text-white')}>
            <span className="shrink-0">{item.icon}</span><span>{item.label}</span>
          </Link>
        );
      })}
    </div>
  );
}

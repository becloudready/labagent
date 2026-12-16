// App frame ported from the Launchpad LMS: dark sidebar, white header. The nav depends on the person's Launchpad role (five personas, three permission roles).
import Image from 'next/image';
import { Boxes, BookOpen, Building2, Users, DollarSign, ListChecks, ScrollText, LayoutDashboard, Contact, Cpu, LogOut, BarChart3, Settings, KeyRound, CreditCard, BookText, LifeBuoy } from 'lucide-react';
import type { ConsoleRole } from '@/lib/auth';
import { SidebarNav, type NavItem } from './sidebar-nav';
import { getInitials } from '@/lib/utils';
import { COHORTS_ENABLED } from '@/lib/features';

const i = 'w-4 h-4';
const catalog: NavItem = { label: 'Templates', href: '/learner/catalog', icon: <BookOpen className={i} /> };
const myLabs: NavItem = { label: 'My cohorts', href: '/learner/labs', icon: <Boxes className={i} /> };
const myGpu: NavItem = { label: 'My GPU instances', href: '/learner/gpu', icon: <Cpu className={i} /> };
const gpu: NavItem = { label: 'GPU instances', href: '/instructor/gpu', icon: <Cpu className={i} /> };

export const NAV: Record<ConsoleRole, NavItem[]> = {
  learner: [myGpu, myLabs],
  instructor: [
    gpu,
    { label: 'Cohorts', href: '/instructor/cohorts', icon: <Users className={i} /> },
    { label: 'People', href: '/people', icon: <Contact className={i} /> },
    { label: 'Cost', href: '/instructor/cost', icon: <DollarSign className={i} /> },
    catalog,
  ],
  admin: [
    { label: 'Overview', href: '/admin/overview', icon: <BarChart3 className={i} /> },
    gpu,
    { label: 'Cohorts', href: '/instructor/cohorts', icon: <Users className={i} /> },
    { label: 'People', href: '/people', icon: <Contact className={i} /> },
    { label: 'Departments', href: '/admin/departments', icon: <Building2 className={i} /> },
    catalog,
    { label: 'Jobs', href: '/admin/jobs', icon: <ListChecks className={i} /> },
    { label: 'Activity', href: '/admin/activity', icon: <ScrollText className={i} /> },
  ],
};

/** A manager is a learner with a team view. */
export const MANAGER_NAV: NavItem[] = [
  { label: 'My team', href: '/manager/team', icon: <LayoutDashboard className={i} /> },
  myGpu,
  myLabs,
];

export const ROLE_LABEL: Record<string, string> = {
  super_admin: 'Super admin', training_admin: 'Training admin', trainer: 'Trainer', manager: 'Manager', learner: 'Learner',
};

const COHORT_PAGES = ['/instructor/cohorts', '/learner/labs'];

export function navFor(role: ConsoleRole, lpRole?: string, cohorts = COHORTS_ENABLED): NavItem[] {
  const items = role === 'learner' && lpRole === 'manager' ? MANAGER_NAV : NAV[role];
  return cohorts ? items : items.filter(x => !COHORT_PAGES.includes(x.href));
}

/** Menu entries that do not go anywhere yet. They show where settings, keys, billing, docs and support will live, so a demo reads like a finished product. */
const MANAGE: NavItem[] = [
  { label: 'Settings', href: '#settings', icon: <Settings className={i} /> },
  { label: 'API Keys', href: '#api-keys', icon: <KeyRound className={i} /> },
  { label: 'Billing', href: '#billing', icon: <CreditCard className={i} /> },
];
const HELP: NavItem[] = [
  { label: 'Docs & Guides', href: '#docs', icon: <BookText className={i} /> },
  { label: 'Support', href: '#support', icon: <LifeBuoy className={i} /> },
];

function Placeholder({ item }: { item: NavItem }) {
  return (
    <span aria-disabled="true" title="Not available in this version" className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-slate-300 cursor-default select-none">
      <span className="shrink-0">{item.icon}</span><span>{item.label}</span>
    </span>
  );
}

export function Shell({ role, email, lpRole, name, children }: { role: ConsoleRole; email: string; lpRole?: string; name?: string; children: React.ReactNode }) {
  const label = ROLE_LABEL[lpRole ?? ''] ?? role;
  const shown = name || email;
  return (
    <div className="min-h-screen">
      <aside className="fixed left-0 top-0 h-screen w-60 bg-slate-900 flex flex-col z-40">
        <div className="h-16 flex items-center px-5 border-b border-slate-700/50 gap-2.5">
          <Image src="/logo-mark.svg" alt="" width={32} height={32} unoptimized />
          <div>
            <p className="text-white font-bold text-sm leading-none">LabAgent</p>
            <p className="text-slate-400 text-xs leading-none mt-0.5">by beCloudReady</p>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto py-4 px-3">
          <SidebarNav items={navFor(role, lpRole)} />
          {role === 'admin' && (
            <div className="mt-6">
              <p className="px-3 mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Manage</p>
              <div className="space-y-0.5">{MANAGE.map(m => <Placeholder key={m.label} item={m} />)}</div>
            </div>
          )}
        </nav>
        <div className="border-t border-slate-700/50 px-3 pt-3 space-y-0.5">{HELP.map(m => <Placeholder key={m.label} item={m} />)}</div>
        <div className="p-3">
          <div className="flex items-center gap-3 px-2 py-2">
            <div className="w-8 h-8 rounded-full bg-blue-500 flex items-center justify-center shrink-0">
              <span className="text-white text-xs font-bold">{getInitials(...shown.split(/\s+/))}</span>
            </div>
            <div className="min-w-0">
              <p className="text-white text-sm font-medium truncate">{shown}</p>
              <p className="text-slate-400 text-xs truncate" title={email}>{label}</p>
            </div>
          </div>
          <form action="/api/logout" method="post">
            <button type="submit" className="mt-1 w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-300 hover:bg-slate-800 hover:text-white transition-colors">
              <LogOut className={i} /><span>Sign out</span>
            </button>
          </form>
        </div>
      </aside>
      <div className="ml-60 min-w-0">
        <header className="h-16 bg-white border-b border-gray-200 flex items-center justify-end gap-4 px-6 sticky top-0 z-30">
          <div className="text-right">
            <p className="text-sm font-medium text-gray-900 leading-none">{shown}</p>
            <p className="text-xs text-gray-500 mt-0.5">{label}</p>
          </div>
          <form action="/api/logout" method="post">
            <button type="submit" className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-gray-300 text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors">
              <LogOut className="w-3.5 h-3.5" />Sign out
            </button>
          </form>
        </header>
        <main className="p-6">{children}</main>
      </div>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">{title}</h1>
        {subtitle && <p className="text-sm text-gray-500 mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

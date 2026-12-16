import { notFound, redirect } from 'next/navigation';
import { Shell } from '@/components/layout/shell';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { ProgressBar } from '@/components/ui/progress';
import { Card, CardContent } from '@/components/ui/card';
import { CohortTable, type Row } from '@/components/cohorts/cohort-table';
import { OffboardButton } from '@/components/cohorts/offboard-button';
import { LearnersPanel } from '@/components/cohorts/learners-panel';
import { ClassGuide } from '@/components/cohorts/class-guide';
import { AutoRefresh } from '@/components/auto-refresh';
import { homeFor, requirePage } from '@/lib/session-page';
import { COHORTS_ENABLED } from '@/lib/features';
import { cohortDetail } from '@/lib/services/cohorts';
import { cohortRoster } from '@/lib/services/roster';
import { ServiceError } from '@/lib/services/errors';
import { money } from '@/lib/services/instances';
import { formatDateTime } from '@/lib/utils';
import { GPU_LAB } from '@/lib/gpu';

export const dynamic = 'force-dynamic';

export default async function CohortPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requirePage(['instructor', 'admin']);
  if (!COHORTS_ENABLED) redirect(homeFor(me.cRole, me.role));                     // cohorts are switched off (lib/features.ts)
  const { id } = await params;
  const d = await cohortDetail(me, id).catch(e => { if (e instanceof ServiceError) return null; throw e; });
  if (!d) notFound();
  const { cohort: c, sections } = d;
  const roster = await cohortRoster(me, id);
  const toRows = (learners: typeof d.learners): Row[] => learners.map(l => ({
    enrollmentId: l.enrollment_id, email: l.email, name: l.name, instanceId: l.instance?.id ?? null, status: l.instance?.status ?? null,
    destroying: l.instance?.destroying ?? false, url: l.url, expiresAt: l.instance?.expires_at ?? null, credentialId: l.credential_id,
    shared: !!l.instance && !l.instance.enrollment_id,
  }));
  const bySection = sections.map(sec => ({ sec, rows: toRows(sec.learners) }));
  const moving = bySection.some(({ rows }) => rows.some(r => r.destroying || ['queued', 'launching'].includes(r.status ?? '')));
  const running = new Set(bySection.flatMap(({ rows }) => rows.map(r => r.instanceId).filter(Boolean))).size;
  const pct = c.budget_cap_cents > 0 ? Math.min(100, (c.spent_cents / c.budget_cap_cents) * 100) : 0;

  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <AutoRefresh active={moving} />
      <div className="flex items-center gap-3 mb-1"><h1 className="text-xl font-semibold">{c.name}</h1><StatusBadge status={c.state} /></div>
      <p className="text-sm text-gray-500 mb-5">{c.labs.map(l => <span key={l.slug} className="mr-1">{l.title} {l.slug !== GPU_LAB && <Badge>{l.platform}</Badge>}</span>)} - {formatDateTime(c.starts_at)} to {formatDateTime(c.ends_at)} - up to {c.max_hours_per_session}h per session</p>
      <Card className="mb-5 max-w-md"><CardContent className="p-4">
        <div className="flex justify-between text-sm mb-2"><span className="text-gray-600">Spend (estimate)</span><span className="font-medium">{money(c.spent_cents)} of {money(c.budget_cap_cents)}</span></div>
        <ProgressBar value={pct} />
        <p className="text-xs text-gray-500 mt-2">Labs are destroyed when the cap is reached or the cohort ends.</p>
      </CardContent></Card>
      <ClassGuide cohortId={c.id} guide={c.description} />
      <LearnersPanel cohortId={c.id} open={c.state !== 'ended'}
        roster={roster.map(r => ({ enrollmentId: r.enrollment_id, email: r.email, name: r.name, signedIn: r.signed_in, ownLab: r.own_lab, slot: r.slot, openedAt: r.opened_at }))} />
      {bySection.map(({ sec, rows }) => (
        <section key={sec.lab.slug} className="mb-8" aria-label={sec.lab.title}>
          {c.labs.length > 1 && <h2 className="text-base font-semibold mb-3">{sec.lab.title}</h2>}
          <CohortTable cohortId={c.id} cohortName={c.name} rows={rows} canLaunch={c.state === 'active'}
            lab={{ slug: sec.lab.slug, title: sec.lab.title, gpu: sec.lab.slug === GPU_LAB, multi: c.labs.length > 1 }} />
        </section>
      ))}
      <OffboardButton cohortId={c.id} cohortName={c.name} learners={bySection[0]?.rows.length ?? 0} running={running} />
    </Shell>
  );
}

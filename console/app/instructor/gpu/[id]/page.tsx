import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { Shell } from '@/components/layout/shell';
import { StatusBadge } from '@/components/ui/badge';
import { Card, CardContent, StatCard } from '@/components/ui/card';
import { AutoRefresh } from '@/components/auto-refresh';
import { TimeLeft } from '@/components/time-left';
import { SlotTable } from '@/components/gpu/slot-table';
import { SegmentBar } from '@/components/charts/segment-bar';
import { requirePage } from '@/lib/session-page';
import { listGpuSessions } from '@/lib/services/gpu';
import { slotTable } from '@/lib/services/gpu-slots';
import { ServiceError } from '@/lib/services/errors';
import { money } from '@/lib/services/instances';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function GpuSlots({ params }: { params: Promise<{ id: string }> }) {
  const me = await requirePage(['instructor', 'admin']);
  const { id } = await params;
  const t = await slotTable(me, id).catch(e => { if (e instanceof ServiceError) return null; throw e; });
  if (!t) notFound();
  const s = (await listGpuSessions(me)).find(x => x.id === id);
  const live = ['running', 'idle'].includes(t.status);
  const { counts } = t;
  const assignedUnopened = counts.assigned - counts.opened;

  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <AutoRefresh active={!!s && (['queued', 'launching'].includes(s.status) || s.destroying)} />
      <Link href="/instructor/gpu" className="inline-flex items-center gap-1 text-sm text-azure hover:underline mb-3"><ArrowLeft className="w-4 h-4" />GPU labs</Link>
      <div className="flex flex-wrap items-center gap-3 mb-1">
        <h1 className="text-xl font-semibold">{s ? `${s.gpus > 1 ? `${s.gpus} x ` : ''}${s.card}` : 'GPU session'}: slots</h1>
        {s && <StatusBadge status={s.destroying ? 'stopped' : s.status} />}
      </div>
      <p className="text-sm text-gray-500 mb-5">
        {t.className ? <>For <Link href={`/instructor/cohorts/${t.classId}`} className="text-azure hover:underline">{t.className}</Link>. </> : 'Not given to a cohort yet. '}
        {s && <>{[s.cloud, s.region ?? s.location].filter(Boolean).join(' · ')} · started {formatDateTime(s.created_at)} · {live ? <>time left <TimeLeft expiresAt={s.expires_at} /></> : 'not running'}
          {' '}· {s.hourly_cents ? `$${(s.hourly_cents / 100).toFixed(2)}/h` : 'price pending'}, {money(s.cost_estimate_cents)} so far at most.</>}
      </p>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-5">
        <StatCard title="Slots" value={counts.total} subtitle={`${counts.free} free`} color="blue" />
        <StatCard title="Given to learners" value={counts.assigned} subtitle={`${t.waiting.length} learner${t.waiting.length === 1 ? '' : 's'} still waiting`} color="indigo" />
        <StatCard title="Opened" value={counts.opened} subtitle={counts.assigned ? `${Math.round((counts.opened / counts.assigned) * 100)}% of those given` : 'nobody yet'} color="green" />
        <StatCard title="Retired" value={counts.retired} subtitle="opened, then taken back" color={counts.retired ? 'amber' : 'blue'} />
      </div>

      <Card className="mb-5"><CardContent className="p-4">
        <p className="text-sm font-medium text-gray-700 mb-2">Where the slots stand</p>
        <SegmentBar label="Slot usage" total={counts.total} segments={[
          { name: 'Opened', value: counts.opened, tone: 'good' },
          { name: 'Given, not opened', value: assignedUnopened, tone: 'warn' },
          { name: 'Free', value: counts.free, tone: 'idle' },
          { name: 'Retired', value: counts.retired, tone: 'bad' },
        ]} />
      </CardContent></Card>

      <SlotTable sessionId={id} canAssign={!!t.classId} live={live}
        slots={t.slots.map(x => ({ slot: x.slot, state: x.state, email: x.email, name: x.name, openedAt: x.openedAt }))}
        waiting={t.waiting.map(w => ({ enrollmentId: w.enrollmentId, email: w.email, name: w.name }))} />
    </Shell>
  );
}

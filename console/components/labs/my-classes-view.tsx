import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { Badge } from '@/components/ui/badge';
import { AutoRefresh } from '@/components/auto-refresh';
import { LearnerLabCard } from '@/components/labs/learner-lab-card';
import { myClasses } from '@/lib/services/my-classes';
import type { requirePage } from '@/lib/session-page';
import { formatDateTime } from '@/lib/utils';

const STATE_LABEL = { active: 'In progress', scheduled: 'Upcoming', ended: 'Ended' } as const;

/** What a student sees: the classes they are enrolled in, and under each one the labs that have been started, with how to sign in. */
export async function MyClassesView({ me }: { me: Awaited<ReturnType<typeof requirePage>> }) {
  const { classes, other } = await myClasses(me);
  const moving = [...classes.flatMap(c => c.labs), ...other].some(l => l.state === 'preparing');
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <AutoRefresh active={moving} />
      <h1 className="text-xl font-semibold mb-1">My cohorts</h1>
      <p className="text-sm text-gray-500 mb-5">The cohorts you are in, and how to sign in to each lab of the cohort.</p>
      {classes.length === 0 && other.length === 0 && (
        <Empty title="You are not in a cohort yet" hint="When your trainer adds you to a cohort, it appears here after you sign in with the same email." />
      )}
      <div className="flex flex-col gap-8">
        {classes.map(c => (
          <section key={c.id} aria-label={`Cohort ${c.name}`}>
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h2 className="text-lg font-semibold text-gray-900">{c.name}</h2>
              <Badge variant={c.state === 'active' ? 'success' : 'default'}>{STATE_LABEL[c.state]}</Badge>
            </div>
            <p className="text-xs text-gray-500 mb-1">{formatDateTime(c.starts_at)} to {formatDateTime(c.ends_at)}</p>
            {c.description && (
              <div className="rounded-lg border border-azure/30 bg-azure-50 px-4 py-3 mb-3">
                <p className="text-xs font-medium text-gray-700 mb-1">How to get started</p>
                <p className="text-sm text-gray-700 whitespace-pre-line">{c.description}</p>
              </div>
            )}
            {/* A lab the trainer has not started is not shown at all: a student only sees what they can use (or could, or that failed). */}
            {c.labs.some(l => l.state !== 'not_started') && (
              <div className="grid gap-4 lg:grid-cols-2 mt-3">{c.labs.filter(l => l.state !== 'not_started').map(l => <LearnerLabCard key={l.lab.slug} item={l} classEnded={c.state === 'ended'} />)}</div>
            )}
          </section>
        ))}
        {other.length > 0 && (
          <section aria-label="Other labs">
            <h2 className="text-lg font-semibold text-gray-900 mb-3">Other labs</h2>
            <div className="grid gap-4 lg:grid-cols-2">{other.map(l => <LearnerLabCard key={l.instance?.id ?? l.lab.slug} item={l} />)}</div>
          </section>
        )}
      </div>
    </Shell>
  );
}

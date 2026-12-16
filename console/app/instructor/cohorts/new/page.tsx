import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { CohortForm } from '@/components/cohorts/cohort-form';
import { requirePage } from '@/lib/session-page';
import { listLabs } from '@/lib/services/labs';

export const dynamic = 'force-dynamic';

export default async function NewCohort() {
  const me = await requirePage(['instructor', 'admin']);
  const labs = await listLabs();
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(" ")}>
      <h1 className="text-xl font-semibold mb-5">New cohort</h1>
      {labs.length === 0 ? <Empty title="No labs to choose from" hint="An admin needs to sync the lab list from labagent first." />
        : <CohortForm labs={labs.map(l => ({ slug: l.slug, title: l.title, platforms: l.platforms }))} />}
    </Shell>
  );
}

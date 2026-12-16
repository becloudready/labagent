import { Shell } from '@/components/layout/shell';
import { Empty } from '@/components/ui/empty';
import { Card, CardContent } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/badge';
import { TimeLeft } from '@/components/time-left';
import { OpenLabButton, CopyLoginLinkButton } from '@/components/labs/open-lab-button';
import { requirePage } from '@/lib/session-page';
import { myGpuLabs } from '@/lib/services/lab-links';

export const dynamic = 'force-dynamic';

export default async function MyGpuLabs() {
  const me = await requirePage(['learner', 'instructor', 'admin']);
  const labs = await myGpuLabs(me);
  const machines = [...new Set(labs.map(l => l.machine))];
  return (
    <Shell role={me.cRole} email={me.email} lpRole={me.role} name={[me.first_name, me.last_name].filter(Boolean).join(' ')}>
      <h1 className="text-xl font-semibold mb-1">My GPU instances</h1>
      <p className="text-sm text-gray-500 mb-5">The machines and notebooks assigned to you. Open signs you in to your notebook.</p>
      {labs.length === 0 ? <Empty title="Nothing is assigned to you yet" hint="Your instructor assigns a GPU notebook to you. It appears here as soon as they do." /> : machines.map(name => {
        const mine = labs.filter(l => l.machine === name), first = mine[0];
        return (
          <Card key={name} className="mb-4"><CardContent className="p-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-3">
              <h2 className="font-semibold text-gray-900">{name}</h2><StatusBadge status={first.status} />
              <span className="text-sm text-gray-600">{first.platform}</span>
              <span className="text-sm text-gray-600"><TimeLeft expiresAt={first.expires_at} /></span>
            </div>
            <table className="w-full text-sm text-left">
              <thead><tr className="text-xs uppercase text-gray-500"><th className="py-2 pr-4 font-medium">Notebook</th><th className="py-2 pr-4 font-medium">Address</th><th className="py-2 font-medium">Sign in</th></tr></thead>
              <tbody>
                {mine.map(l => (
                  <tr key={l.credentialId} className="border-t border-gray-100 align-middle">
                    <td className="py-2 pr-4 font-medium text-gray-900">{l.lab}</td>
                    <td className="py-2 pr-4 text-gray-600 break-all">{l.url}</td>
                    <td className="py-2">{l.sealed ? <span className="inline-flex gap-2"><OpenLabButton credentialId={l.credentialId} url={l.url} label={l.lab} /><CopyLoginLinkButton credentialId={l.credentialId} url={l.url} /></span> : <span className="text-xs text-gray-500">Not ready yet</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent></Card>
        );
      })}
    </Shell>
  );
}

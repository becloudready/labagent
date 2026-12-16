import { redirect } from 'next/navigation';
import { requirePage } from '@/lib/session-page';

export default async function Home() {
  const me = await requirePage();
  redirect(me.role === 'manager' ? '/manager/team' : me.cRole === 'admin' ? '/admin/overview' : me.cRole === 'instructor' ? '/instructor/cohorts' : '/learner/labs');
}

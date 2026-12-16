import { redirect } from 'next/navigation';
import { homeFor, requirePage } from '@/lib/session-page';

export default async function Home() {
  const me = await requirePage();
  redirect(homeFor(me.cRole, me.role));
}

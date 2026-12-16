import { COHORTS_ENABLED } from '@/lib/features';
import { redirect } from 'next/navigation';
import { initializeDb } from '@/lib/db';
import { ensureUser } from '@/lib/users';
import { canSeeDirectory } from '@/lib/permissions';
import { getSession, consoleRole, loginUrl, type ConsoleRole, type SessionUser } from '@/lib/auth';

/** For server pages: returns the session or redirects to sign-in. Pass roles to restrict the page. */
export async function requirePage(roles?: ConsoleRole[]): Promise<SessionUser & { cRole: ConsoleRole }> {
  await initializeDb();
  const s = await getSession();
  if (!s) redirect(loginUrl());
  await ensureUser(s);
  const cRole = consoleRole(s.role);
  if (roles && !roles.includes(cRole)) redirect(homeFor(cRole));
  return { ...s, cRole };
}

/** For the people directory and the manager's team view: admins, instructors and managers. Learners are sent to their own labs. */
export async function requireDirectoryPage() {
  const me = await requirePage();
  if (!canSeeDirectory({ id: me.id, email: me.email, cRole: me.cRole, lpRole: me.role })) redirect('/learner/catalog');
  return me;
}

/** Where each role starts. Cohorts switched off: trainers start on GPU instances, learners on their GPU notebooks. */
export function homeFor(cRole: string, lpRole?: string): string {
  if (lpRole === 'manager') return '/manager/team';
  if (cRole === 'admin') return '/admin/overview';
  if (cRole === 'instructor') return COHORTS_ENABLED ? '/instructor/cohorts' : '/instructor/gpu';
  return COHORTS_ENABLED ? '/learner/labs' : '/learner/gpu';
}

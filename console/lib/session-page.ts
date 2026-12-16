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
  if (roles && !roles.includes(cRole)) redirect(cRole === 'admin' ? '/admin/jobs' : cRole === 'instructor' ? '/instructor/cohorts' : '/learner/catalog');
  return { ...s, cRole };
}

/** For the people directory and the manager's team view: admins, instructors and managers. Learners are sent to their own labs. */
export async function requireDirectoryPage() {
  const me = await requirePage();
  if (!canSeeDirectory({ id: me.id, email: me.email, cRole: me.cRole, lpRole: me.role })) redirect('/learner/catalog');
  return me;
}

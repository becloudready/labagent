// The two test accounts for local development: a super admin and a student. Used by /login, /api/dev-login and `npm run seed:users`.
// They only work where DEV_LOGIN_EMAIL is set and the app is not in production (see app/api/dev-login/route.ts).
export const DEV_USERS = {
  admin: { role: 'super_admin', email: 'superadmin@labagent.test', first: 'Test', last: 'Super Admin', label: 'Super admin', hint: 'Runs classes and GPU labs, sees everything except passwords' },
  student: { role: 'learner', email: 'student@labagent.test', first: 'Test', last: 'Student', label: 'Student', hint: 'Sees how to sign in to their labs, nothing else' },
} as const;
export type DevUserKey = keyof typeof DEV_USERS;

/** The user id a dev sign-in gets. The same rule is used by the seed so the rows match the session. */
export const devUserId = (email: string) => `dev-${email.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;

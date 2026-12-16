import { execute, initializeDb } from '@/lib/db';
import { resetLocalDb } from '@/lib/localdb';
import { syncLabs } from '@/lib/labs-sync';

export const NOW = '2026-10-24T00:00:00.000Z';

export async function freshDb() {
  process.env.CONSOLE_DB_PATH = ':memory:';
  resetLocalDb();
  await initializeDb();
}

export async function seedBasics() {
  for (const [id, email, role, cr] of [['i1', 'i@example.com', 'trainer', 'instructor'], ['i2', 'i2@example.com', 'trainer', 'instructor'],
    ['l1', 'l@example.com', 'learner', 'learner'], ['l2', 'l2@example.com', 'learner', 'learner'], ['a1', 'a@example.com', 'super_admin', 'admin']]) {
    await execute('INSERT INTO users (id,email,name,launchpad_role,role,first_seen_at,last_seen_at) VALUES (?,?,?,?,?,?,?)', [id, email, id, role, cr, NOW, NOW]);
  }
  await syncLabs(JSON.stringify({ packs: [{ id: 'rag-ide', title: 'IDE', summary: 's', platforms: ['local', 'ec2', 'modal'], cost_tier: 'metered', params: [
    { name: 'platform', default: 'modal', help: '', required: false }, { name: 'hours', default: 4, help: '', required: false },
    { name: 'learners', default: '1', help: '', required: false }, { name: 'show_passwords', default: 'auto', help: '', required: false },
    { name: 'image', default: 'auto', help: '', required: false }, { name: 'profile', default: null, help: '', required: false }] }] }));
  await execute("INSERT INTO cohorts (id,name,instructor_id,lab_slug,platform,starts_at,ends_at,created_at) VALUES ('c1','Oct','i1','rag-ide','local',?,?,?)", [NOW, NOW, NOW]);
}

export async function addInstance(id: string, owner: string | null, cohort: string | null = null, status = 'queued') {
  await execute('INSERT INTO instances (id, owner_id, cohort_id, lab_slug, labagent_name, platform, status, hours, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [id, owner, cohort, 'rag-ide', `lab-${id}`, 'local', status, 4, NOW, NOW]);
}

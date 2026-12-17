import { beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { execute, initializeDb, query, queryFirst } from '@/lib/db';
import { resetLocalDb } from '@/lib/localdb';
import { parseCatalog, syncLabs, toSqlScript } from '@/lib/labs-sync';
import { recordEvent, scrub, SYSTEM } from '@/lib/events';

const NOW = '2026-10-24T00:00:00.000Z';
const catalog = (...ids: string[]) => JSON.stringify({ packs: ids.map(id => ({
  id, title: `Title ${id}`, summary: `About ${id}`, platforms: ['local', 'ec2'], cost_tier: 'metered',
  params: [{ name: 'hours', default: 4, help: 'cap', required: false }] })) });

beforeEach(async () => {
  process.env.CONSOLE_DB_PATH = ':memory:';
  resetLocalDb();
  await initializeDb();
});

async function seed() {
  await execute("INSERT INTO users (id,email,name,launchpad_role,role,first_seen_at,last_seen_at) VALUES ('i1','i@example.com','Ina','trainer','instructor',?,?)", [NOW, NOW]);
  await execute("INSERT INTO users (id,email,name,launchpad_role,role,first_seen_at,last_seen_at) VALUES ('l1','l@example.com','Lee','learner','learner',?,?)", [NOW, NOW]);
  await syncLabs(catalog('rag-ide'));
}
const instance = (id: string, name: string, extra = '') =>
  execute(`INSERT INTO instances (id, owner_id, lab_slug, labagent_name, platform, created_at, updated_at${extra ? ', status' : ''}) VALUES (?,?,?,?,?,?,?${extra ? ',?' : ''})`,
    [id, 'l1', 'rag-ide', name, 'local', NOW, NOW, ...(extra ? [extra] : [])]);

describe('schema', () => {
  it('applies twice without error', async () => {
    await initializeDb();
    const tables = (await query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")).map(t => t.name);
    for (const t of ['users', 'labs', 'cohorts', 'enrollments', 'credentials', 'instances', 'jobs', 'events']) expect(tables).toContain(t);
  });
  it('rejects an unknown instance status', async () => {
    await seed();
    await expect(instance('a', 'x', 'exploding')).rejects.toThrow();
  });
  it('accepts every documented instance status', async () => {
    await seed();
    let n = 0;
    for (const s of ['queued', 'launching', 'running', 'idle', 'stopped', 'failed', 'destroyed']) await instance(`i${n}`, `n${n++}`, s);
    expect((await query('SELECT id FROM instances')).length).toBe(7);
  });
  it('keeps labagent names unique', async () => {
    await seed();
    await instance('a', 'same');
    await expect(instance('b', 'same')).rejects.toThrow();
  });
  it('rejects an instance for a lab that does not exist', async () => {
    await seed();
    await expect(execute("INSERT INTO instances (id, lab_slug, labagent_name, platform, created_at, updated_at) VALUES ('z','ghost','g','local',?,?)", [NOW, NOW])).rejects.toThrow();
  });
  it('allows only one open job per dedupe key, but a new one after it finishes', async () => {
    const add = (id: string, status: string) => execute(
      "INSERT INTO jobs (id,type,runner,status,dedupe_key,created_by,created_at,updated_at) VALUES (?, 'destroy','local',?, 'destroy:i1','system',?,?)", [id, status, NOW, NOW]);
    await add('j1', 'queued');
    await expect(add('j2', 'running')).rejects.toThrow();
    await execute("UPDATE jobs SET status='succeeded' WHERE id='j1'");
    await add('j3', 'queued');
    expect((await query('SELECT id FROM jobs')).length).toBe(2);
  });
  it('rejects an unknown job type', async () => {
    await expect(execute("INSERT INTO jobs (id,type,runner,created_by,created_at,updated_at) VALUES ('j','format-disk','local','system',?,?)", [NOW, NOW])).rejects.toThrow();
  });
  it('enrolls an email once per cohort', async () => {
    await seed();
    await execute("INSERT INTO cohorts (id,name,instructor_id,lab_slug,platform,starts_at,ends_at,created_at) VALUES ('c1','Oct','i1','rag-ide','local',?,?,?)", [NOW, NOW, NOW]);
    const enroll = (id: string) => execute("INSERT INTO enrollments (id,cohort_id,learner_email,created_at) VALUES (?, 'c1','l@example.com',?)", [id, NOW]);
    await enroll('e1');
    await expect(enroll('e2')).rejects.toThrow();
  });
  it('limits session hours to 1..24', async () => {
    await seed();
    await expect(execute("INSERT INTO cohorts (id,name,instructor_id,lab_slug,platform,starts_at,ends_at,max_hours_per_session,created_at) VALUES ('c','x','i1','rag-ide','local',?,?,48,?)", [NOW, NOW, NOW])).rejects.toThrow();
  });
});

describe('lab sync', () => {
  it('inserts labs from the catalog', async () => {
    const r = await syncLabs(catalog('a-lab', 'b-lab'));
    expect(r).toEqual({ total: 2, retired: 0 });
    const lab = await queryFirst<{ platforms: string; cost_tier: string }>("SELECT * FROM labs WHERE slug='a-lab'");
    expect(JSON.parse(lab!.platforms)).toEqual(['local', 'ec2']);
    expect(lab!.cost_tier).toBe('metered');
  });
  it('is idempotent and updates changed fields', async () => {
    await syncLabs(catalog('a-lab'));
    await syncLabs(catalog('a-lab'));
    expect((await query('SELECT slug FROM labs')).length).toBe(1);
    const changed = JSON.parse(catalog('a-lab')); changed.packs[0].title = 'New title';
    await syncLabs(JSON.stringify(changed));
    expect((await queryFirst<{ title: string }>("SELECT title FROM labs WHERE slug='a-lab'"))!.title).toBe('New title');
  });
  it('retires labs that left the catalog and brings them back if they return', async () => {
    await syncLabs(catalog('a-lab', 'b-lab'));
    expect(await syncLabs(catalog('a-lab'))).toEqual({ total: 1, retired: 1 });
    expect((await queryFirst<{ status: string }>("SELECT status FROM labs WHERE slug='b-lab'"))!.status).toBe('retired');
    await syncLabs(catalog('a-lab', 'b-lab'));
    expect((await queryFirst<{ status: string }>("SELECT status FROM labs WHERE slug='b-lab'"))!.status).toBe('active');
  });
  it('maps an unknown cost tier to unknown', async () => {
    const c = JSON.parse(catalog('a-lab')); c.packs[0].cost_tier = 'free-ish';
    await syncLabs(JSON.stringify(c));
    expect((await queryFirst<{ cost_tier: string }>('SELECT cost_tier FROM labs'))!.cost_tier).toBe('unknown');
  });
  it('rejects a bad catalog', () => {
    expect(() => parseCatalog('nope')).toThrow(/JSON/);
    expect(() => parseCatalog('{"packs":[]}')).toThrow(/no instance kinds/);
    expect(() => parseCatalog('{"kinds":[]}')).toThrow(/no instance kinds/);
    expect(parseCatalog('{"kinds":[{"id":"vm","store":"gpu-notebooks","title":"t","summary":"s","platforms":["shadeform"],"cost_tier":"metered","params":[]}]}')
      .map(k => k.id)).toEqual(['gpu-notebooks']);           // the lab slug is the store, the name earlier releases used
    expect(() => parseCatalog('{"packs":[{"id":"Bad Id","title":"t","summary":"s"}]}')).toThrow(/slug/);
    expect(() => parseCatalog('{"packs":[{"id":"ok"}]}')).toThrow(/missing/);
  });
  it('produces SQL that applies cleanly, including quotes in text', async () => {
    const c = JSON.parse(catalog('a-lab')); c.packs[0].summary = "it's a lab? yes";
    const script = toSqlScript(parseCatalog(JSON.stringify(c)), NOW);
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(':memory:');
    const fs = await import('fs');
    db.exec(fs.readFileSync('migrations/0001_schema.sql', 'utf-8'));
    db.exec(script);
    expect((db.prepare('SELECT summary FROM labs').get() as { summary: string }).summary).toBe("it's a lab? yes");
  });
  const labagent = process.env.LABAGENT_BIN || '../.venv/bin/labagent';
  it.skipIf(!existsSync(labagent))('seeds from the real `labagent instance kinds --json`, with the slugs of earlier releases', async () => {
    const out = execFileSync(labagent, ['instance', 'kinds', '--json'], { encoding: 'utf-8' });
    const r = await syncLabs(out);
    expect(r.total).toBe(2);
    const slugs = (await query<{ slug: string }>("SELECT slug FROM labs WHERE status='active'")).map(l => l.slug).sort();
    expect(slugs).toEqual(['gpu-notebooks', 'gpu-notebooks-container']);
  });
});

describe('events', () => {
  it('scrubs secret-looking keys at any depth', () => {
    expect(scrub({ a: 1, password: 'p', nested: { api_key: 'k', ok: 2, list: [{ token: 't', x: 1 }] } }))
      .toEqual({ a: 1, password: '[removed]', nested: { api_key: '[removed]', ok: 2, list: [{ token: '[removed]', x: 1 }] } });
  });
  it('writes an event without secrets', async () => {
    await recordEvent(SYSTEM, 'credential.reveal', 'instance', 'i1', { learner: 'ana', password: 'hunter2' });
    const row = await queryFirst<{ details: string; actor_id: string }>('SELECT * FROM events');
    expect(row!.actor_id).toBe('system');
    expect(row!.details).not.toContain('hunter2');
    expect(JSON.parse(row!.details).learner).toBe('ana');
  });
});

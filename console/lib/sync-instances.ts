// Turns what labagent keeps on a laptop into `instances` rows, so the console can show machines it did not launch.
// Inputs: ~/.labagent/instances.json (what is alive: `destroy` removes an entry) and ~/.labagent/packs/<pack>/<name>.json (url, ip, price, expiry).
// Only these fields are copied. A lab's token reaches the database only sealed to the console's public key (RSA-OAEP), never in plain text; no ssh keys, no other passwords.
// Pure functions, no file or network access: scripts/sync-instances.ts reads the files and runs the SQL.
import { nowIso } from '@/lib/utils';

export const SYNC_PACKS = ['gpu-notebooks', 'gpu-notebooks-container'];
export const SYNC_PREFIX = 'sync-';

/** `cohort` is the cohort name from a launch file (`cohort: "Fall workshop"`) or `labagent instance create --cohort`. `class` is the older spelling of the same thing. */
export interface LocalEntry { name: string; pack: string; params?: Record<string, unknown>; created_at?: string; ttl_minutes?: number | null; cohort?: string | null; class?: string | null }
export type PackState = Record<string, unknown>;
export interface LabLink { lab: string; url: string; token?: string }
export interface SealedLink { lab: string; url: string; ciphertext: string | null }

/** The labs of a credentials CSV (columns lab, url, token, login_url): name, address and the token. The token is only ever passed on to be sealed. */
export function parseLinks(table: string[][]): LabLink[] {
  const [head, ...rows] = table;
  const lab = head?.indexOf('lab') ?? -1, url = head?.indexOf('url') ?? -1, tok = head?.indexOf('token') ?? -1;
  if (lab < 0 || url < 0) return [];
  return rows.filter(r => /^https:\/\/[^\s'"]+$/.test(r[url] ?? '') && r[lab]).map(r => ({ lab: r[lab].slice(0, 60), url: r[url], ...(tok >= 0 && r[tok] ? { token: r[tok] } : {}) }));
}

export interface SyncRow {
  id: string; labagent_name: string; lab_slug: string; platform: string; status: 'running' | 'launching';
  url: string | null; ip: string | null; ssh_user: string | null; started_at: string | null; expires_at: string | null;
  hours: number; hourly_cents: number | null; cost_estimate_cents: number; links: SealedLink[];
  /** The class this machine is for, by name, or null. */ className?: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** "2026-11-20 03:18 UTC" (what labagent writes) or an ISO string, as ISO. Null when it is neither. */
export function parseExpiry(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(/UTC$/.test(s) ? s.replace(' UTC', 'Z').replace(' ', 'T') : s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Seal a token to the console's public key (RSA-OAEP, SHA-256, base64): only the console's private key can open it. WebCrypto, so it runs in Node 20 and on Workers. */
export async function sealToken(token: string, publicKeyPem: string): Promise<string> {
  const der = Uint8Array.from(atob(publicKeyPem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const enc = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, new TextEncoder().encode(token));
  let bin = ''; new Uint8Array(enc).forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

/** `cloud=nebius` on the container pack means a Devlab: the console says so, because a Devlab is not a VM. */
export function platformOf(pack: string, cloud: string | null): string {
  if (!cloud) return 'unknown';
  return pack === 'gpu-notebooks-container' && cloud === 'nebius' ? 'nebius-devlab' : cloud;
}

export function buildRows(entries: Record<string, LocalEntry>, states: Record<string, PackState | undefined>, links: Record<string, SealedLink[] | undefined> = {}): SyncRow[] {
  const rows: SyncRow[] = [];
  for (const [name, e] of Object.entries(entries)) {
    if (!SYNC_PACKS.includes(e.pack) || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) continue;
    const st = states[`${e.pack}/${name}`] ?? {};
    const cloud = str(st.cloud) ?? str(e.params?.cloud);
    const started = str(e.created_at) ? new Date(Date.parse(e.created_at as string)).toISOString() : null;
    const ttl = num(e.ttl_minutes);
    const expires = parseExpiry(st.expires_utc) ?? (started && ttl ? new Date(Date.parse(started) + ttl * 60000).toISOString() : null);
    const hours = Math.max(1, Math.ceil((ttl ?? (num(Number(e.params?.hours)) ?? 4) * 60) / 60));
    const hourly = num(st.hourly_cents);
    rows.push({
      id: SYNC_PREFIX + name, labagent_name: name, lab_slug: e.pack, platform: platformOf(e.pack, cloud),
      status: st.ready === true || st.public_ok === true ? 'running' : 'launching',
      url: str(st.url) ?? str(st.base_url), ip: str(st.ip), ssh_user: str(st.ssh_user),
      started_at: started, expires_at: expires, hours, hourly_cents: hourly, cost_estimate_cents: hourly ? Math.round(hourly * hours) : 0,
      links: (links[`${e.pack}/${name}`] ?? []).slice(0, 100),
      className: str(e.cohort ?? e.class)?.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80) ?? null,
    });
  }
  return rows;
}

const lit = (v: unknown): string => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** Upserts the live rows and marks every earlier synced row that is no longer alive as destroyed. Rows the console launched itself are never touched. */
export function toSqlScript(rows: SyncRow[], now = nowIso()): string {
  const out = rows.map(r =>
    `INSERT INTO instances (id, owner_id, cohort_id, enrollment_id, lab_slug, labagent_name, platform, status, url, started_at, expires_at, hours, initial_hours, cost_estimate_cents, hourly_cents, ip, ssh_user, created_at, updated_at) ` +
    `VALUES (${[r.id, null, null, null, r.lab_slug, r.labagent_name, r.platform, r.status, r.url, r.started_at, r.expires_at, r.hours, r.hours, r.cost_estimate_cents, r.hourly_cents, r.ip, r.ssh_user, r.started_at ?? now, now].map(lit).join(', ')}) ` +
    `ON CONFLICT(id) DO UPDATE SET platform=excluded.platform, status=excluded.status, url=excluded.url, started_at=excluded.started_at, expires_at=excluded.expires_at, hours=excluded.hours, ` +
    `cost_estimate_cents=excluded.cost_estimate_cents, hourly_cents=excluded.hourly_cents, ip=excluded.ip, ssh_user=excluded.ssh_user, updated_at=excluded.updated_at;`);
  for (const r of rows) {
    // One credentials row per lab. A re-sync updates the address and the sealed token but keeps who the lab is assigned to (learner_id).
    r.links.forEach(l => out.push(`INSERT INTO credentials (id, instance_id, learner_label, learner_id, url, kind, ciphertext, created_at) VALUES (${[`${r.id}:${l.lab}`, r.id, l.lab].map(lit).join(', ')}, NULL, ${lit(l.url)}, 'lab_token', ${lit(l.ciphertext ?? '')}, ${lit(now)}) ` +
      `ON CONFLICT(id) DO UPDATE SET url=excluded.url, ciphertext=CASE WHEN excluded.ciphertext = '' THEN credentials.ciphertext ELSE excluded.ciphertext END;`));
    out.push(`DELETE FROM credentials WHERE instance_id = ${lit(r.id)} AND kind = 'lab_token'${r.links.length ? ` AND id NOT IN (${r.links.map(l => lit(`${r.id}:${l.lab}`)).join(', ')})` : ''};`);   // a lab that is gone
  }
  for (const r of rows.filter(x => x.className)) {
    // The launch named a class. Attach the machine to the class of that name that has this lab and has not ended (the newest, if several share the name);
    // no such class leaves the machine as it is. Then each enrolled learner who can sign in and has no notebook on this machine gets the next free one,
    // in order of their emails. A notebook someone already holds is never moved, so running the sync again changes nothing. Someone who already holds a
    // notebook on another live machine of the cohort is skipped, so a cohort spread over several machines gets one notebook per learner.
    const id = lit(r.id), lab = lit(r.lab_slug);
    const cls = `(SELECT c.id FROM cohorts c WHERE lower(c.name) = lower(${lit(r.className)}) AND c.status != 'ended' AND c.ends_at > ${lit(now)} ` +
      `AND (c.lab_slug = ${lab} OR EXISTS (SELECT 1 FROM cohort_labs cl WHERE cl.cohort_id = c.id AND cl.lab_slug = ${lab})) ORDER BY c.starts_at DESC LIMIT 1)`;
    const mine = `(SELECT cohort_id FROM instances WHERE id = ${id})`;
    out.push(`UPDATE instances SET cohort_id = ${cls} WHERE id = ${id} AND ${cls} IS NOT NULL;`);
    out.push(`UPDATE enrollments SET learner_id = (SELECT u.id FROM users u WHERE lower(u.email) = lower(enrollments.learner_email) AND u.role = 'learner') WHERE learner_id IS NULL AND cohort_id = ${mine} AND ${cls} = ${mine};`);
    out.push(`UPDATE credentials SET learner_id = (SELECT n.uid FROM ` +
      `(SELECT u.id AS uid, ROW_NUMBER() OVER (ORDER BY lower(u.email)) AS rn FROM users u WHERE u.role = 'learner' AND u.id IN (SELECT learner_id FROM enrollments WHERE cohort_id = ${mine} AND learner_id IS NOT NULL) ` +
      // not someone who already holds a notebook here, or on another live machine of the same cohort
      `AND u.id NOT IN (SELECT c2.learner_id FROM credentials c2 JOIN instances i2 ON i2.id = c2.instance_id WHERE c2.learner_id IS NOT NULL AND c2.retired_at IS NULL ` +
      `AND (c2.instance_id = ${id} OR (i2.cohort_id = ${mine} AND i2.status != 'destroyed')))) n JOIN ` +
      `(SELECT id, ROW_NUMBER() OVER (ORDER BY learner_label) AS rn FROM credentials WHERE instance_id = ${id} AND kind = 'lab_token' AND url IS NOT NULL AND learner_id IS NULL) f ON f.rn = n.rn WHERE f.id = credentials.id) ` +
      `WHERE instance_id = ${id} AND kind = 'lab_token' AND url IS NOT NULL AND learner_id IS NULL AND ${cls} = ${mine};`);
  }
  const alive = rows.length ? ` AND id NOT IN (${rows.map(r => lit(r.id)).join(', ')})` : '';
  out.push(`UPDATE instances SET status='destroyed', updated_at=${lit(now)} WHERE id LIKE '${SYNC_PREFIX}%' AND status != 'destroyed'${alive};`);
  out.push(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('machines_synced_at', ${lit(now)}, 'sync', ${lit(now)}) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at;`);
  return out.join('\n') + '\n';
}

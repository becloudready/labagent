// Turn the output of `labagent instance kinds --json` into lab rows. A lab's slug is the kind's `store` (gpu-notebooks, gpu-notebooks-container):
// the name earlier releases gave it, so lab rows, instances and jobs made before labagent 0.4.4 keep working. The catalog is the source of truth: nothing here lists a lab by hand.
import { executeMany, query } from '@/lib/db';
import { nowIso } from '@/lib/utils';
import type { CostTier, LabParam } from '@/lib/types';

export interface CatalogPack {
  id: string; title: string; summary: string; platforms: string[]; cost_tier: string; params: LabParam[];
}

const TIERS = new Set<CostTier>(['free', 'low', 'metered', 'unknown']);

export function parseCatalog(text: string): CatalogPack[] {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { throw new Error('catalog is not valid JSON'); }
  const d = doc as { kinds?: unknown; packs?: unknown };
  const packs = Array.isArray(d?.kinds) ? (d.kinds as Array<Partial<CatalogPack> & { store?: string }>).map(k => ({ ...k, id: k.store || k.id })) : d?.packs;   // `packs`: labagent before 0.4.4
  if (!Array.isArray(packs) || packs.length === 0) throw new Error('catalog has no instance kinds');
  return packs.map((p, i) => {
    const o = p as Partial<CatalogPack>;
    if (!o.id || !o.title || !o.summary) throw new Error(`pack ${i} is missing id, title or summary`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(o.id)) throw new Error(`pack id '${o.id}' is not a valid slug`);
    return { id: o.id, title: o.title, summary: o.summary, platforms: Array.isArray(o.platforms) ? o.platforms : [],
             cost_tier: o.cost_tier ?? '', params: Array.isArray(o.params) ? o.params : [] };
  });
}

/** Statements that make the labs table match the catalog. Packs missing from the catalog are retired, never deleted, so history stays valid. */
export function syncStatements(catalog: CatalogPack[], now = nowIso()): { sql: string; params: unknown[] }[] {
  const stmts = catalog.map(p => ({
    sql: `INSERT INTO labs (slug, title, summary, platforms, cost_tier, params, status, synced_at)
          VALUES (?,?,?,?,?,?, 'active', ?)
          ON CONFLICT(slug) DO UPDATE SET title=excluded.title, summary=excluded.summary, platforms=excluded.platforms,
            cost_tier=excluded.cost_tier, params=excluded.params, status='active', synced_at=excluded.synced_at`,
    params: [p.id, p.title, p.summary, JSON.stringify(p.platforms), TIERS.has(p.cost_tier as CostTier) ? p.cost_tier : 'unknown', JSON.stringify(p.params), now],
  }));
  const keep = catalog.map(() => '?').join(',');
  stmts.push({ sql: `UPDATE labs SET status='retired', synced_at=? WHERE slug NOT IN (${keep}) AND status='active'`, params: [now, ...catalog.map(p => p.id)] });
  return stmts;
}

export async function syncLabs(catalogJson: string): Promise<{ total: number; retired: number }> {
  const catalog = parseCatalog(catalogJson);
  const before = await query<{ slug: string }>("SELECT slug FROM labs WHERE status='active'");
  await executeMany(syncStatements(catalog));
  const ids = new Set(catalog.map(p => p.id));
  return { total: catalog.length, retired: before.filter(r => !ids.has(r.slug)).length };
}

/** Same statements as plain SQL, for `npm run db:apply` (scripts/apply-sql.ts). */
export function toSqlScript(catalog: CatalogPack[], now = nowIso()): string {
  const lit = (v: unknown) => (typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : String(v));
  return syncStatements(catalog, now)
    .map(({ sql, params }) => { let i = 0; return sql.replace(/\?/g, () => lit(params[i++])).replace(/\s+/g, ' ').trim() + ';'; })
    .join('\n') + '\n';
}

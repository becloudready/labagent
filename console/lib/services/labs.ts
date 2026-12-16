import { query, queryFirst } from '@/lib/db';
import type { Lab } from '@/lib/types';
import { notFound } from './errors';

interface LabRow extends Omit<Lab, 'platforms' | 'params'> { platforms: string; params: string }
const parse = (r: LabRow): Lab => ({ ...r, platforms: JSON.parse(r.platforms), params: JSON.parse(r.params) });

export async function listLabs(): Promise<Lab[]> {
  return (await query<LabRow>("SELECT * FROM labs WHERE status='active' ORDER BY title")).map(parse);
}

export async function getLab(slug: string): Promise<Lab> {
  const r = await queryFirst<LabRow>("SELECT * FROM labs WHERE slug = ? AND status='active'", [slug]);
  if (!r) throw notFound();
  return parse(r);
}

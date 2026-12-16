// The labs of a class section. Kept apart from cohorts.ts and instances.ts because both need it.
import { query } from '@/lib/db';

export interface ClassLab { slug: string; title: string; platform: string }
export const MAX_CLASS_LABS = 8;

/** The labs of a class in the order the instructor chose. A class that has no rows in cohort_labs has just its first lab, the old single-lab column. */
export async function cohortLabs(cohortId: string): Promise<ClassLab[]> {
  const rows = await query<ClassLab>(
    `SELECT cl.lab_slug AS slug, l.title AS title, cl.platform AS platform
     FROM cohort_labs cl JOIN labs l ON l.slug = cl.lab_slug WHERE cl.cohort_id = ? ORDER BY cl.position, l.title`, [cohortId]);
  if (rows.length) return rows;
  return query<ClassLab>(
    `SELECT c.lab_slug AS slug, l.title AS title, c.platform AS platform FROM cohorts c JOIN labs l ON l.slug = c.lab_slug WHERE c.id = ?`, [cohortId]);
}

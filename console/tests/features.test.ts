import { describe, expect, it } from 'vitest';
import { notebookName } from '@/lib/features';
import { navFor } from '@/components/layout/shell';

describe('notebook names', () => {
  it('names each JupyterLab on a machine for what it is', () => {
    expect(notebookName('lab-01')).toBe('Notebook 1');
    expect(notebookName('lab-12')).toBe('Notebook 12');
    expect(notebookName('ada@example.com')).toBe('ada@example.com');      // a person's name, while cohorts hand them out
  });
});

describe('cohorts switched off', () => {
  const hrefs = (role: Parameters<typeof navFor>[0], lp?: string, on = false) => navFor(role, lp, on).map(x => x.href);
  it('takes cohorts out of every menu, and puts them back when switched on', () => {
    for (const [role, lp] of [['admin'], ['instructor'], ['learner'], ['learner', 'manager']] as const) {
      expect(hrefs(role, lp)).not.toContain('/instructor/cohorts');
      expect(hrefs(role, lp)).not.toContain('/learner/labs');
    }
    expect(hrefs('instructor')[0]).toBe('/instructor/gpu');               // a trainer's first item is where they start
    expect(hrefs('admin', undefined, true)).toContain('/instructor/cohorts');
    expect(hrefs('learner', undefined, true)).toContain('/learner/labs');
  });
});

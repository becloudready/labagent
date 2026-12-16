// Parts of the console that are switched off for now. They stay in the code and in the database; turning one back on is a build setting, not a rewrite.
// NEXT_PUBLIC_ so the same value reaches server pages and the browser. Set at build time: NEXT_PUBLIC_COHORTS=1 docker compose build.

/** Cohorts: classes of learners that a trainer launches labs for and hands GPU notebooks to. Off: no Cohorts or My cohorts menu, those pages
 *  send you to GPU instances, and a GPU instance is not handed to a cohort. The cohort API stays, for data already there. */
export const COHORTS_ENABLED = process.env.NEXT_PUBLIC_COHORTS === '1';

/** "lab-03" (the pack's name for the third JupyterLab on a machine) becomes "Notebook 3". Anything else is shown as it is. */
export function notebookName(label: string): string {
  const m = /^lab-0*(\d+)$/.exec(label);
  return m ? `Notebook ${m[1]}` : label;
}
